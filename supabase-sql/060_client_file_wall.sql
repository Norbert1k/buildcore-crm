-- 060 — Clients can open what the client portal shows them, and nothing else
-- The portal hid files on screen, but the database rules behind it were looser: a
-- client's login could reach hidden documents, and files from other parts of the CRM.
-- This puts the portal's own rule into the database, as a wall on top of the existing
-- rules (RESTRICTIVE = must also pass). CRM staff aren't affected. To undo: drop the
-- "client wall" policies.
--
-- A document is shown when: the job is the client's and live · the file, its folder and
-- every folder above it are visible · its section isn't switched off · and it sits in a
-- section the portal has (01–06, CSA, cashflow, surveys & reports, meetings).

-- The jobs a client login may open. Someone can belong to two clients: each
-- membership has its own list (no list = all of that client's jobs).
create or replace function public.client_projects() returns setof uuid
language sql stable security definer set search_path = public as $$
  select p.id from client_users m join projects p on p.client_id = m.client_id
  where m.user_id = auth.uid() and m.is_active and coalesce(p.status, '') not in ('tender', 'cancelled')
    and (not exists (select 1 from client_user_project_access a where a.client_user_id = m.id)
      or exists (select 1 from client_user_project_access a where a.client_user_id = m.id and a.project_id = p.id))
$$;

create or replace function public.client_docs() returns table (id uuid, path text)
language sql stable security definer set search_path = public as $$
  with recursive pj as (
    select distinct x.id from client_projects() x(id)
  ), off as (
    select v.project_id, v.folder_key, coalesce(v.subfolder_key, '') sub from project_template_folder_visibility v join pj on pj.id = v.project_id where v.client_visible = false
  ), tree as (
    select f.project_id, f.folder_key, coalesce(f.parent_key, f.folder_key) root,
      f.client_visible is false or exists (select 1 from off o where o.project_id = f.project_id and o.sub <> '' and o.sub in (f.folder_key, f.parent_key)) hidden
    from project_doc_folders f join pj on pj.id = f.project_id
    where not exists (select 1 from project_doc_folders u where u.project_id = f.project_id and u.folder_key = f.parent_key)
    union
    select f.project_id, f.folder_key, t.root,
      t.hidden or f.client_visible is false or exists (select 1 from off o where o.project_id = f.project_id and o.sub = f.folder_key)
    from project_doc_folders f join tree t on t.project_id = f.project_id and t.folder_key = f.parent_key
  )
  select d.id, d.storage_path from project_doc_files d join pj on pj.id = d.project_id
    left join tree t on t.project_id = d.project_id and t.folder_key = d.subfolder_key
  where d.client_visible is distinct from false and not coalesce(t.hidden, false)
    and not exists (select 1 from off o where o.project_id = d.project_id and (
      (o.sub <> '' and o.sub = d.subfolder_key)
      or (o.sub = '' and o.folder_key = d.folder_key and d.folder_key in ('01-project-order','02-payment-application','04-variations','05-progress-report','06-project-programme'))))
    and (d.folder_key in ('01-project-order','02-payment-application','03-payment-notice','04-variations','05-progress-report','06-project-programme')
      or (d.folder_key = '00-project-information' and coalesce(t.root, d.subfolder_key) in ('csa','cff','cff-archive','reports','meetings')))
$$;

-- Every stored file a client may open: "bucket/path"
create or replace function public.client_files() returns setof text
language sql stable security definer set search_path = public as $$
  select 'project-docs/' || path from client_docs() where path is not null
  union all
  select 'company-docs/' || ph.storage_path from project_photos ph
    join project_photo_folder_visibility v on v.project_id = ph.project_id and v.folder_slug = ph.folder_slug and v.client_visible
    where ph.storage_path is not null and ph.project_id in (select client_projects())
$$;
revoke all on function public.client_projects(), public.client_docs(), public.client_files() from public, anon;
grant execute on function public.client_projects(), public.client_docs(), public.client_files() to authenticated, service_role;

drop policy if exists "client wall" on public.project_doc_files;
create policy "client wall" on public.project_doc_files as restrictive for all to authenticated
  using ((select public.is_crm_staff()) or id in (select c.id from public.client_docs() c));

drop policy if exists "client wall" on public.project_photos;
create policy "client wall" on public.project_photos as restrictive for all to authenticated
  using ((select public.is_crm_staff()) or (project_id in (select public.client_projects()) and exists (select 1 from public.project_photo_folder_visibility v
    where v.project_id = project_photos.project_id and v.folder_slug = project_photos.folder_slug and v.client_visible)));

drop policy if exists "client wall" on public.progress_reports;
create policy "client wall" on public.progress_reports as restrictive for all to authenticated
  using ((select public.is_crm_staff()));      -- the working drafts; clients get the filed PDF in 05

drop policy if exists "client wall" on public.progress_report_photos;
create policy "client wall" on public.progress_report_photos as restrictive for all to authenticated
  using ((select public.is_crm_staff()));

drop policy if exists "client wall" on public.programmes;
create policy "client wall" on public.programmes as restrictive for all to authenticated
  using ((select public.is_crm_staff()) or project_id in (select public.client_projects()));

drop policy if exists "client wall" on public.programme_versions;
create policy "client wall" on public.programme_versions as restrictive for all to authenticated
  using ((select public.is_crm_staff()) or exists (select 1 from public.programmes p where p.id = programme_versions.programme_id and p.project_id in (select public.client_projects())));

-- Stored files, every bucket; clients never upload, change or delete
drop policy if exists "client wall" on storage.objects;
create policy "client wall" on storage.objects as restrictive for all to authenticated
  using ((select public.is_crm_staff()) or (bucket_id || '/' || name) in (select public.client_files()))
  with check ((select public.is_crm_staff()));
