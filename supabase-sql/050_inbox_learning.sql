-- ─────────────────────────────────────────────────────────────────────────────
-- 050 — The Inbox's learned rules
--
-- Every 15 new corrections (or daily when there are any), Claude turns ALL the
-- team's corrections into a short rule list (sender → job, kind of file →
-- folder, what to ignore) that goes into every reading. Stored here.
-- Nothing existing is changed. Safe to run more than once.
-- ─────────────────────────────────────────────────────────────────────────────
alter table public.intake_settings add column if not exists learned_rules text;
alter table public.intake_settings add column if not exists learned_at timestamptz;
alter table public.intake_settings add column if not exists learned_from integer;
notify pgrst, 'reload schema';
select (select count(*) from public.intake_lessons) as corrections_so_far;
