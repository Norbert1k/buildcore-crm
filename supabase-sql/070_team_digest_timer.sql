-- 070 — the short morning email to our own team (approved by Norbert, 30 Dec 2026).
-- Working days only, from datasheet_settings.emails_from; the function itself checks both.
-- Runs after watchdog-daily (06:40), so it works from the day's list.
-- Undo: select cron.unschedule('team-digest');
select cron.schedule('team-digest', '35 7 * * 1-5', $$select public.call_agent('datasheets', '{"action":"digest","dry":false}'::jsonb)$$);
