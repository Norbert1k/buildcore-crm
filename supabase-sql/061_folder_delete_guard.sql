-- 061 — A folder can only be deleted when it's empty
-- The screen already stops this (28 Dec 2026), but a tab opened before that could
-- still delete a folder with sub-folders, leaving their files stored where nobody can
-- open them. Now the database refuses, whichever screen or script asks.
create or replace function public.doc_folder_must_be_empty() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- Deleting a whole project still works (the project row has gone by then)
  if not exists (select 1 from projects where id = old.project_id) then return old; end if;
  if exists (select 1 from project_doc_folders where project_id = old.project_id and parent_key = old.folder_key) then
    raise exception 'The folder "%" still has sub-folders. Delete or move those first.', old.label;
  end if;
  if exists (select 1 from project_doc_files where project_id = old.project_id and old.folder_key in (subfolder_key, folder_key)) then
    raise exception 'The folder "%" still has files in it. Delete or move those first.', old.label;
  end if;
  return old;
end $$;
revoke all on function public.doc_folder_must_be_empty() from public, anon, authenticated;
drop trigger if exists must_be_empty on public.project_doc_folders;
create trigger must_be_empty before delete on public.project_doc_folders for each row execute function public.doc_folder_must_be_empty();
