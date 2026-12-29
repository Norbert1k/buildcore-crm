-- 063: new files stay hidden from clients until someone presses "Show to client" (Norbert, 29 Dec 2026)
-- Nothing already on file changes: only the default for NEW files, plus two guards.
-- Undo: alter table project_doc_files alter column client_visible set default true;
--       drop trigger moved_in_hidden on project_doc_files; drop trigger moved_in_hidden on project_doc_folders;

alter table public.project_doc_files alter column client_visible set default false;

-- Is this place one the client portal can show? (same list as client_docs())
create or replace function public.is_client_section(p_project uuid, p_folder text, p_sub text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare k text := p_sub; up text; i int := 0;
begin
  if p_folder in ('01-project-order','02-payment-application','03-payment-notice','04-variations','05-progress-report','06-project-programme') then return true; end if;
  if p_folder is distinct from '00-project-information' then return false; end if;
  while k is not null and i < 30 loop
    if k in ('csa','cff','cff-archive','reports','meetings') then return true; end if;
    if k in ('01-project-order','02-payment-application','03-payment-notice','04-variations','05-progress-report','06-project-programme') then return true; end if;
    up := null;
    select parent_key into up from project_doc_folders where project_id = p_project and folder_key = k limit 1;
    k := up; i := i + 1;
  end loop;
  return false;
end $$;

-- A file moved into a client section from somewhere clients never see arrives hidden
create or replace function public.file_moved_in_hidden() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.client_visible and old.client_visible
     and (new.folder_key, coalesce(new.subfolder_key,'')) is distinct from (old.folder_key, coalesce(old.subfolder_key,''))
     and is_client_section(new.project_id, new.folder_key, new.subfolder_key)
     and not is_client_section(old.project_id, old.folder_key, old.subfolder_key) then
    new.client_visible := false;
  end if;
  return new;
end $$;
drop trigger if exists moved_in_hidden on public.project_doc_files;
create trigger moved_in_hidden before update of folder_key, subfolder_key on public.project_doc_files
  for each row execute function public.file_moved_in_hidden();

-- The same for a whole folder moved in: its files arrive hidden
create or replace function public.folder_moved_in_hidden() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.parent_key is distinct from old.parent_key
     and is_client_section(new.project_id, '00-project-information', new.parent_key)
     and not is_client_section(old.project_id, '00-project-information', old.parent_key) then
    with recursive t as (
      select new.folder_key k
      union select f.folder_key from project_doc_folders f join t on f.parent_key = t.k where f.project_id = new.project_id)
    update project_doc_files d set client_visible = false
      where d.project_id = new.project_id and d.client_visible and d.subfolder_key in (select k from t);
  end if;
  return null;
end $$;
drop trigger if exists moved_in_hidden on public.project_doc_folders;
create trigger moved_in_hidden after update of parent_key on public.project_doc_folders
  for each row execute function public.folder_moved_in_hidden();

-- "Show to client" / "Hide". Runs with the caller's own rights.
-- If a file sits in a folder hidden from the client, the folder is opened for that file only:
-- everything else in it is marked hidden first, so nothing else appears.
-- Returns { changed, section_off }: section_off = files in a section switched off for the client.
create or replace function public.show_to_client(p_ids uuid[], p_show boolean default true) returns jsonb
language plpgsql security invoker set search_path = public as $$
declare f record; chain text[]; h text; n int := 0; off int := 0; c int;
begin
  if not p_show then
    update project_doc_files set client_visible = false where id = any(p_ids);
    get diagnostics n = row_count;
    return jsonb_build_object('changed', n, 'section_off', 0);
  end if;
  for f in select id, project_id, folder_key, subfolder_key from project_doc_files where id = any(p_ids) loop
    with recursive up as (
      select f.subfolder_key k, 1 i where f.subfolder_key is not null
      union all select d.parent_key, up.i + 1 from up join project_doc_folders d on d.project_id = f.project_id and d.folder_key = up.k where up.i < 30 and d.parent_key is not null)
    select coalesce(array_agg(k order by i desc), '{}') into chain from up;
    foreach h in array chain loop
      if exists (select 1 from project_doc_folders d where d.project_id = f.project_id and d.folder_key = h and d.client_visible is false) then
        with recursive t as (
          select h k union select d.folder_key from project_doc_folders d join t on d.parent_key = t.k where d.project_id = f.project_id)
        update project_doc_files d set client_visible = false
          where d.project_id = f.project_id and d.client_visible and d.id <> all(p_ids) and d.subfolder_key in (select k from t);
        update project_doc_folders set client_visible = true where project_id = f.project_id and folder_key = h;
      end if;
    end loop;
    update project_doc_files set client_visible = true where id = f.id;
    get diagnostics c = row_count; n := n + c;
    if exists (select 1 from project_template_folder_visibility v where v.project_id = f.project_id and v.client_visible = false
        and ((coalesce(v.subfolder_key,'') <> '' and v.subfolder_key = any(chain))
          or (coalesce(v.subfolder_key,'') = '' and v.folder_key = f.folder_key and f.folder_key in ('01-project-order','02-payment-application','04-variations','05-progress-report','06-project-programme')))) then
      off := off + 1;
    end if;
  end loop;
  return jsonb_build_object('changed', n, 'section_off', off);
end $$;

revoke all on function public.show_to_client(uuid[], boolean), public.is_client_section(uuid, text, text) from public, anon;
grant execute on function public.show_to_client(uuid[], boolean), public.is_client_section(uuid, text, text) to authenticated, service_role;
