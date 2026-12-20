-- Banned pin status, permanent retention, metadata, hash capture, and owner magic-link lockouts.

set check_function_bodies = off;

-- 1. Extend public.pins status constraint and add ban/evasion metadata columns
alter table public.pins
  drop constraint if exists pins_status_check;

alter table public.pins
  add constraint pins_status_check
  check (status = any (array['pending'::text, 'approved'::text, 'rejected'::text, 'banned'::text]));

alter table public.pins
  add column if not exists banned_at timestamptz,
  add column if not exists ban_reason text,
  add column if not exists banned_by uuid references auth.users(id) on delete set null,
  add column if not exists banned_by_email text,
  add column if not exists fingerprint_hash text;

do $$
begin
  if not exists (
    select 1
      from pg_constraint
     where conname = 'pins_ban_reason_len_check'
       and conrelid = 'public.pins'::regclass
  ) then
    alter table public.pins
      add constraint pins_ban_reason_len_check
      check (ban_reason is null or char_length(ban_reason) <= 500) not valid;
  end if;
end $$;

create index if not exists pins_banned_at_idx
  on public.pins (banned_at desc)
  where status = 'banned';

create index if not exists pins_ip_hash_idx
  on public.pins (ip_hash)
  where ip_hash is not null;

create index if not exists pins_fingerprint_hash_idx
  on public.pins (fingerprint_hash)
  where fingerprint_hash is not null;

-- 2. Capture SHA-256 ip_hash and fingerprint_hash from turnstile_sessions on pin insert
create or replace function public.pins_capture_owner_secret()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public', 'extensions'
as $function$
declare
  v_contact_methods jsonb;
  v_admin_email text;
  v_secret uuid;
  v_email_count integer := 0;
  v_session_count integer := 0;
  v_session_ip inet;
  v_session_fp text;
begin
  -- Ensure we always have an id available for the FK insert
  new.id := coalesce(new.id, gen_random_uuid());

  -- Prevent Turnstile clients from forging ban metadata or spoofing hashes
  if not public.is_current_user_moderator() then
    new.banned_at := null;
    new.ban_reason := null;
    new.banned_by := null;
    new.banned_by_email := null;
    new.ip_hash := null;
    new.fingerprint_hash := null;
  end if;

  if auth.uid() is not null then
    select ip, fingerprint
      into v_session_ip, v_session_fp
      from public.turnstile_sessions
     where id = auth.uid();

    if v_session_ip is not null and nullif(new.ip_hash, '') is null then
      new.ip_hash := encode(digest(convert_to(host(v_session_ip), 'UTF8'), 'sha256'), 'hex');
    end if;

    if nullif(trim(coalesce(v_session_fp, '')), '') is not null and nullif(new.fingerprint_hash, '') is null then
      new.fingerprint_hash := encode(digest(convert_to(trim(v_session_fp), 'UTF8'), 'sha256'), 'hex');
    end if;
  end if;

  v_contact_methods := coalesce(new.contact_methods, '{}'::jsonb);
  v_admin_email := trim(both from v_contact_methods->>'__admin_email');

  if v_admin_email is null or v_admin_email = '' then
    raise exception 'admin email (__admin_email) is required to create a pin';
  end if;

  if v_admin_email !~* '^[^\s@]+@[^\s@]+\.[^\s@]+$' then
    raise exception 'admin email (__admin_email) must be a valid email address';
  end if;

  select count(*)
    into v_email_count
    from public.pin_owner_secrets
   where lower(admin_email) = lower(v_admin_email)
     and created_at > now() - interval '1 hour';

  if v_email_count >= 3 then
    raise exception 'too many submissions for this email; please try again later';
  end if;

  if auth.uid() is not null then
    select count(*)
      into v_session_count
      from public.pins
     where created_by = auth.uid()
       and submitted_at > now() - interval '15 minutes';

    if v_session_count >= 5 then
      raise exception 'submission rate limit reached for this session; please try again later';
    end if;
  end if;

  v_secret := gen_random_uuid();

  insert into public.pin_owner_secrets (pin_id, secret_token, admin_email, other_contacts)
  values (new.id, v_secret, v_admin_email, v_contact_methods - '__admin_email');

  -- Strip the admin email from the public pins payload
  new.contact_methods := v_contact_methods - '__admin_email';

  return new;
end;
$function$;

-- Backfill ip_hash and fingerprint_hash on existing pins where turnstile_sessions exist
do $$
begin
  set local search_path = public, extensions;

  update public.pins p
     set ip_hash = case
           when p.ip_hash is null and ts.ip is not null
             then encode(digest(convert_to(host(ts.ip), 'UTF8'), 'sha256'), 'hex')
           else p.ip_hash
         end,
         fingerprint_hash = case
           when p.fingerprint_hash is null and nullif(trim(coalesce(ts.fingerprint, '')), '') is not null
             then encode(digest(convert_to(trim(ts.fingerprint), 'UTF8'), 'sha256'), 'hex')
           else p.fingerprint_hash
         end
    from public.turnstile_sessions ts
   where p.created_by = ts.id
     and (p.ip_hash is null or p.fingerprint_hash is null);
end $$;

-- 3. Tighten "Turnstile clients submit pending pins" RLS policy
drop policy if exists "Turnstile clients submit pending pins" on public.pins;
create policy "Turnstile clients submit pending pins"
  on public.pins
  as permissive
  for insert
  to public
  with check (
    public.turnstile_verified()
    and status = 'pending'::text
    and approved = false
    and approved_at is null
    and banned_at is null
    and ban_reason is null
    and banned_by is null
    and banned_by_email is null
    and (created_by is null or created_by = auth.uid())
  );

-- 4. Lock banned pins against owner magic-link viewing, editing, or deletion
create or replace function public.get_pin_edit_state(p_pin_id uuid, p_secret_token uuid)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_secret public.pin_owner_secrets%rowtype;
  v_pin public.pins%rowtype;
begin
  if p_pin_id is null or p_secret_token is null then
    raise exception 'pin_id and secret_token are required';
  end if;

  select *
    into v_secret
    from public.pin_owner_secrets
   where pin_id = p_pin_id
     and secret_token = p_secret_token
   for share;

  if not found then
    raise exception 'invalid pin_id or secret_token';
  end if;

  select *
    into v_pin
    from public.pins
   where id = p_pin_id;

  if not found then
    raise exception 'pin not found';
  end if;

  if v_pin.status = 'banned' then
    raise exception 'pin is unavailable';
  end if;

  return jsonb_build_object(
    'pin', to_jsonb(v_pin) - 'ip_hash' - 'fingerprint_hash' - 'created_by' - 'banned_at' - 'ban_reason' - 'banned_by' - 'banned_by_email',
    'admin_email', v_secret.admin_email,
    'has_admin_email', coalesce(nullif(v_secret.admin_email, ''), '') <> ''
  );
end;
$function$;

create or replace function public.get_pin_via_secret(p_pin_id uuid, p_secret_token uuid)
 returns public.pins
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_secret public.pin_owner_secrets%rowtype;
  v_pin public.pins%rowtype;
begin
  if p_pin_id is null or p_secret_token is null then
    raise exception 'pin_id and secret_token are required';
  end if;

  select *
    into v_secret
    from public.pin_owner_secrets
   where pin_id = p_pin_id
     and secret_token = p_secret_token
   for share;

  if not found then
    raise exception 'invalid pin_id or secret_token';
  end if;

  select *
    into v_pin
    from public.pins
   where id = p_pin_id;

  if not found then
    raise exception 'pin not found';
  end if;

  if v_pin.status = 'banned' then
    raise exception 'pin is unavailable';
  end if;

  return v_pin;
end;
$function$;

revoke all on function public.get_pin_via_secret(uuid, uuid) from public, anon, authenticated;
grant execute on function public.get_pin_via_secret(uuid, uuid) to service_role;

create or replace function public.update_pin_via_secret(
  p_pin_id uuid,
  p_secret_token uuid,
  p_patch jsonb default '{}'::jsonb,
  p_delete boolean default false
) returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_secret public.pin_owner_secrets%rowtype;
  v_pin public.pins%rowtype;
  v_old_pin public.pins%rowtype;
  v_contacts jsonb;
  v_admin_email text;
  v_result public.pins%rowtype;
  v_secret_rotated boolean := false;
  v_email_count integer := 0;
  v_nickname_changed boolean := false;
  v_note_changed boolean := false;
  v_interests_changed boolean := false;
  v_contacts_changed boolean := false;
  v_genders_changed boolean := false;
  v_seeking_changed boolean := false;
  v_unapproved_gender_or_seeking boolean := false;
  v_requires_moderation boolean := false;
begin
  if p_pin_id is null or p_secret_token is null then
    raise exception 'pin_id and secret_token are required';
  end if;

  select *
    into v_secret
    from public.pin_owner_secrets
   where pin_id = p_pin_id
     and secret_token = p_secret_token
   for update;

  if not found then
    raise exception 'invalid pin_id or secret_token';
  end if;

  -- Always load and lock the pin BEFORE allowing delete or edit
  select *
    into v_pin
    from public.pins
   where id = p_pin_id
   for update;

  if not found then
    raise exception 'pin not found';
  end if;

  if v_pin.status = 'banned' then
    raise exception 'banned pins cannot be modified or deleted';
  end if;

  if p_delete then
    delete from public.pins where id = p_pin_id;
    return jsonb_build_object('deleted', true);
  end if;

  if v_pin.status = 'rejected' then
    raise exception 'rejected pins cannot be edited or resubmitted';
  end if;

  v_old_pin := v_pin;

  -- Merge JSON patch onto the in-memory record, whitelisting relevant fields
  if p_patch ? 'lat' then v_pin.lat := (p_patch->>'lat')::double precision; end if;
  if p_patch ? 'lng' then v_pin.lng := (p_patch->>'lng')::double precision; end if;

  if v_pin.lat is null or v_pin.lat < -90 or v_pin.lat > 90 then
    raise exception 'lat must be between -90 and 90';
  end if;
  if v_pin.lng is null or v_pin.lng < -180 or v_pin.lng > 180 then
    raise exception 'lng must be between -180 and 180';
  end if;

  if p_patch ? 'city' then v_pin.city := p_patch->>'city'; end if;
  if p_patch ? 'state_province' then v_pin.state_province := p_patch->>'state_province'; end if;
  if p_patch ? 'country' then v_pin.country := p_patch->>'country'; end if;
  if p_patch ? 'country_code' then v_pin.country_code := p_patch->>'country_code'; end if;
  if p_patch ? 'gender_identity' then v_pin.gender_identity := p_patch->>'gender_identity'; end if;

  if char_length(coalesce(v_pin.city, '')) > 120 then
    raise exception 'city must be 120 characters or fewer';
  end if;
  if char_length(coalesce(v_pin.state_province, '')) > 120 then
    raise exception 'state_province must be 120 characters or fewer';
  end if;
  if char_length(coalesce(v_pin.country, '')) > 64 then
    raise exception 'country must be 64 characters or fewer';
  end if;
  if char_length(coalesce(v_pin.country_code, '')) > 16 then
    raise exception 'country_code must be 16 characters or fewer';
  end if;

  if p_patch ? 'seeking' then
    if jsonb_typeof(p_patch->'seeking') = 'array' then
      v_pin.seeking := coalesce(
        (select array_agg(value::text) from jsonb_array_elements_text(p_patch->'seeking')),
        '{}'::text[]
      );
    else
      raise exception 'seeking must be an array';
    end if;
  end if;

  if p_patch ? 'interest_tags' then
    if jsonb_typeof(p_patch->'interest_tags') = 'array' then
      v_pin.interest_tags := coalesce(
        (select array_agg(value::text) from jsonb_array_elements_text(p_patch->'interest_tags')),
        null
      );
    else
      v_pin.interest_tags := null;
    end if;
  end if;

  if p_patch ? 'note' then v_pin.note := p_patch->>'note'; end if;
  if p_patch ? 'icon' then v_pin.icon := p_patch->>'icon'; end if;
  if p_patch ? 'nickname' then v_pin.nickname := p_patch->>'nickname'; end if;

  if char_length(coalesce(v_pin.icon, '')) > 16 then
    raise exception 'icon must be 16 characters or fewer';
  end if;

  if p_patch ? 'age' then
    v_pin.age := (p_patch->>'age')::integer;
    if v_pin.age is not null and (v_pin.age < 18 or v_pin.age > 120) then
      raise exception 'age must be between 18 and 120';
    end if;
  end if;

  if p_patch ? 'genders' then
    if jsonb_typeof(p_patch->'genders') = 'array' then
      v_pin.genders := coalesce(
        (select array_agg(value::text) from jsonb_array_elements_text(p_patch->'genders')),
        '{}'::text[]
      );
    else
      raise exception 'genders must be an array';
    end if;
  end if;

  if p_patch ? 'expires_at' then
    v_pin.expires_at := (p_patch->>'expires_at')::timestamptz;
  end if;

  if p_patch ? 'never_delete' then
    v_pin.never_delete := coalesce((p_patch->>'never_delete')::boolean, false);
  end if;

  -- Admin email can be passed either as a top-level key or inside contact_methods
  v_admin_email := v_secret.admin_email;
  if p_patch ? '__admin_email' then
    v_admin_email := trim(both from p_patch->>'__admin_email');
  elsif p_patch ? 'admin_email' then
    v_admin_email := trim(both from p_patch->>'admin_email');
  end if;

  if p_patch ? 'contact_methods' then
    if jsonb_typeof(p_patch->'contact_methods') in ('object', 'null') then
      v_contacts := coalesce(p_patch->'contact_methods', '{}'::jsonb);
    else
      raise exception 'contact_methods must be a JSON object';
    end if;
  else
    v_contacts := v_pin.contact_methods;
  end if;

  if v_contacts ? '__admin_email' then
    v_admin_email := trim(both from v_contacts->>'__admin_email');
  end if;

  if v_admin_email is null or v_admin_email = '' then
    raise exception 'admin email is required to update a pin';
  end if;

  if v_admin_email !~* '^[^\s@]+@[^\s@]+\.[^\s@]+$' then
    raise exception 'admin email must be a valid email address';
  end if;

  -- Strip admin email from the public pins table and sync sidecar
  v_contacts := v_contacts - '__admin_email';
  v_pin.contact_methods := v_contacts;

  v_secret_rotated :=
    (v_secret.admin_email is null or v_secret.admin_email = '') or
    (lower(v_admin_email) is distinct from lower(v_secret.admin_email));

  if v_secret_rotated then
    select count(*)
      into v_email_count
      from public.pin_owner_secrets
     where lower(admin_email) = lower(v_admin_email)
       and created_at > now() - interval '1 hour';

    if v_email_count >= 3 then
      raise exception 'too many magic link requests for this email; please try again later';
    end if;

    delete from public.pin_owner_secrets where pin_id = p_pin_id;
    insert into public.pin_owner_secrets (pin_id, secret_token, admin_email, other_contacts)
    values (p_pin_id, gen_random_uuid(), v_admin_email, v_contacts);
  else
    update public.pin_owner_secrets
       set admin_email = v_admin_email,
           other_contacts = v_contacts
     where pin_id = p_pin_id;
  end if;

  -- Determine whether edits require moderator review
  v_nickname_changed := coalesce(trim(v_pin.nickname), '') is distinct from coalesce(trim(v_old_pin.nickname), '');
  v_note_changed := coalesce(trim(v_pin.note), '') is distinct from coalesce(trim(v_old_pin.note), '');

  v_interests_changed := (
    select coalesce(array_agg(lower(trim(x)) order by lower(trim(x))), '{}'::text[])
      from unnest(coalesce(v_pin.interest_tags, '{}'::text[])) as x
     where trim(x) <> ''
  ) is distinct from (
    select coalesce(array_agg(lower(trim(x)) order by lower(trim(x))), '{}'::text[])
      from unnest(coalesce(v_old_pin.interest_tags, '{}'::text[])) as x
     where trim(x) <> ''
  );

  v_contacts_changed := coalesce(v_pin.contact_methods, '{}'::jsonb) is distinct from coalesce(v_old_pin.contact_methods, '{}'::jsonb);

  v_genders_changed := (
    select coalesce(array_agg(lower(trim(x)) order by lower(trim(x))), '{}'::text[])
      from unnest(coalesce(v_pin.genders, '{}'::text[])) as x
     where trim(x) <> ''
  ) is distinct from (
    select coalesce(array_agg(lower(trim(x)) order by lower(trim(x))), '{}'::text[])
      from unnest(coalesce(v_old_pin.genders, '{}'::text[])) as x
     where trim(x) <> ''
  );

  v_seeking_changed := (
    select coalesce(array_agg(lower(trim(x)) order by lower(trim(x))), '{}'::text[])
      from unnest(coalesce(v_pin.seeking, '{}'::text[])) as x
     where trim(x) <> ''
  ) is distinct from (
    select coalesce(array_agg(lower(trim(x)) order by lower(trim(x))), '{}'::text[])
      from unnest(coalesce(v_old_pin.seeking, '{}'::text[])) as x
     where trim(x) <> ''
  );

  if v_genders_changed then
    if exists (
      select 1
        from unnest(coalesce(v_pin.genders, '{}'::text[])) as g
       where trim(g) <> ''
         and lower(trim(g)) not in ('man', 'woman', 'non-binary', 'nonbinary', 'trans')
         and not exists (
           select 1
             from public.bubble_options bo
            where bo.field = 'gender_identity'
              and bo.status = 'approved'
              and lower(trim(bo.label)) = lower(trim(g))
         )
    ) then
      v_unapproved_gender_or_seeking := true;
    end if;
  end if;

  if v_seeking_changed then
    if exists (
      select 1
        from unnest(coalesce(v_pin.seeking, '{}'::text[])) as s
       where trim(s) <> ''
         and lower(trim(s)) not in ('men', 'women', 'man', 'woman', 'non-binary', 'nonbinary', 'trans')
         and not exists (
           select 1
             from public.bubble_options bo
            where bo.field = 'seeking'
              and bo.status = 'approved'
              and lower(trim(bo.label)) = lower(trim(s))
         )
    ) then
      v_unapproved_gender_or_seeking := true;
    end if;
  end if;

  v_requires_moderation :=
    (v_old_pin.status <> 'approved')
    or v_nickname_changed
    or v_note_changed
    or v_interests_changed
    or v_contacts_changed
    or v_unapproved_gender_or_seeking;

  if v_requires_moderation then
    v_pin.status := 'pending';
    v_pin.approved := false;
    v_pin.approved_at := null;
  else
    v_pin.status := 'approved';
    v_pin.approved := true;
    v_pin.approved_at := v_old_pin.approved_at;
  end if;

  update public.pins
     set lat = v_pin.lat,
         lng = v_pin.lng,
         city = v_pin.city,
         state_province = v_pin.state_province,
         country = v_pin.country,
         country_code = v_pin.country_code,
         gender_identity = v_pin.gender_identity,
         seeking = v_pin.seeking,
         interest_tags = v_pin.interest_tags,
         note = v_pin.note,
         icon = v_pin.icon,
         nickname = v_pin.nickname,
         age = v_pin.age,
         genders = v_pin.genders,
         contact_methods = v_pin.contact_methods,
         status = v_pin.status,
         approved = v_pin.approved,
         submitted_at = v_pin.submitted_at,
         approved_at = v_pin.approved_at,
         ip_hash = v_pin.ip_hash,
         expires_at = v_pin.expires_at,
         never_delete = v_pin.never_delete
   where id = p_pin_id
   returning * into v_result;

  return jsonb_build_object(
    'pin', to_jsonb(v_result) - 'ip_hash' - 'fingerprint_hash' - 'created_by' - 'banned_at' - 'ban_reason' - 'banned_by' - 'banned_by_email',
    'secret_rotated', v_secret_rotated,
    'admin_email', v_admin_email,
    'requires_moderation', v_requires_moderation
  );
end;
$function$;

grant execute on function public.get_pin_edit_state(uuid, uuid) to anon, authenticated, service_role;
grant execute on function public.update_pin_via_secret(uuid, uuid, jsonb, boolean) to anon, authenticated, service_role;

-- 5. Protect banned pins from daily automatic expiry cleanup
create extension if not exists pg_cron with schema pg_catalog;

do $$
declare
  v_job_id bigint;
begin
  select jobid
    into v_job_id
    from cron.job
   where jobname = 'purge-expired-pins-daily'
   limit 1;

  if v_job_id is not null then
    perform cron.unschedule(v_job_id);
  end if;

  perform cron.schedule(
    'purge-expired-pins-daily',
    '0 3 * * *',
    $job$
      delete from public.pins
       where never_delete = false
         and expires_at <= now()
         and status <> 'banned';
    $job$
  );
end $$;
