-- Inbox: exact copies (same file contents) waiting in To check move to Duplicates.
-- The best copy for each job stays: already looked at twice, then the surest reading, then the newest.
-- Copies the readings put on different jobs are left alone. Nothing is deleted.
begin;
with filed as (
  select i.id, (select f.filed_to from public.intake_items f where f.md5 = i.md5 and f.status = 'filed'
                  and (i.guess->>'project_id' is null or f.filed_to->>'project_id' = i.guess->>'project_id') order by f.filed_at desc nulls last limit 1) as ft
    from public.intake_items i where i.status = 'to_check' and i.md5 is not null)
update public.intake_items i set status = 'duplicate', reason = 'Same file already filed', filed_to = filed.ft, updated_at = now()
  from filed where filed.id = i.id and filed.ft is not null;

with w as (
  select id, md5, file_name, guess->>'project_id' as pid,
         row_number() over (partition by md5, coalesce(guess->>'project_id', '') order by (guess->>'_reviewed_at' is not null) desc, confidence desc nulls last, created_at desc, id) as rn
    from public.intake_items where status = 'to_check' and md5 is not null)
update public.intake_items i
   set status = 'duplicate', reason = 'Exact copy of a file already waiting in To check', updated_at = now(),
       filed_to = jsonb_build_object('label', 'Waiting in To check as ' || k.file_name, 'project_id', k.pid)
  from w join w k on k.md5 = w.md5 and coalesce(k.pid, '') = coalesce(w.pid, '') and k.rn = 1
 where i.id = w.id and w.rn > 1;
commit;
select status, count(*) from public.intake_items group by 1 order by 2 desc;
