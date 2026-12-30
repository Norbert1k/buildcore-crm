-- 069: mailboxes the CRM can read. Clara's (read, file, send) and, once they sign in themselves, colleagues' (read only).
-- The sign-in keys here can be seen by nobody: no policies, no grants. Only the mailbox function uses them.
create table if not exists public.mailboxes (
  id uuid primary key default gen_random_uuid(), address text not null unique, person text,
  mode text not null default 'read' check (mode in ('manage','read')), enabled boolean not null default true,
  refresh_token text, pending jsonb, connected_at timestamptz, read_from timestamptz, sent_from timestamptz, last_run timestamptz, last_note text
);
create table if not exists public.mailbox_messages (
  id uuid primary key default gen_random_uuid(), mailbox_id uuid not null references public.mailboxes(id) on delete cascade,
  message_id text not null, internet_id text not null, conversation_id text, sent_by_us boolean not null default false,
  subject text, from_email text, received_at timestamptz, item_ids uuid[] not null default '{}',
  state text not null default 'reading' check (state in ('reading','filed','person','skipped','held')),
  project_id uuid references public.projects(id) on delete set null, folder text, triage jsonb, created_at timestamptz not null default now(), done_at timestamptz,
  unique (mailbox_id, internet_id)
);
create index if not exists mailbox_messages_state on public.mailbox_messages(state);
alter table public.mailboxes enable row level security; alter table public.mailbox_messages enable row level security;
revoke all on public.mailboxes, public.mailbox_messages from anon, authenticated;
insert into public.mailboxes(address, person, mode) values ('admin@cltd.co.uk', 'Clara Marsh', 'manage') on conflict (address) do nothing;

-- Attachments wait here until they've been checked; nobody can open this bucket
insert into storage.buckets(id, name, public) values ('mail-in', 'mail-in', false) on conflict (id) do nothing;

-- What the Settings page may know about your own mailbox
create or replace function public.my_mailbox() returns jsonb language sql stable security definer set search_path = public as $$
  select case when public.is_crm_staff() then (select jsonb_build_object('address', m.address, 'connected', m.connected_at is not null and m.enabled, 'connected_at', m.connected_at, 'last_run', m.last_run)
    from mailboxes m join profiles p on lower(p.email) = m.address where p.id = auth.uid()) end $$;
revoke all on function public.my_mailbox() from public, anon; grant execute on function public.my_mailbox() to authenticated;

alter table public.crm_alerts add column if not exists emailed_at timestamptz, add column if not exists emailed_times int not null default 0;
create or replace function public.alert_emailed(p_id uuid) returns void language sql security definer set search_path = public as $$ update crm_alerts set emailed_at = now(), emailed_times = emailed_times + 1 where id = p_id $$;
revoke all on function public.alert_emailed(uuid) from public, anon, authenticated; grant execute on function public.alert_emailed(uuid) to service_role;
alter table public.doc_requests drop constraint if exists doc_requests_kind_check;
alter table public.doc_requests add constraint doc_requests_kind_check check (kind in ('supplier','subcontractor','insurance'));
