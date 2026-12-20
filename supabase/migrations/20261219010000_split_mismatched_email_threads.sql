-- One-time cleanup: split any existing moderator_emails rows that were previously
-- merged into an unrelated thread (different normalized subject and no RFC header match)
-- and re-link pin_id from any quoted /edit-pin?id=<uuid> magic link.

with thread_roots as (
  select distinct on (thread_id)
    thread_id,
    id as root_id,
    lower(trim(regexp_replace(coalesce(subject, ''), '^((re|fwd|fw)\s*:\s*)+', '', 'i'))) as root_subject
  from public.moderator_emails
  order by thread_id, created_at asc
),
mismatched as (
  select
    e.id,
    (regexp_match(
      coalesce(e.text_body, ''),
      '/edit-pin\?[^[:space:]"''<>]*\bid=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})',
      'i'
    ))[1]::uuid as extracted_pin_id
  from public.moderator_emails e
  join thread_roots r on r.thread_id = e.thread_id
  where e.id <> r.root_id
    and lower(trim(regexp_replace(coalesce(e.subject, ''), '^((re|fwd|fw)\s*:\s*)+', '', 'i'))) <> r.root_subject
    and not exists (
      select 1
      from public.moderator_emails p
      where p.thread_id = e.thread_id
        and p.id <> e.id
        and p.rfc_message_id is not null
        and (
          e.in_reply_to = p.rfc_message_id
          or coalesce(e.references_header, '') like '%' || p.rfc_message_id || '%'
        )
    )
)
update public.moderator_emails e
set
  thread_id = e.id,
  pin_id = coalesce(
    (select p.id from public.pins p where p.id = m.extracted_pin_id),
    e.pin_id
  )
from mismatched m
where e.id = m.id;
