-- Filing record: every file or folder added, moved, renamed or deleted in a job's
-- Documents or Handover is written down by the database itself — whoever or
-- whatever did it (a person, the filing agent, a script). Nobody can edit or
-- delete an entry. Shown in the CRM on Project › Documents / Handover ("Filing record").
-- Nothing here changes a file: if the record can't be written, the filing still goes through.

create table if not exists public.file_history (
  id          bigserial primary key,
  at          timestamptz not null default now(),
  project_id  uuid,
  area        text not null check (area in ('documents', 'handover')),
  item        text not null check (item in ('file', 'folder')),
  item_id     uuid,
  event       text not null check (event in ('on file', 'added', 'moved', 'renamed', 'moved and renamed', 'new version', 'deleted')),
  name        text not null,
  old_name    text,
  from_path   text,
  to_path     text,
  actor       uuid,
  actor_name  text not null,
  by_agent    boolean not null default false
);
create index if not exists file_history_project_idx on public.file_history (project_id, id desc);
create index if not exists file_history_item_idx on public.file_history (item_id);

-- The fixed folders, as people see them
create or replace function public.doc_folder_name(k text) returns text language sql immutable as $$
  select case k
    when '00-project-information' then '00. Project Information' when '01-project-order' then '01. Project Order'
    when '02-payment-application' then '02. Payment Application' when '03-payment-notice' then '03. Payment Notice (Client)'
    when '04-variations' then '04. Variations' when '05-progress-report' then '05. Project Progress Report'
    when '06-project-programme' then '06. Project Programme'
    when 'drawings' then '01. Drawings' when 'reports' then '02. Surveys & Reports' when 'csa' then '03. CSA'
    when 'cff' then '04. CFF - Cashflow Forecast' when 'f10' then '05. F10' when 'hs' then '06. Health & Safety'
    when 'pci' then '07. PCI — Pre-Construction Information' when 'cpp' then '08. CPP — Construction Phase Plan'
    when 'planning' then '09. Planning' when 'utilities' then '10. Utilities' when 'meetings' then '11. Meetings'
    when 'photos' then '12. Project Photos' end
$$;

-- "00. Project Information › 01. Drawings › 03. KSA – Structural"
create or replace function public.doc_path(p uuid, top text, sub text) returns text
language plpgsql stable security definer set search_path = public as $$
declare k text := sub; parts text[] := '{}'; lbl text; par text; n int := 0;
begin
  while k is not null and k <> '' and k is distinct from top and n < 20 loop
    n := n + 1; lbl := null; par := null;
    select f.label, f.parent_key into lbl, par from project_doc_folders f where f.project_id = p and f.folder_key = k limit 1;
    parts := coalesce(lbl, doc_folder_name(k), k) || parts;
    k := par;
  end loop;
  if top is not null then
    lbl := null;
    select f.label into lbl from project_doc_folders f where f.project_id = p and f.folder_key = top limit 1;
    parts := coalesce(doc_folder_name(top), lbl, top) || parts;
  end if;
  return array_to_string(parts, ' › ');
end $$;

create or replace function public.hs_path(p uuid, k0 text) returns text
language plpgsql stable security definer set search_path = public as $$
declare k text := k0; parts text[] := '{}'; lbl text; par text; n int := 0;
begin
  if k0 = '_inbox' then return 'Kept out of the handover'; end if;
  while k is not null and k <> '' and n < 20 loop
    n := n + 1; lbl := null; par := null;
    select f.label, f.parent_key into lbl, par from hs_folders f where f.project_id = p and f.folder_key = k limit 1;
    if lbl is null then
      select replace(h.full_path, '/', ' › ') into lbl from hs_folder_paths h where h.folder_key = k limit 1;
      parts := coalesce(lbl, k) || parts; exit;
    end if;
    parts := lbl || parts; k := par;
  end loop;
  return array_to_string(parts, ' › ');
end $$;

create or replace function public.log_filing() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  o jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  n jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  r jsonb := coalesce(n, o);
  hand boolean := tg_table_name like 'hs_%';
  fold boolean := tg_table_name like '%folders';
  p uuid := (r->>'project_id')::uuid;
  nm text; onm text; fp text; tp text; ev text; who uuid := auth.uid(); wname text;
begin
  nm := coalesce(r->>case when fold then 'label' else 'file_name' end, '(no name)');
  if o is not null then
    onm := o->>case when fold then 'label' else 'file_name' end;
    fp := case when hand then hs_path(p, o->>case when fold then 'parent_key' else 'folder_key' end)
               when fold then doc_path(p, null, o->>'parent_key')
               else doc_path(p, o->>'folder_key', o->>'subfolder_key') end;
  end if;
  if n is not null then
    tp := case when hand then hs_path(p, n->>case when fold then 'parent_key' else 'folder_key' end)
               when fold then doc_path(p, null, n->>'parent_key')
               else doc_path(p, n->>'folder_key', n->>'subfolder_key') end;
  end if;
  if tg_op = 'INSERT' then ev := 'added';
  elsif tg_op = 'DELETE' then ev := 'deleted';
  else
    ev := case
      when fp is distinct from tp and onm is distinct from nm then 'moved and renamed'
      when fp is distinct from tp then 'moved'
      when onm is distinct from nm then 'renamed'
      when not fold and (o->>'storage_path') is distinct from (n->>'storage_path') then 'new version' end;
    if ev is null then return null; end if;      -- nothing about its place or name changed
  end if;
  select coalesce(nullif(full_name, ''), email) into wname from profiles where id = who;
  insert into file_history (project_id, area, item, item_id, event, name, old_name, from_path, to_path, actor, actor_name, by_agent)
  values (p, case when hand then 'handover' else 'documents' end, case when fold then 'folder' else 'file' end, (r->>'id')::uuid, ev, nm,
          case when onm is distinct from nm then onm end, fp, tp, who, coalesce(wname, case when who is null then 'Filing agent' else 'Unknown user' end), who is null);
  return null;
exception when others then
  raise warning 'filing record not written: %', sqlerrm;   -- never stop the filing itself
  return null;
end $$;

drop trigger if exists filing_record on public.project_doc_files;
create trigger filing_record after insert or delete or update of file_name, folder_key, subfolder_key, storage_path, project_id on public.project_doc_files for each row execute function public.log_filing();
drop trigger if exists filing_record on public.project_doc_folders;
create trigger filing_record after insert or delete or update of label, parent_key, project_id on public.project_doc_folders for each row execute function public.log_filing();
drop trigger if exists filing_record on public.hs_files;
create trigger filing_record after insert or delete or update of file_name, folder_key, storage_path, project_id on public.hs_files for each row execute function public.log_filing();
drop trigger if exists filing_record on public.hs_folders;
create trigger filing_record after insert or delete or update of label, parent_key, project_id on public.hs_folders for each row execute function public.log_filing();

-- Read-only for staff; no one (not even the agents) can change or remove an entry
alter table public.file_history enable row level security;
drop policy if exists "Staff read the filing record" on public.file_history;
create policy "Staff read the filing record" on public.file_history for select to authenticated using (public.is_crm_staff());
revoke all on public.file_history from anon, authenticated, service_role;
grant select on public.file_history to authenticated, service_role;
create or replace function public.file_history_locked() returns trigger language plpgsql as $$
begin raise exception 'The filing record can''t be changed'; end $$;
drop trigger if exists locked on public.file_history;
create trigger locked before update or delete on public.file_history for each row execute function public.file_history_locked();
revoke execute on function public.doc_path(uuid, text, text), public.hs_path(uuid, text), public.log_filing() from public, anon, authenticated;

-- Starting point: where everything stands today (once)
insert into public.file_history (at, project_id, area, item, item_id, event, name, to_path, actor_name, by_agent)
select f.created_at, f.project_id, 'documents', 'file', f.id, 'on file', f.file_name, doc_path(f.project_id, f.folder_key, f.subfolder_key), 'Before the record began', false
  from public.project_doc_files f where not exists (select 1 from public.file_history where event = 'on file' and area = 'documents')
 order by f.created_at;
insert into public.file_history (at, project_id, area, item, item_id, event, name, to_path, actor_name, by_agent)
select f.created_at, f.project_id, 'handover', 'file', f.id, 'on file', f.file_name, hs_path(f.project_id, f.folder_key), 'Before the record began', false
  from public.hs_files f where not exists (select 1 from public.file_history where event = 'on file' and area = 'handover')
 order by f.created_at;

notify pgrst, 'reload schema';
select area, event, count(*) from public.file_history group by 1, 2;
