-- 068: the admin assistant's name, address and signature, and a record of every email it sends
alter table public.datasheet_settings add column if not exists signature text, add column if not exists signature_html text;
update public.datasheet_settings set from_email = 'Clara Marsh <admin@cltd.co.uk>',
  signature = E'Clara Marsh\nDigital Assistant\nCity Construction Group\nOne Canada Square, Canary Wharf, London E14 5AA\n0203 948 1930 | admin@cltd.co.uk' where id = 1;

create table if not exists public.assistant_emails (
  id uuid primary key default gen_random_uuid(), sent_at timestamptz not null default now(),
  kind text not null default 'team', project_id uuid references public.projects(id) on delete set null,
  to_emails text[] not null, cc_emails text[] not null default '{}', subject text not null, body text not null,
  ok boolean not null default false, note text
);
alter table public.assistant_emails enable row level security;
drop policy if exists assistant_emails_read on public.assistant_emails;
create policy assistant_emails_read on public.assistant_emails for select to authenticated using (public.is_crm_staff());
drop policy if exists "client wall" on public.assistant_emails;
create policy "client wall" on public.assistant_emails as restrictive for all to authenticated using (public.is_crm_staff()) with check (public.is_crm_staff());
revoke all on public.assistant_emails from anon;
revoke insert, update, delete on public.assistant_emails from authenticated;
