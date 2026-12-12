-- Security, RLS, and schema repair migration
-- Note: After pushing this migration, verify in the Supabase Dashboard / DB that:
--   1. The "magic-links" trigger on public.pin_owner_secrets uses your real
--      MAGIC_LINK_WEBHOOK_SECRET header rather than the literal placeholder
--      '<MAGIC_LINK_WEBHOOK_SECRET>' written by earlier remote_schema dumps.
--   2. Optionally enable pg_cron to purge expired pins on a schedule, e.g.:
--      select cron.schedule(
--        'purge-expired-pins-daily',
--        '0 3 * * *',
--        $$delete from public.pins where never_delete = false and expires_at <= now();$$
--      );

set check_function_bodies = off;

-- 1. Lock down pending_pin_locations RLS and table privileges
drop policy if exists "Allow trigger to delete locations" on public.pending_pin_locations;
drop policy if exists "Allow trigger to insert locations" on public.pending_pin_locations;
drop policy if exists "Allow trigger to update locations" on public.pending_pin_locations;
drop policy if exists "Enable read access for all users" on public.pending_pin_locations;
drop policy if exists "Turnstile clients and moderators read pending pin locations" on public.pending_pin_locations;

revoke insert, update, delete on table public.pending_pin_locations from anon, authenticated;

create policy "Turnstile clients and moderators read pending pin locations"
  on public.pending_pin_locations
  as permissive
  for select
  to authenticated
  using (public.turnstile_verified() or public.is_moderator(auth.uid()));

-- 2. Revoke anon/authenticated execute on internal SECURITY DEFINER RPCs & drop debug_turnstile
revoke all on function public.bump_turnstile_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.bump_turnstile_limit(text, integer, integer) to service_role;

revoke all on function public.record_turnstile_session(uuid, text, inet, integer) from public, anon, authenticated;
grant execute on function public.record_turnstile_session(uuid, text, inet, integer) to service_role;

drop function if exists public.debug_turnstile();

-- Harden is_moderator so anon/authenticated cannot probe arbitrary UUIDs as an oracle
create or replace function public.is_moderator(uid uuid)
 returns boolean
 language sql
 stable
 security definer
 set search_path to 'public'
as $function$
  select
    uid is not null
    and uid = auth.uid()
    and exists (select 1 from public.moderators m where m.user_id = uid);
$function$;

revoke all on function public.is_moderator(uuid) from public, anon;
grant execute on function public.is_moderator(uuid) to authenticated, service_role;

-- Parameterless moderator check for the moderation console UI
create or replace function public.is_current_user_moderator()
 returns boolean
 language sql
 stable
 security definer
 set search_path to 'public'
as $function$
  select
    auth.uid() is not null
    and exists (select 1 from public.moderators m where m.user_id = auth.uid());
$function$;

revoke all on function public.is_current_user_moderator() from public, anon;
grant execute on function public.is_current_user_moderator() to authenticated, service_role;

-- 3. Harden search_path and NULL safety on helper functions
alter function public.sync_pending_pin_locations() set search_path to 'public';
alter function public.turnstile_verified() set search_path to 'public';

create or replace function public.is_request_owner(owner uuid)
 returns boolean
 language sql
 stable
 set search_path to 'public'
as $function$
  select owner is not null and owner = auth.uid();
$function$;

-- 4. Repair get_pin_edit_state & update_pin_via_secret (fixes 20251219192313_remote_schema regression)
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

  return jsonb_build_object(
    'pin', to_jsonb(v_pin) - 'ip_hash' - 'created_by',
    'admin_email', v_secret.admin_email,
    'has_admin_email', coalesce(nullif(v_secret.admin_email, ''), '') <> ''
  );
end;
$function$;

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
  v_contacts jsonb;
  v_admin_email text;
  v_result public.pins%rowtype;
  v_secret_rotated boolean := false;
  v_email_count integer := 0;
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

  if p_delete then
    delete from public.pins where id = p_pin_id;
    return jsonb_build_object('deleted', true);
  end if;

  select *
    into v_pin
    from public.pins
   where id = p_pin_id
   for update;

  if not found then
    raise exception 'pin not found';
  end if;

  if v_pin.status = 'rejected' then
    raise exception 'rejected pins cannot be edited or resubmitted';
  end if;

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

  -- Force moderation loop
  v_pin.status := 'pending';
  v_pin.approved := false;
  v_pin.approved_at := null;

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
    'pin', to_jsonb(v_result) - 'ip_hash' - 'created_by',
    'secret_rotated', v_secret_rotated,
    'admin_email', v_admin_email
  );
end;
$function$;

grant execute on function public.get_pin_edit_state(uuid, uuid) to anon, authenticated, service_role;
grant execute on function public.update_pin_via_secret(uuid, uuid, jsonb, boolean) to anon, authenticated, service_role;

-- 5. Email-bombing & insert throttling in pins_capture_owner_secret
create index if not exists pin_owner_secrets_email_created_idx
  on public.pin_owner_secrets (lower(admin_email), created_at desc);

create index if not exists pins_created_by_submitted_idx
  on public.pins (created_by, submitted_at desc);

create or replace function public.pins_capture_owner_secret()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_contact_methods jsonb;
  v_admin_email text;
  v_secret uuid;
  v_email_count integer := 0;
  v_session_count integer := 0;
begin
  -- Ensure we always have an id available for the FK insert
  new.id := coalesce(new.id, gen_random_uuid());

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

-- 6. Tighten pins & bubble_options RLS, constraints, Realtime, and default privileges
drop policy if exists "Turnstile clients read approved pins" on public.pins;
create policy "Turnstile clients read approved pins"
  on public.pins
  as permissive
  for select
  to public
  using (
    public.turnstile_verified()
    and status = 'approved'::text
    and (never_delete = true or expires_at is null or expires_at > now())
  );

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
    and (created_by is null or created_by = auth.uid())
  );

drop policy if exists "Turnstile clients add bubble options" on public.bubble_options;
create policy "Turnstile clients add bubble options"
  on public.bubble_options
  as permissive
  for insert
  to public
  with check (
    public.turnstile_verified()
    and status = 'pending'::text
    and (created_by is null or created_by = auth.uid())
  );

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'pins_age_range_check' and conrelid = 'public.pins'::regclass
  ) then
    alter table public.pins
      add constraint pins_age_range_check check (age is null or (age >= 18 and age <= 120)) not valid;
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'pins_lat_range_check' and conrelid = 'public.pins'::regclass
  ) then
    alter table public.pins
      add constraint pins_lat_range_check check (lat >= -90 and lat <= 90) not valid;
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'pins_lng_range_check' and conrelid = 'public.pins'::regclass
  ) then
    alter table public.pins
      add constraint pins_lng_range_check check (lng >= -180 and lng <= 180) not valid;
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'pins_nickname_len_check' and conrelid = 'public.pins'::regclass
  ) then
    alter table public.pins
      add constraint pins_nickname_len_check check (nickname is null or char_length(nickname) <= 32) not valid;
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'pins_note_len_check' and conrelid = 'public.pins'::regclass
  ) then
    alter table public.pins
      add constraint pins_note_len_check check (note is null or char_length(note) <= 500) not valid;
  end if;
end $$;

-- Ensure Realtime UPDATE payloads on pins include previous status
alter table public.pins replica identity full;

-- Prevent future objects created by postgres in public from automatically granting ALL to anon/authenticated
alter default privileges for role postgres in schema public revoke all on functions from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated;
