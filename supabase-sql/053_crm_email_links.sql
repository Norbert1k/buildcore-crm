-- CRM sign-in / password-reset emails (edge function crm-email-link): a log used
-- for the per-address and overall limits. No policies → only the function
-- (service role) can read or write it.
create table if not exists public.crm_email_links (
  id          bigserial primary key,
  email       text not null,
  kind        text not null check (kind in ('signin', 'reset')),
  sent        boolean not null default false,
  created_at  timestamptz not null default now()
);
create index if not exists crm_email_links_email_idx on public.crm_email_links (email, created_at desc);
create index if not exists crm_email_links_created_idx on public.crm_email_links (created_at desc);
alter table public.crm_email_links enable row level security;
notify pgrst, 'reload schema';
