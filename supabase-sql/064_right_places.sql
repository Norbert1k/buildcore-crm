-- 064: orders and RFIs live in 00. Project Information; what a subcontractor sends lives with that
-- subcontractor on the job (Norbert, 29 Dec 2026). Nothing is deleted: files move, and every move is recorded.

-- ── 1. A payment can point at a file in the subcontractor's own folder ───────
alter table public.payments add column if not exists sub_file_id uuid references public.project_sub_files(id) on delete set null;

create or replace function public.payment_from_intake(i public.intake_items, p_quiet boolean default false) returns void
language plpgsql security definer set search_path = public as $$
declare g jsonb := i.guess; v_kind text; v_project uuid; v_company text; v_no text; v_claimed numeric; v_gross numeric; v_period date; v_got date; v_notice date; v_final date; v_basis text; v_days int; v_id uuid; v_job text; v_who uuid; v_sub uuid;
begin
  if i.status not in ('filed','to_check') or g is null then return; end if;
  v_kind := case i.doc_type when 'subcontractor_application' then 'pay' when 'client_payment_notice' then 'invoice' end;
  if v_kind is null then return; end if;
  begin v_project := nullif(g->>'project_id', '')::uuid; exception when others then v_project := null; end;
  if v_project is null then return; end if;
  select project_name into v_job from projects where id = v_project;
  if v_job is null then return; end if;
  -- A valuation recommendation or an adjusted copy of our own PA isn't the notice itself.
  -- ("DRAFT" in the name doesn't count: Bishops Waltham's agent issues its real notices that way.)
  if v_kind = 'invoice' and i.file_name ~* 'recommendation|adjusted' then return; end if;
  v_no := nullif(trim(g->'application'->>'number'), '');
  v_claimed := safe_num(g->'application'->>'amount_due');
  v_gross := safe_num(g->'application'->>'gross_to_date');
  v_period := safe_date(g->'application'->>'period_to');
  v_got := coalesce(safe_date(substring(i.file_name from '^(\d{4}-\d{2}-\d{2})')), i.source_created_at::date, i.created_at::date);
  if v_kind = 'pay' then
    -- The directory's name when it agrees with the name on the paper (first word), else the paper's
    select id, company_name into v_sub, v_company from subcontractors where id::text = g->'vendor'->>'id'
      and (coalesce(trim(g->'vendor'->>'name'), '') = '' or lower(split_part(trim(company_name), ' ', 1)) = lower(split_part(trim(g->'vendor'->>'name'), ' ', 1)));
    v_company := coalesce(v_company, nullif(trim(g->'vendor'->>'name'), ''), 'Unknown subcontractor');
    -- Filed to a subcontractor whose paper carries another trading name: linked, and shown as on the paper
    if v_sub is null and i.filed_to->>'target' = 'sub_file' then select id into v_sub from subcontractors where id::text = i.filed_to->>'subcontractor_id'; end if;
    -- The Scheme for Construction Contracts, used where a subcontract doesn't say:
    -- due 7 days after the claim, notice within 5 days of that, final date 17 days after due
    v_notice := v_got + 12; v_final := v_got + 24;
    v_basis := 'Standard dates (Scheme for Construction Contracts) — check the subcontract';
  else
    v_company := coalesce((select nullif(trim(x->>'company'), '') from jsonb_array_elements(case jsonb_typeof(g->'parties') when 'array' then g->'parties' else '[]'::jsonb end) x where x->>'role' = 'client' limit 1), (select client_name from projects where id = v_project), 'Client');
    select invoice_days into v_days from project_contract where project_id = v_project;
    v_notice := v_got + coalesce(v_days, 3);
    v_basis := case when v_days is null then 'Invoice within 3 days of the notice — check the contract' else 'From this job''s contract: invoice within ' || v_days || ' days of the notice' end;
  end if;
  -- The same application or notice sent again (another copy, or the cover email) isn't listed twice.
  -- Two files that claim different amounts both stay: a person decides which one stands.
  if exists (select 1 from payments p where p.kind = v_kind and p.project_id = v_project and p.intake_item_id is distinct from i.id
      and (v_kind = 'invoice' or lower(p.company) = lower(v_company))
      and (  (p.claimed is not distinct from v_claimed and p.gross_to_date is not distinct from v_gross and (p.number is not distinct from v_no or p.period_to is not distinct from v_period))
          or (payment_no(p.number) = payment_no(v_no) and abs(p.claimed - v_claimed) <= 1)
          or (payment_no(p.number) = payment_no(v_no) and v_claimed is null and abs(p.received_on - v_got) <= 10 and v_kind = 'pay'))) then return; end if;
  -- …and the figure arriving after its cover email fills that row in
  update payments p set claimed = v_claimed, gross_to_date = v_gross, intake_item_id = i.id, updated_at = now(), file_name = i.file_name
    where p.kind = 'pay' and v_kind = 'pay' and p.project_id = v_project and p.claimed is null and v_claimed is not null and p.status = 'new' and p.intake_item_id is distinct from i.id
      and lower(p.company) = lower(v_company) and payment_no(p.number) = payment_no(v_no) and abs(p.received_on - v_got) <= 10
      and not exists (select 1 from payments q where q.intake_item_id = i.id);
  if found then return; end if;
  insert into payments (kind, project_id, intake_item_id, doc_file_id, sub_file_id, company, subcontractor_id, number, period_to, claimed, gross_to_date, received_on, notice_by, final_date, dates_basis, file_name)
  values (v_kind, v_project, i.id, (case when i.filed_to->>'target' is distinct from 'sub_file' and i.filed_to->>'file_id' ~ '^[0-9a-f-]{36}$' then (i.filed_to->>'file_id')::uuid end),
    (select f.id from project_sub_files f where f.id::text = i.filed_to->>'sub_file_id'), v_company,
    v_sub, v_no, v_period, v_claimed, v_gross, v_got, v_notice, v_final, v_basis,
    regexp_replace(i.file_name, '^\d{4}-\d{2}-\d{2}[_ ]\d{3,4}\s*-\s*\S+@\S+\s*-\s*', ''))
  on conflict (intake_item_id) do update set doc_file_id = coalesce(excluded.doc_file_id, payments.doc_file_id), sub_file_id = coalesce(excluded.sub_file_id, payments.sub_file_id),
      subcontractor_id = coalesce(payments.subcontractor_id, excluded.subcontractor_id), updated_at = now()
    where payments.doc_file_id is distinct from coalesce(excluded.doc_file_id, payments.doc_file_id)
       or payments.sub_file_id is distinct from coalesce(excluded.sub_file_id, payments.sub_file_id)
  returning id into v_id;
  if v_id is null or exists (select 1 from payment_events where payment_id = v_id) then return; end if;
  insert into payment_events (payment_id, actor_name, step, amount, note) values (v_id, 'Payment agent', 'came in', v_claimed, i.file_name);
  if p_quiet then return; end if;
  -- Tell the right people once: accounts for a client's notice, the approvers for an application
  for v_who in select a.user_id from payment_approvers a join profiles pr on pr.id = a.user_id where v_kind = 'pay' or pr.role = 'accountant' loop
    insert into notifications (user_id, title, message, type, link) values (v_who,
      case v_kind when 'invoice' then 'Raise an invoice — ' || v_job else 'Application to check — ' || v_company end,
      case v_kind when 'invoice' then 'Payment notice' || coalesce(' ' || v_no, '') || coalesce(': £' || to_char(v_claimed, 'FM999,999,990.00') || ' ex VAT', '') || '. Send our invoice by ' || to_char(v_notice, 'DD Mon') || '.'
        else v_job || coalesce(', no. ' || v_no, '') || coalesce(': £' || to_char(v_claimed, 'FM999,999,990.00') || ' ex VAT', '') || '. Our notice is due by ' || to_char(v_notice, 'DD Mon') || '.' end,
      case v_kind when 'invoice' then 'warning' else 'info' end, '/payments');
  end loop;
exception when others then
  raise warning 'payment_from_intake: %', sqlerrm;      -- a payment row never stops a file being filed
end $$;

-- ── 2. The filing record covers the subcontractors' folders too ──────────────
create or replace function public.sub_path(p_ps uuid, p_key text) returns text
language plpgsql stable security definer set search_path = public as $$
declare k text := p_key; lbl text; par text; out text; co text; n int := 0;
begin
  while k is not null and n < 20 loop
    n := n + 1; lbl := null; par := null;
    lbl := case k when 'purchase-order' then '01. Purchase Order' when 'payment-applications' then '02. Payment Applications' when 'variations' then '03. Variations'
      when 'correspondence' then '04. Correspondence' when 'rams' then '05. RAMS & Method Statements' when 'other' then '06. Other' end;
    if lbl is null then select f.label, f.parent_key into lbl, par from project_sub_folders f where f.project_sub_id = p_ps and f.folder_key = k limit 1; end if;
    out := coalesce(lbl, '(deleted folder)') || coalesce(' › ' || out, '');
    k := par;
  end loop;
  select s.company_name into co from project_subcontractors ps join subcontractors s on s.id = ps.subcontractor_id where ps.id = p_ps;
  return 'Subcontractors › ' || coalesce(trim(co), '(removed)') || coalesce(' › ' || out, '');
end $$;

create or replace function public.log_sub_filing() returns trigger
language plpgsql security definer set search_path = public as $$
declare ev text; fp text; tp text; who uuid := auth.uid(); wname text;
begin
  if current_setting('app.moving_files', true) = 'on' then return null; end if;     -- the move writes its own line
  if tg_op <> 'INSERT' then fp := sub_path(old.project_sub_id, old.folder_key); end if;
  if tg_op <> 'DELETE' then tp := sub_path(new.project_sub_id, new.folder_key); end if;
  ev := case tg_op when 'INSERT' then 'added' when 'DELETE' then 'deleted' else case
    when fp is distinct from tp and old.file_name is distinct from new.file_name then 'moved and renamed'
    when fp is distinct from tp then 'moved' when old.file_name is distinct from new.file_name then 'renamed'
    when old.storage_path is distinct from new.storage_path then 'new version' end end;
  if ev is null then return null; end if;
  select coalesce(nullif(full_name, ''), email) into wname from profiles where id = who;
  insert into file_history (project_id, area, item, item_id, event, name, old_name, from_path, to_path, actor, actor_name, by_agent)
  values (case tg_op when 'DELETE' then old.project_id else new.project_id end, 'documents', 'file', case tg_op when 'DELETE' then old.id else new.id end, ev,
    case tg_op when 'DELETE' then old.file_name else new.file_name end, case when tg_op = 'UPDATE' and old.file_name is distinct from new.file_name then old.file_name end,
    fp, tp, who, coalesce(wname, case when who is null then 'Filing agent' else 'Unknown user' end), who is null);
  return null;
exception when others then raise warning 'filing record not written: %', sqlerrm; return null;
end $$;
drop trigger if exists filing_record on public.project_sub_files;
create trigger filing_record after insert or delete or update of file_name, folder_key, storage_path, project_sub_id on public.project_sub_files
  for each row execute function public.log_sub_filing();
-- A file handed from the job's Documents to a subcontractor's folder is one "moved" line, not a delete and an add
drop trigger if exists filing_record on public.project_doc_files;
create trigger filing_record after insert or delete or update of file_name, folder_key, subfolder_key, storage_path, project_id on public.project_doc_files
  for each row when (coalesce(current_setting('app.moving_files', true), '') <> 'on') execute function public.log_filing();
revoke execute on function public.sub_path(uuid, text), public.log_sub_filing() from public, anon, authenticated;
notify pgrst, 'reload schema';
