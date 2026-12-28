-- 057 — Drawings checked against the Design portal
-- design_register: every drawing version in the Design portal (number and
-- revision from its title block). A copy of the portal's list, refreshed hourly
-- by the Inbox agent; the portal stays the master. design_checks: result per job.
create table if not exists public.design_register (
  id           text primary key,                -- the portal's version id
  project_id   uuid not null references public.projects(id) on delete cascade,
  file_id      text not null,
  name         text not null,
  folder       text,
  number       text,
  revision     text,
  file_size    bigint,
  is_current   boolean not null default true,
  uploaded_at  timestamptz,
  synced_at    timestamptz not null default now()
);
create index if not exists design_register_project on public.design_register (project_id);
create table if not exists public.design_checks (
  project_id   uuid primary key references public.projects(id) on delete cascade,
  checked_at   timestamptz not null default now(),
  portal_files int not null default 0,
  moved        int not null default 0,
  newer        jsonb not null default '[]',     -- CRM copies newer than the portal: the design team should upload them
  note         text
);
alter table public.design_checks add column if not exists skipped jsonb not null default '{}';   -- version id → why its current copy wasn't brought over
alter table public.design_register enable row level security;
alter table public.design_checks  enable row level security;
drop policy if exists design_register_read on public.design_register;
create policy design_register_read on public.design_register for select to authenticated using (public.is_crm_staff());
drop policy if exists design_checks_read on public.design_checks;
create policy design_checks_read on public.design_checks for select to authenticated using (public.is_crm_staff());
revoke all on public.design_register, public.design_checks from anon;
revoke insert, update, delete on public.design_register, public.design_checks from anon, authenticated;
grant select on public.design_register, public.design_checks to authenticated;
grant all on public.design_register, public.design_checks to service_role;

-- Every hour: check drawings against the portal. Every 15 minutes: settle waiting
-- quotes, applications and drawings with what's already been read.
do $$ begin perform cron.unschedule('design-check-hourly'); exception when others then null; end $$;
select cron.schedule('design-check-hourly', '37 * * * *', $c$
  select net.http_post(url := 'https://tjelbvoeciklpfvapxvn.supabase.co/functions/v1/intake',
    headers := jsonb_build_object('Content-Type','application/json','x-intake-key',(select cron_token from public.intake_settings where id=1)),
    body := '{"action":"drawings","dry_run":false}'::jsonb, timeout_milliseconds := 140000) $c$);
do $$ begin perform cron.unschedule('settle-every-15-min'); exception when others then null; end $$;
select cron.schedule('settle-every-15-min', '8,23,38,53 * * * *', $c$
  select net.http_post(url := 'https://tjelbvoeciklpfvapxvn.supabase.co/functions/v1/intake',
    headers := jsonb_build_object('Content-Type','application/json','x-intake-key',(select cron_token from public.intake_settings where id=1)),
    body := '{"action":"settle","dry_run":false}'::jsonb, timeout_milliseconds := 140000) $c$);
