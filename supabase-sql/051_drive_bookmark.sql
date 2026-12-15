-- ─────────────────────────────────────────────────────────────────────────────
-- 051 — The Inbox's bookmark in Google Drive
--
-- The Inbox reads Drive in order of when files were added. It used to restart
-- each run from "newest Inbox file minus 2 hours", so when more than ~1,000
-- other files (photos, Quant's data) were added to Drive it re-checked the same
-- ones every run and never got further — runs timed out and nothing new came
-- in. Now it keeps a bookmark that moves past every file it has looked at.
-- Starts where the old rule started. Nothing else changes. Safe to re-run.
-- ─────────────────────────────────────────────────────────────────────────────
alter table public.intake_settings add column if not exists drive_cursor timestamptz;
update public.intake_settings s
set drive_cursor = (select max(source_created_at) - interval '2 hours' from public.intake_items where source = 'gdrive')
where id = 1 and drive_cursor is null;
notify pgrst, 'reload schema';
select drive_cursor from public.intake_settings where id = 1;
