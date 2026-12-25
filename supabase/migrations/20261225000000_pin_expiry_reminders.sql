-- Track automated 3-day pin expiration reminder emails and schedule daily
-- invocation of the send-expiry-reminders Edge Function via pg_cron + pg_net.
--
-- Auth resolution order in invoke_pin_expiry_reminders():
--   1. Supabase Vault secret `expiry_reminder_secret`
--   2. Supabase Vault secret `magic_link_webhook_secret`
--   3. Existing `magic-links` webhook trigger Authorization header on public.pin_owner_secrets

set check_function_bodies = off;

-- 1. Track which expires_at timestamp has already had a reminder sent.
--    Comparing expiry_reminder_sent_for against expires_at prevents duplicates
--    while automatically allowing a fresh reminder if the owner extends the date.
alter table public.pins
  add column if not exists expiry_reminder_sent_for timestamptz;

create index if not exists pins_expiring_reminder_idx
  on public.pins (expires_at)
  where never_delete = false
    and expires_at is not null
    and status in ('approved', 'pending');

-- 2. Helper invoked by pg_cron to call the send-expiry-reminders Edge Function
create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

create or replace function public.invoke_pin_expiry_reminders()
returns void
language plpgsql
security definer
set search_path to 'public', 'extensions', 'vault'
as $$
declare
  v_project_url text;
  v_secret text;
  v_trigger_def text;
begin
  select decrypted_secret
    into v_project_url
    from vault.decrypted_secrets
   where name = 'project_url'
   limit 1;

  v_project_url := coalesce(
    nullif(trim(both '/' from coalesce(v_project_url, '')), ''),
    'https://ymdwxxcvhxcwjzecxhvb.supabase.co'
  );

  select decrypted_secret
    into v_secret
    from vault.decrypted_secrets
   where name in ('expiry_reminder_secret', 'magic_link_webhook_secret')
   order by case name when 'expiry_reminder_secret' then 0 else 1 end
   limit 1;

  -- Fallback: reuse the Bearer token already configured on the magic-links trigger
  if v_secret is null or trim(v_secret) = '' then
    select pg_get_triggerdef(t.oid)
      into v_trigger_def
      from pg_trigger t
      join pg_class c on c.oid = t.tgrelid
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relname = 'pin_owner_secrets'
       and t.tgname = 'magic-links'
       and not t.tgisinternal
     limit 1;

    if v_trigger_def is not null then
      v_secret := substring(v_trigger_def from '(?i)"authorization"\s*:\s*"bearer\s+([^"]+)"');
      if v_secret = '<MAGIC_LINK_WEBHOOK_SECRET>' then
        v_secret := null;
      end if;
    end if;
  end if;

  if v_secret is null or trim(v_secret) = '' then
    raise warning 'invoke_pin_expiry_reminders: no webhook secret found in Vault or magic-links trigger; skipping.';
    return;
  end if;

  perform net.http_post(
    url := v_project_url || '/functions/v1/send-expiry-reminders',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || trim(v_secret)
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 10000
  );
end;
$$;

revoke all on function public.invoke_pin_expiry_reminders() from public, anon, authenticated;
grant execute on function public.invoke_pin_expiry_reminders() to service_role;

-- 3. Schedule daily at 03:15 UTC (15 minutes after purge-expired-pins-daily at 03:00 UTC)
do $$
declare
  v_job_id bigint;
begin
  select jobid
    into v_job_id
    from cron.job
   where jobname = 'send-pin-expiry-reminders-daily'
   limit 1;

  if v_job_id is not null then
    perform cron.unschedule(v_job_id);
  end if;

  perform cron.schedule(
    'send-pin-expiry-reminders-daily',
    '15 3 * * *',
    $job$select public.invoke_pin_expiry_reminders();$job$
  );
end $$;
