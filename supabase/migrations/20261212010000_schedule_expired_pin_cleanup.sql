-- Enable pg_cron and schedule daily cleanup of expired pins (03:00 UTC)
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
    $job$delete from public.pins where never_delete = false and expires_at <= now();$job$
  );
end $$;
