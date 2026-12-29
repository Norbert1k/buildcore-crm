-- 062 — A client login reaches only what was posted to it. Nothing else in the CRM.
-- Many tables only asked "is this person signed in?", which includes clients.
-- Same method as 060: a wall on top of the existing rules, so nothing changes for
-- staff. To undo: drop the "client wall" policies this file adds.

-- ── 1. Every table the client portal doesn't use: staff only ────────────────
do $$
declare t text;
begin
  for t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'p') and c.relname not in (
      -- what the portal reads (each has its own rule below or in 060)
      'clients','client_users','client_user_project_access','client_invitations','portal_file_views','portal_settings',
      'projects','project_doc_files','project_doc_folders','project_template_folder_visibility',
      'project_photos','project_photo_folder_visibility','programmes','programme_versions')
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "client wall" on public.%I', t);
    -- profiles: called directly, because its own rules look profiles up again and a sub-select there loops
    execute format('create policy "client wall" on public.%I as restrictive for all to anon, authenticated using (%s) with check (%s)', t,
      case t when 'profiles' then 'public.is_crm_staff()' else '(select public.is_crm_staff())' end, case t when 'profiles' then 'public.is_crm_staff()' else '(select public.is_crm_staff())' end);
  end loop;
end $$;

-- ── 2. The tables the portal does use: own rows, and look only ──────────────
create or replace function public.client_ids() returns setof uuid
language sql stable security definer set search_path = public as $$
  select client_id from client_users where user_id = auth.uid() and is_active $$;

-- Folders a client can see: visible all the way up, in a section the portal has
create or replace function public.client_folders() returns setof uuid
language sql stable security definer set search_path = public as $$
  with recursive pj as (select distinct x.id from client_projects() x(id)),
  off as (select v.project_id, v.folder_key, coalesce(v.subfolder_key, '') sub from project_template_folder_visibility v join pj on pj.id = v.project_id where v.client_visible = false),
  tree as (
    select f.id, f.project_id, f.folder_key from project_doc_folders f join pj on pj.id = f.project_id
    where f.client_visible is distinct from false
      and f.parent_key in ('01-project-order','02-payment-application','03-payment-notice','04-variations','05-progress-report','06-project-programme','csa','cff','cff-archive','reports','meetings')
      and not exists (select 1 from off o where o.project_id = f.project_id and (o.sub in (f.folder_key, f.parent_key) or (o.sub = '' and o.folder_key = f.parent_key)))
    union
    select f.id, f.project_id, f.folder_key from project_doc_folders f join tree t on t.project_id = f.project_id and t.folder_key = f.parent_key
    where f.client_visible is distinct from false and not exists (select 1 from off o where o.project_id = f.project_id and o.sub = f.folder_key)
  )
  select id from tree $$;
revoke all on function public.client_ids(), public.client_folders() from public;
-- (signed-out visitors may call them too: they get nothing back, rather than an error)
grant execute on function public.client_ids(), public.client_folders(), public.client_projects(), public.client_docs() to anon, authenticated, service_role;

do $$
declare r record;
begin
  for r in select * from (values
    ('clients',                            'id in (select public.client_ids())'),
    ('client_users',                       'user_id = auth.uid() or lower(email) = lower(auth.jwt() ->> ''email'')'),
    ('client_user_project_access',         'client_user_id in (select u.id from public.client_users u where u.user_id = auth.uid())'),
    ('projects',                           'id in (select public.client_projects())'),
    ('project_doc_folders',                'id in (select public.client_folders())'),
    ('project_template_folder_visibility', 'project_id in (select public.client_projects())'),
    ('project_photo_folder_visibility',    'client_visible and project_id in (select public.client_projects())')
  ) v(tbl, rule) loop
    execute format('drop policy if exists "client wall" on public.%I', r.tbl);
    execute format('drop policy if exists "client wall add" on public.%I', r.tbl);
    execute format('drop policy if exists "client wall change" on public.%I', r.tbl);
    execute format('drop policy if exists "client wall delete" on public.%I', r.tbl);
    execute format('create policy "client wall" on public.%I as restrictive for select to anon, authenticated using ((select public.is_crm_staff()) or (%s))', r.tbl, r.rule);
    execute format('create policy "client wall add" on public.%I as restrictive for insert to anon, authenticated with check ((select public.is_crm_staff()))', r.tbl);
    execute format('create policy "client wall change" on public.%I as restrictive for update to anon, authenticated using ((select public.is_crm_staff()))', r.tbl);
    execute format('create policy "client wall delete" on public.%I as restrictive for delete to anon, authenticated using ((select public.is_crm_staff()))', r.tbl);
  end loop;
end $$;

-- The programme: the current one, and not when it's switched off for the client
drop policy if exists "client wall" on public.programmes;
create policy "client wall" on public.programmes as restrictive for all to anon, authenticated
  using ((select public.is_crm_staff()) or (project_id in (select public.client_projects()) and not exists (
    select 1 from public.project_template_folder_visibility v where v.project_id = programmes.project_id and v.folder_key = '06-project-programme' and coalesce(v.subfolder_key, '') = '' and v.client_visible = false)))
  with check ((select public.is_crm_staff()));
drop policy if exists "client wall" on public.programme_versions;
create policy "client wall" on public.programme_versions as restrictive for all to anon, authenticated
  using ((select public.is_crm_staff()) or exists (select 1 from public.programmes p where p.id = programme_versions.programme_id
    and p.project_id in (select public.client_projects()) and (p.current_version_id is null or p.current_version_id = programme_versions.id)))
  with check ((select public.is_crm_staff()));
drop policy if exists "client wall" on public.project_doc_files;
create policy "client wall" on public.project_doc_files as restrictive for all to anon, authenticated
  using ((select public.is_crm_staff()) or id in (select c.id from public.client_docs() c)) with check ((select public.is_crm_staff()));
drop policy if exists "client wall" on public.project_photos;
create policy "client wall" on public.project_photos as restrictive for all to anon, authenticated
  using ((select public.is_crm_staff()) or (project_id in (select public.client_projects()) and exists (select 1 from public.project_photo_folder_visibility v
    where v.project_id = project_photos.project_id and v.folder_slug = project_photos.folder_slug and v.client_visible))) with check ((select public.is_crm_staff()));

-- A view that ignored the table's own rules
create or replace view public.xero_connections_safe as
  select id, tenant_id, tenant_name, scopes, connected_by, connected_at, last_refresh_at, (last_refresh_error is not null) as has_refresh_error, expires_at, created_at, updated_at
  from public.xero_connections where public.is_crm_staff() or auth.role() = 'service_role';

-- ── 3. Signing up doesn't make anyone staff ─────────────────────────────────
-- It used to create a CRM profile for any new email, with the role the sign-up asked
-- for. Now only an admin adds staff: Settings › Add Team Member writes the profile
-- itself, straight after the account is made.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  return new;
end $$;
create or replace function public.is_crm_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = auth.uid() and role = 'admin') $$;
revoke all on function public.is_crm_admin() from public, anon;
grant execute on function public.is_crm_admin() to authenticated, service_role;
drop policy if exists "Admins can insert profiles" on public.profiles;
create policy "Admins can insert profiles" on public.profiles for insert to authenticated
  with check (public.is_crm_admin());
notify pgrst, 'reload schema';
