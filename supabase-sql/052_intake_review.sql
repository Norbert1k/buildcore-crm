-- Inbox second look: every 10 minutes, files the first read left in To check
-- ("Not sure what this is", "Couldn't tell which job", sub-folder / building unsure…)
-- are read again by a stronger model with the email they came with. Capped per day
-- (REVIEW_DAILY_CAP secret, default 120).
select cron.unschedule('intake-review-10-min')
where exists (select 1 from cron.job where jobname = 'intake-review-10-min');

select cron.schedule(
  'intake-review-10-min',
  '2-59/10 * * * *',
  $$
  select net.http_post(
    url     := 'https://tjelbvoeciklpfvapxvn.supabase.co/functions/v1/intake',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-intake-key', (select cron_token from public.intake_settings where id = 1)
    ),
    body    := '{"action":"review"}'::jsonb,
    timeout_milliseconds := 150000
  );
  $$
);

-- Files that failed only because the Anthropic credit ran out (16 Dec 05:05–10:50) go back in the queue
update public.intake_items
   set status = 'pending', attempts = 0, reason = null, last_error = null, updated_at = now()
 where status in ('to_check', 'error') and last_error ilike '%credit balance%';
