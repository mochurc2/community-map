-- Moderation console overhaul, bubble sync/merge RPCs, visitor traffic stats,
-- and selective auto-approval for pin edits via secret link.

set check_function_bodies = off;

-- 1. Allow authenticated moderators to read pin_owner_secrets (admin_email, secret_token, created_at)
grant select on table public.pin_owner_secrets to authenticated;

drop policy if exists "Authenticated moderators can read pin owner secrets" on public.pin_owner_secrets;
create policy "Authenticated moderators can read pin owner secrets"
  on public.pin_owner_secrets
  as permissive
  for select
  to authenticated
  using (public.is_moderator(auth.uid()));

-- 2. Moderator-only notes/reports on messages (never exposed to public/Turnstile clients)
alter table public.messages
  add column if not exists parent_message_id uuid references public.messages(id) on delete cascade;

create index if not exists messages_parent_message_idx
  on public.messages (parent_message_id);

alter table public.messages
  drop constraint if exists messages_kind_check;

alter table public.messages
  add constraint messages_kind_check
  check (kind = any (array['site_feedback'::text, 'pin_report'::text, 'mod_note'::text]));

-- 3. Atomic Bubble Rename / Merge / Delete RPCs (moderator-only)
create or replace function public.mod_rewrite_pin_array(
  p_arr text[],
  p_old text,
  p_new text default null
) returns text[]
 language sql
 immutable
 set search_path to 'public'
as $function$
  select coalesce(
    (
      select array_agg(deduped.val order by deduped.first_ord)
      from (
        select distinct on (lower(trim(mapped.val)))
          mapped.val,
          mapped.ord as first_ord
        from (
          select
            case
              when lower(trim(elem)) = lower(trim(p_old)) then nullif(trim(p_new), '')
              else elem
            end as val,
            ord
          from unnest(coalesce(p_arr, '{}'::text[])) with ordinality as u(elem, ord)
        ) mapped
        where mapped.val is not null and trim(mapped.val) <> ''
        order by lower(trim(mapped.val)), mapped.ord
      ) deduped
    ),
    '{}'::text[]
  );
$function$;

revoke all on function public.mod_rewrite_pin_array(text[], text, text) from public, anon;
grant execute on function public.mod_rewrite_pin_array(text[], text, text) to authenticated, service_role;

create or replace function public.mod_rename_or_merge_bubble(
  p_field text,
  p_source_id bigint,
  p_new_label text default null,
  p_new_status text default null,
  p_target_id bigint default null
) returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_source public.bubble_options%rowtype;
  v_target public.bubble_options%rowtype;
  v_final_label text;
  v_final_status text;
  v_updated_pins integer := 0;
begin
  if not public.is_current_user_moderator() then
    raise exception 'moderator privileges required';
  end if;

  if p_field not in ('gender_identity', 'seeking', 'interest_tags') then
    raise exception 'unsupported bubble field: %', p_field;
  end if;

  select *
    into v_source
    from public.bubble_options
   where id = p_source_id
     and field = p_field
   for update;

  if not found then
    raise exception 'source bubble option not found';
  end if;

  -- Merge branch: overwrite source label on all pins with target label and delete source bubble
  if p_target_id is not null and p_target_id <> p_source_id then
    select *
      into v_target
      from public.bubble_options
     where id = p_target_id
       and field = p_field
     for update;

    if not found then
      raise exception 'target bubble option not found';
    end if;

    if p_field = 'interest_tags' then
      update public.pins
         set interest_tags = public.mod_rewrite_pin_array(interest_tags, v_source.label, v_target.label)
       where interest_tags is not null
         and exists (
           select 1
             from unnest(interest_tags) as t
            where lower(trim(t)) = lower(trim(v_source.label))
         );
      get diagnostics v_updated_pins = row_count;
    elsif p_field = 'seeking' then
      update public.pins
         set seeking = public.mod_rewrite_pin_array(seeking, v_source.label, v_target.label)
       where seeking is not null
         and exists (
           select 1
             from unnest(seeking) as t
            where lower(trim(t)) = lower(trim(v_source.label))
         );
      get diagnostics v_updated_pins = row_count;
    elsif p_field = 'gender_identity' then
      update public.pins
         set genders = public.mod_rewrite_pin_array(genders, v_source.label, v_target.label),
             gender_identity = case
               when lower(trim(coalesce(gender_identity, ''))) = lower(trim(v_source.label))
                 then v_target.label
               else gender_identity
             end
       where lower(trim(coalesce(gender_identity, ''))) = lower(trim(v_source.label))
          or exists (
            select 1
              from unnest(coalesce(genders, '{}'::text[])) as t
             where lower(trim(t)) = lower(trim(v_source.label))
          );
      get diagnostics v_updated_pins = row_count;
    end if;

    delete from public.bubble_options where id = p_source_id;

    return jsonb_build_object(
      'action', 'merged',
      'target_id', v_target.id,
      'target_label', v_target.label,
      'updated_pins', v_updated_pins
    );
  end if;

  -- Rename / Update branch
  v_final_label := coalesce(nullif(trim(p_new_label), ''), v_source.label);
  v_final_status := coalesce(nullif(trim(p_new_status), ''), v_source.status);

  if v_final_status not in ('pending', 'approved', 'rejected') then
    raise exception 'invalid status: %', v_final_status;
  end if;

  if exists (
    select 1
      from public.bubble_options
     where field = p_field
       and id <> p_source_id
       and lower(trim(label)) = lower(trim(v_final_label))
  ) then
    raise exception 'a bubble with label "%" already exists in %', v_final_label, p_field;
  end if;

  update public.bubble_options
     set label = v_final_label,
         status = v_final_status
   where id = p_source_id;

  if v_final_label is distinct from v_source.label then
    if p_field = 'interest_tags' then
      update public.pins
         set interest_tags = public.mod_rewrite_pin_array(interest_tags, v_source.label, v_final_label)
       where interest_tags is not null
         and exists (
           select 1
             from unnest(interest_tags) as t
            where lower(trim(t)) = lower(trim(v_source.label))
         );
      get diagnostics v_updated_pins = row_count;
    elsif p_field = 'seeking' then
      update public.pins
         set seeking = public.mod_rewrite_pin_array(seeking, v_source.label, v_final_label)
       where seeking is not null
         and exists (
           select 1
             from unnest(seeking) as t
            where lower(trim(t)) = lower(trim(v_source.label))
         );
      get diagnostics v_updated_pins = row_count;
    elsif p_field = 'gender_identity' then
      update public.pins
         set genders = public.mod_rewrite_pin_array(genders, v_source.label, v_final_label),
             gender_identity = case
               when lower(trim(coalesce(gender_identity, ''))) = lower(trim(v_source.label))
                 then v_final_label
               else gender_identity
             end
       where lower(trim(coalesce(gender_identity, ''))) = lower(trim(v_source.label))
          or exists (
            select 1
              from unnest(coalesce(genders, '{}'::text[])) as t
             where lower(trim(t)) = lower(trim(v_source.label))
          );
      get diagnostics v_updated_pins = row_count;
    end if;
  end if;

  return jsonb_build_object(
    'action', 'updated',
    'id', p_source_id,
    'label', v_final_label,
    'status', v_final_status,
    'updated_pins', v_updated_pins
  );
end;
$function$;

revoke all on function public.mod_rename_or_merge_bubble(text, bigint, text, text, bigint) from public, anon;
grant execute on function public.mod_rename_or_merge_bubble(text, bigint, text, text, bigint) to authenticated, service_role;

create or replace function public.mod_delete_bubble(
  p_id bigint,
  p_remove_from_pins boolean default true
) returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_row public.bubble_options%rowtype;
  v_updated_pins integer := 0;
begin
  if not public.is_current_user_moderator() then
    raise exception 'moderator privileges required';
  end if;

  select *
    into v_row
    from public.bubble_options
   where id = p_id
   for update;

  if not found then
    raise exception 'bubble option not found';
  end if;

  delete from public.bubble_options where id = p_id;

  if p_remove_from_pins then
    if v_row.field = 'interest_tags' then
      update public.pins
         set interest_tags = public.mod_rewrite_pin_array(interest_tags, v_row.label, null)
       where interest_tags is not null
         and exists (
           select 1
             from unnest(interest_tags) as t
            where lower(trim(t)) = lower(trim(v_row.label))
         );
      get diagnostics v_updated_pins = row_count;
    elsif v_row.field = 'seeking' then
      update public.pins
         set seeking = public.mod_rewrite_pin_array(seeking, v_row.label, null)
       where seeking is not null
         and exists (
           select 1
             from unnest(seeking) as t
            where lower(trim(t)) = lower(trim(v_row.label))
         );
      get diagnostics v_updated_pins = row_count;
    elsif v_row.field = 'gender_identity' then
      update public.pins
         set genders = public.mod_rewrite_pin_array(genders, v_row.label, null)
       where genders is not null
         and exists (
           select 1
             from unnest(genders) as t
            where lower(trim(t)) = lower(trim(v_row.label))
         );
      get diagnostics v_updated_pins = row_count;
    end if;
  end if;

  return jsonb_build_object(
    'deleted', true,
    'updated_pins', v_updated_pins
  );
end;
$function$;

revoke all on function public.mod_delete_bubble(bigint, boolean) from public, anon;
grant execute on function public.mod_delete_bubble(bigint, boolean) to authenticated, service_role;

-- 4. Aggregated visitor traffic & analytics RPC (moderator-only, no PII returned)
create or replace function public.get_moderation_traffic_stats(p_days integer default 90)
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path to 'public'
as $function$
declare
  v_days integer := least(greatest(coalesce(p_days, 90), 1), 365);
  v_total_sessions bigint := 0;
  v_total_unique bigint := 0;
  v_active_sessions bigint := 0;
  v_sessions_24h bigint := 0;
  v_unique_24h bigint := 0;
  v_sessions_7d bigint := 0;
  v_unique_7d bigint := 0;
  v_sessions_30d bigint := 0;
  v_unique_30d bigint := 0;
  v_daily jsonb := '[]'::jsonb;
  v_by_hour jsonb := '[]'::jsonb;
begin
  if not public.is_current_user_moderator() then
    raise exception 'moderator privileges required';
  end if;

  select
    count(*),
    count(distinct coalesce(nullif(fingerprint, ''), host(ip), id::text)),
    count(*) filter (where expires_at > now()),
    count(*) filter (where issued_at >= now() - interval '24 hours'),
    count(distinct coalesce(nullif(fingerprint, ''), host(ip), id::text))
      filter (where issued_at >= now() - interval '24 hours'),
    count(*) filter (where issued_at >= now() - interval '7 days'),
    count(distinct coalesce(nullif(fingerprint, ''), host(ip), id::text))
      filter (where issued_at >= now() - interval '7 days'),
    count(*) filter (where issued_at >= now() - interval '30 days'),
    count(distinct coalesce(nullif(fingerprint, ''), host(ip), id::text))
      filter (where issued_at >= now() - interval '30 days')
  into
    v_total_sessions,
    v_total_unique,
    v_active_sessions,
    v_sessions_24h,
    v_unique_24h,
    v_sessions_7d,
    v_unique_7d,
    v_sessions_30d,
    v_unique_30d
  from public.turnstile_sessions;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'date', to_char(d.day, 'YYYY-MM-DD'),
        'sessions', coalesce(s.sessions, 0),
        'unique_visitors', coalesce(s.unique_visitors, 0)
      )
      order by d.day
    ),
    '[]'::jsonb
  )
  into v_daily
  from generate_series(
    ((now() at time zone 'utc')::date - (v_days - 1)),
    (now() at time zone 'utc')::date,
    interval '1 day'
  ) as d(day)
  left join (
    select
      (issued_at at time zone 'utc')::date as day,
      count(*) as sessions,
      count(distinct coalesce(nullif(fingerprint, ''), host(ip), id::text)) as unique_visitors
    from public.turnstile_sessions
    where issued_at >= (((now() at time zone 'utc')::date - (v_days - 1))::timestamp at time zone 'utc')
    group by 1
  ) s on s.day = d.day::date;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'hour', h.hour,
        'sessions', coalesce(s.sessions, 0)
      )
      order by h.hour
    ),
    '[]'::jsonb
  )
  into v_by_hour
  from generate_series(0, 23) as h(hour)
  left join (
    select
      extract(hour from (issued_at at time zone 'utc'))::integer as hour,
      count(*) as sessions
    from public.turnstile_sessions
    where issued_at >= now() - interval '30 days'
    group by 1
  ) s on s.hour = h.hour;

  return jsonb_build_object(
    'total_sessions', v_total_sessions,
    'total_unique_visitors', v_total_unique,
    'active_sessions', v_active_sessions,
    'sessions_24h', v_sessions_24h,
    'unique_24h', v_unique_24h,
    'sessions_7d', v_sessions_7d,
    'unique_7d', v_unique_7d,
    'sessions_30d', v_sessions_30d,
    'unique_30d', v_unique_30d,
    'daily', v_daily,
    'by_hour_utc', v_by_hour
  );
end;
$function$;

revoke all on function public.get_moderation_traffic_stats(integer) from public, anon;
grant execute on function public.get_moderation_traffic_stats(integer) to authenticated, service_role;

-- 5. Selective auto-approval in update_pin_via_secret:
--    Location, icon, age, approved gender/seeking, delete date, and admin email
--    keep an approved pin live immediately; edits to nickname, note, interests,
--    contact_methods, or unapproved gender/seeking still require moderator review.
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
    'pin', to_jsonb(v_result) - 'ip_hash' - 'created_by',
    'secret_rotated', v_secret_rotated,
    'admin_email', v_admin_email,
    'requires_moderation', v_requires_moderation
  );
end;
$function$;

grant execute on function public.update_pin_via_secret(uuid, uuid, jsonb, boolean) to anon, authenticated, service_role;
