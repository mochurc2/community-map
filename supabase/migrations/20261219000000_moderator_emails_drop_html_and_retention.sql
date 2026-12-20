-- Drop unused html_body column from public.moderator_emails and schedule daily
-- pg_cron cleanup for resolved email threads inactive for 60+ days (04:00 UTC).

alter table public.moderator_emails
  drop column if exists html_body;

create extension if not exists pg_cron with schema pg_catalog;

do $$
declare
  v_job_id bigint;
begin
  select jobid
    into v_job_id
    from cron.job
   where jobname = 'purge-resolved-moderator-emails-daily'
   limit 1;

  if v_job_id is not null then
    perform cron.unschedule(v_job_id);
  end if;

  perform cron.schedule(
    'purge-resolved-moderator-emails-daily',
    '0 4 * * *',
    $job$
      delete from public.moderator_emails
      where thread_id in (
        select thread_id
          from public.moderator_emails
         group by thread_id
        having bool_and(status = 'resolved')
           and max(created_at) < now() - interval '60 days'
      );
    $job$
  );
end $$;
