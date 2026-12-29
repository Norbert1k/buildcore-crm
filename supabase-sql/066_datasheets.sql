-- 066: datasheets for every confirmed material, shared between jobs, and the emails that ask for
-- what can't be found (plan agreed with Norbert, 29 Dec 2026). Adds only; nothing is removed.

-- One master copy of each datasheet
create table if not exists public.product_sheets (
  id uuid primary key default gen_random_uuid(),
  maker text, title text, kind text, file_name text not null, file_size bigint,
  bucket text not null default 'hs-handover', storage_path text not null, etag text,
  source text not null check (source in ('handover','inbox','web','upload')), source_url text, source_ref uuid unique,
  reading jsonb, folder_key text, search text,
  safety boolean not null default false,
  status text not null default 'unread' check (status in ('unread','to_check','approved','rejected','not_a_sheet','duplicate')),
  duplicate_of uuid references public.product_sheets(id) on delete set null,
  why text, checked_by uuid references public.profiles(id) on delete set null, checked_at timestamptz,
  attempts int not null default 0, created_at timestamptz not null default now()
);
create index if not exists product_sheets_status on public.product_sheets(status);
create index if not exists product_sheets_etag on public.product_sheets(etag);

-- Which jobs use it, and the copy in that job's Handover
create table if not exists public.job_sheets (
  project_id uuid not null references public.projects(id) on delete cascade,
  sheet_id uuid not null references public.product_sheets(id) on delete cascade,
  hs_file_id uuid references public.hs_files(id) on delete set null,
  created_at timestamptz not null default now(), primary key (project_id, sheet_id)
);

alter table public.job_materials
  add column if not exists maker text,              -- as the sorter reads it ("Geberit")
  add column if not exists family text,             -- the product range ("Mapress Copper")
  add column if not exists need text check (need in ('sheet','ask','none')),   -- find one / maker unknown, ask the supplier / no sheet needed
  add column if not exists safety boolean not null default false,
  add column if not exists sorted_at timestamptz,
  add column if not exists sheet_id uuid references public.product_sheets(id) on delete set null,
  add column if not exists cover_why text,
  add column if not exists matched_at timestamptz;  -- last compared with what's on file
create index if not exists job_materials_todo on public.job_materials(datasheet_status, need, family);

-- Fire, structural, gas and life-safety sheets wait for one of these people
create table if not exists public.sheet_checkers (user_id uuid primary key references public.profiles(id) on delete cascade, added_at timestamptz not null default now());
insert into public.sheet_checkers(user_id) select id from public.profiles where lower(email) in ('billy@cltd.co.uk','azim@cltd.co.uk','chris@cltd.co.uk','jim@cltd.co.uk') on conflict do nothing;
create or replace function public.can_check_sheets() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from sheet_checkers where user_id = auth.uid()) or exists (select 1 from profiles where id = auth.uid() and role = 'admin') $$;

-- Emails asking a supplier or subcontractor for documents
create table if not exists public.doc_requests (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  kind text not null check (kind in ('supplier','subcontractor')),
  company text not null, company_key text not null, subcontractor_id uuid references public.subcontractors(id) on delete set null, supplier_id uuid references public.suppliers(id) on delete set null,
  to_name text, to_email text, cc text[] not null default '{}', reply_to text[] not null default '{}',
  items jsonb not null default '[]', asked jsonb not null default '[]', subject text, body text,
  status text not null default 'queued' check (status in ('queued','held','sent','received','stopped','failed')),
  send_on date, sent_at timestamptz, times int not null default 0, note text,
  changed_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (project_id, kind, company_key)
);

-- What each agent did and cost
create table if not exists public.agent_costs (
  id bigint generated always as identity primary key, at timestamptz not null default now(),
  agent text not null, step text, model text, tokens_in int not null default 0, tokens_out int not null default 0, searches int not null default 0, usd numeric not null default 0
);
create index if not exists agent_costs_at on public.agent_costs(at);

create table if not exists public.datasheet_settings (
  id int primary key default 1 check (id = 1),
  paused boolean not null default false, daily_usd numeric not null default 15,
  emails_on boolean not null default true, emails_from date not null default '2027-01-04',
  always_cc text[] not null default '{billy@cltd.co.uk,azim@cltd.co.uk}',
  from_email text not null default 'City Construction <noreply@cltd.co.uk>', reply_mailbox text,      -- the shared mailbox, once it exists
  last_run timestamptz, last_note text
);
insert into public.datasheet_settings(id) values (1) on conflict do nothing;

-- Staff only (clients never), read for staff; changes go through the agent, except the few below
do $$ declare t text; begin
  foreach t in array array['product_sheets','job_sheets','sheet_checkers','doc_requests','agent_costs','datasheet_settings'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "client wall" on public.%I', t);
    execute format('create policy "client wall" on public.%I as restrictive for all to anon, authenticated using ((select public.is_crm_staff())) with check ((select public.is_crm_staff()))', t);
    execute format('drop policy if exists "Staff read" on public.%I', t);
    execute format('create policy "Staff read" on public.%I for select to authenticated using (true)', t);
  end loop;
end $$;

-- A checker (or Norbert) approves or turns down a sheet
create or replace function public.check_sheet(p_id uuid, p_ok boolean) returns void language plpgsql security definer set search_path = public as $$
begin
  if not can_check_sheets() then raise exception 'Only Billy, Azim, Chris, Jim or an admin can check datasheets'; end if;
  update product_sheets set status = case when p_ok then 'approved' else 'rejected' end, checked_by = auth.uid(), checked_at = now() where id = p_id and status in ('to_check','approved','rejected');
  if not found then raise exception 'That datasheet isn''t waiting for a check'; end if;
  if not p_ok then      -- the materials it was meant for go back to being looked for
    update job_materials set sheet_id = null, cover_why = null, matched_at = null, datasheet_status = 'needed', updated_at = now() where sheet_id = p_id and datasheet_status <> 'filed';
  end if;
end $$;

-- A lead stops, holds, releases or corrects a request before it goes
create or replace function public.change_request(p_id uuid, p_status text default null, p_email text default null, p_body text default null) returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from profiles where id = auth.uid() and role in ('admin','project_manager','operations_manager','project_director')) then raise exception 'Only project leads can change requests'; end if;
  if p_status is not null and p_status not in ('queued','held','stopped','received') then raise exception 'Not a valid step'; end if;
  if p_email is not null and p_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then raise exception 'That email address doesn''t look right'; end if;
  update doc_requests set status = coalesce(p_status, status), to_email = coalesce(p_email, to_email), body = coalesce(p_body, body), changed_by = auth.uid(), updated_at = now() where id = p_id;
end $$;

-- For the agent only: handover files that are product literature and aren't in the library yet; a file's fingerprint
create or replace function public.library_candidates(p_limit int) returns table (id uuid, project_id uuid, file_name text, file_size bigint, storage_path text, folder_key text, ai jsonb, etag text)
language sql stable security definer set search_path = public as $$
  select h.id, h.project_id, h.file_name, h.file_size, h.storage_path, h.folder_key, h.ai, o.metadata->>'eTag'
    from hs_files h join storage.objects o on o.bucket_id = 'hs-handover' and o.name = h.storage_path
   where h.ai is not null and coalesce(h.origin, '') not in ('om_builder','library') and h.ai->>'error' is null
     and (h.ai->>'doc_type' = 'product_data' or (h.ai->>'doc_type' = 'manual' and jsonb_array_length(coalesce(h.ai->'products', '[]')) > 0)
       or (h.ai->>'doc_type' = 'certificate' and h.ai->>'title' ~* 'agr.ment|\mBBA\M|declaration of (performance|conformity)|\mETA\M' and jsonb_array_length(coalesce(h.ai->'products', '[]')) > 0))
     and not exists (select 1 from product_sheets s where s.source_ref = h.id)
     and not exists (select 1 from job_sheets j where j.hs_file_id = h.id)
   order by h.created_at limit p_limit $$;
create or replace function public.file_etag(p_bucket text, p_path text) returns text language sql stable security definer set search_path = public as $$
  select metadata->>'eTag' from storage.objects where bucket_id = p_bucket and name = p_path $$;
create or replace function public.spent_today() returns numeric language sql stable security definer set search_path = public as $$
  select coalesce(sum(usd), 0) from agent_costs where agent = 'datasheets' and at >= date_trunc('day', now()) $$;

revoke all on function public.library_candidates(int), public.file_etag(text, text), public.spent_today(), public.check_sheet(uuid, boolean), public.change_request(uuid, text, text, text), public.can_check_sheets() from public, anon;
grant execute on function public.check_sheet(uuid, boolean), public.change_request(uuid, text, text, text), public.can_check_sheets() to authenticated, service_role;
revoke execute on function public.library_candidates(int), public.file_etag(text, text), public.spent_today() from authenticated;
grant execute on function public.library_candidates(int), public.file_etag(text, text), public.spent_today() to service_role;
notify pgrst, 'reload schema';
