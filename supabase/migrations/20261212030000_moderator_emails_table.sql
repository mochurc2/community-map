-- Moderator outbound & inbound email log + threading support

set check_function_bodies = off;

create table if not exists public.moderator_emails (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null,
  direction text not null check (direction in ('outbound', 'inbound')),
  status text not null default 'open' check (status in ('open', 'resolved')),
  from_email text not null,
  to_email text not null,
  reply_to text,
  subject text not null default '(No subject)',
  text_body text not null default '',
  html_body text,
  resend_email_id text,
  rfc_message_id text,
  in_reply_to text,
  references_header text,
  pin_id uuid references public.pins(id) on delete set null,
  parent_message_id uuid references public.messages(id) on delete set null,
  sent_by uuid references auth.users(id) on delete set null,
  attachments jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists moderator_emails_thread_created_idx
  on public.moderator_emails (thread_id, created_at asc);

create index if not exists moderator_emails_created_idx
  on public.moderator_emails (created_at desc);

create index if not exists moderator_emails_pin_idx
  on public.moderator_emails (pin_id)
  where pin_id is not null;

create unique index if not exists moderator_emails_resend_id_uidx
  on public.moderator_emails (resend_email_id)
  where resend_email_id is not null;

create index if not exists moderator_emails_rfc_msg_id_idx
  on public.moderator_emails (rfc_message_id)
  where rfc_message_id is not null;

create index if not exists moderator_emails_to_lower_idx
  on public.moderator_emails (lower(to_email), created_at desc);

create index if not exists moderator_emails_from_lower_idx
  on public.moderator_emails (lower(from_email), created_at desc);

alter table public.moderator_emails enable row level security;
alter table public.moderator_emails replica identity full;

revoke all on table public.moderator_emails from public, anon, authenticated;
grant select, update, delete on table public.moderator_emails to authenticated;
grant all on table public.moderator_emails to service_role;

drop policy if exists "Moderators can read moderator emails" on public.moderator_emails;
create policy "Moderators can read moderator emails"
  on public.moderator_emails
  as permissive
  for select
  to authenticated
  using (public.is_moderator(auth.uid()));

drop policy if exists "Moderators can update moderator emails" on public.moderator_emails;
create policy "Moderators can update moderator emails"
  on public.moderator_emails
  as permissive
  for update
  to authenticated
  using (public.is_moderator(auth.uid()))
  with check (public.is_moderator(auth.uid()));

drop policy if exists "Moderators can delete moderator emails" on public.moderator_emails;
create policy "Moderators can delete moderator emails"
  on public.moderator_emails
  as permissive
  for delete
  to authenticated
  using (public.is_moderator(auth.uid()));

do $$
begin
  if not exists (
    select 1
      from pg_publication_tables
     where pubname = 'supabase_realtime'
       and schemaname = 'public'
       and tablename = 'moderator_emails'
  ) then
    alter publication supabase_realtime add table public.moderator_emails;
  end if;
end $$;
