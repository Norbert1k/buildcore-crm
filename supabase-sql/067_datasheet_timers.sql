-- 067: timers for the datasheets agent and the Friday O&M draft. The old once-a-day search (4 items) stops.
select cron.unschedule(jobname) from cron.job where jobname in ('datasheets-daily','datasheets-run','datasheet-requests','om-weekly');
create or replace function public.call_agent(p_fn text, p_body jsonb, p_ms int default 150000) returns bigint language sql security definer set search_path = public as $$
  select net.http_post(url := 'https://tjelbvoeciklpfvapxvn.supabase.co/functions/v1/' || p_fn,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-intake-key', (select cron_token from intake_settings where id = 1)), body := p_body, timeout_milliseconds := p_ms) $$;
revoke all on function public.call_agent(text, jsonb, int) from public, anon, authenticated;

-- Jobs finishing within 120 days (or already past their date) whose handover papers changed since the last draft
create or replace function public.om_weekly_drafts() returns int language plpgsql security definer set search_path = public as $$
declare r record; n int := 0;
begin
  for r in select o.project_id, coalesce(o.building, '') building from om_packs o join projects p on p.id = o.project_id
      where p.status = 'active' and p.end_date <= current_date + 120 and coalesce(o.building, '') = ''
        and exists (select 1 from hs_files h where h.project_id = o.project_id and h.ai is not null and coalesce(h.origin, '') <> 'om_builder'
                     and (o.draft_at is null or greatest(h.created_at, h.updated_at) > o.draft_at)) loop
    perform call_agent('handover-ai', jsonb_build_object('action', 'weekly', 'project_id', r.project_id, 'building', r.building), 300000); n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.om_weekly_drafts() from public, anon, authenticated;

select cron.schedule('datasheets-run', '3-59/5 * * * *', $$select public.call_agent('datasheets', '{"action":"run"}')$$);
select cron.schedule('datasheet-requests', '20 9 * * 1-5', $$select public.call_agent('datasheets', '{"action":"requests"}')$$);
select cron.schedule('om-weekly', '40 5 * * 5', $$select public.om_weekly_drafts()$$);
