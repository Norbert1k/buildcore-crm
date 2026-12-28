-- 058 — Payments: one list for money going out and money coming in
--   'pay'      a subcontractor's application: check → approve → paid
--   'invoice'  a client's payment notice: accounts raise the matching invoice
-- Rows come from what the Inbox has already read (no extra AI). The rules sit in
-- the database, so no screen can skip them:
--   • only the named approvers can approve
--   • somebody else must have checked it first
--   • nothing can be marked paid before it's approved
--   • every step is recorded and the record can't be changed
create table if not exists public.payment_approvers (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  added_at timestamptz not null default now()
);
insert into public.payment_approvers (user_id)
  select id from public.profiles where lower(email) in ('norbert@cltd.co.uk','billy@cltd.co.uk','azim@cltd.co.uk','accounts@cltd.co.uk')
  on conflict do nothing;

create table if not exists public.payments (
  id             uuid primary key default gen_random_uuid(),
  kind           text not null check (kind in ('pay','invoice')),
  project_id     uuid references public.projects(id) on delete set null,
  intake_item_id uuid unique,
  doc_file_id    uuid,
  company        text not null,
  subcontractor_id uuid references public.subcontractors(id) on delete set null,
  number         text,
  period_to      date,
  claimed        numeric,                -- applied for / certified by the client, ex VAT
  gross_to_date  numeric,
  received_on    date not null,
  notice_by      date,                   -- pay: last day for our payment notice · invoice: last day for our invoice
  final_date     date,                   -- last day to pay / be paid
  dates_basis    text,
  status         text not null default 'new' check (status in ('new','checked','approved','paid','invoiced','received','rejected','closed')),
  agreed         numeric,                -- what we checked it at, ex VAT
  check_note     text,
  checked_by     uuid references public.profiles(id), checked_at timestamptz,
  approved_by    uuid references public.profiles(id), approved_at timestamptz,
  done_by        uuid references public.profiles(id), done_at timestamptz,
  invoice_number text,
  invoice_amount numeric,
  file_name      text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists payments_status on public.payments (kind, status);
create index if not exists payments_project on public.payments (project_id);

create table if not exists public.payment_events (
  id bigint generated always as identity primary key,
  payment_id uuid not null, at timestamptz not null default now(),
  actor_id uuid, actor_name text, step text not null, amount numeric, note text
);
create index if not exists payment_events_payment on public.payment_events (payment_id, id);
create or replace function public.payment_events_locked() returns trigger language plpgsql as $$
begin raise exception 'The payment record can''t be changed'; end $$;
drop trigger if exists locked on public.payment_events;
create trigger locked before update or delete on public.payment_events for each row execute function public.payment_events_locked();

-- Who may see money: the same people as project values
create or replace function public.can_see_payments() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = auth.uid() and role in ('admin','accountant','project_manager','operations_manager','project_director','director_viewer'))
      or exists (select 1 from payment_approvers where user_id = auth.uid()) $$;
-- …and who may act on it (director viewers only look)
create or replace function public.can_work_payments() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = auth.uid() and role in ('admin','accountant','project_manager','operations_manager','project_director'))
      or exists (select 1 from payment_approvers where user_id = auth.uid()) $$;
alter table public.payments enable row level security;
alter table public.payment_events enable row level security;
alter table public.payment_approvers enable row level security;
drop policy if exists payments_read on public.payments;
create policy payments_read on public.payments for select to authenticated using (public.can_see_payments());
drop policy if exists payment_events_read on public.payment_events;
create policy payment_events_read on public.payment_events for select to authenticated using (public.can_see_payments());
drop policy if exists payment_approvers_read on public.payment_approvers;
create policy payment_approvers_read on public.payment_approvers for select to authenticated using (public.can_see_payments());
revoke all on public.payments, public.payment_events, public.payment_approvers from anon;
revoke insert, update, delete, truncate on public.payments, public.payment_events, public.payment_approvers from authenticated;
grant select on public.payments, public.payment_events, public.payment_approvers to authenticated;
grant all on public.payments, public.payment_events, public.payment_approvers to service_role;

-- ── One step at a time ──────────────────────────────────────────────────────
create or replace function public.payment_step(p_id uuid, p_step text, p_amount numeric default null, p_note text default null, p_ref text default null, p_notice_by date default null, p_final date default null)
returns public.payments language plpgsql security definer set search_path = public as $$
declare p payments; me uuid := auth.uid(); who text; approver boolean;
begin
  if me is null or not can_work_payments() then raise exception 'You can''t change payments'; end if;
  select full_name into who from profiles where id = me;
  select exists (select 1 from payment_approvers where user_id = me) into approver;
  select * into p from payments where id = p_id for update;
  if not found then raise exception 'Payment not found'; end if;
  if p_amount is not null and p_amount < 0 then raise exception 'The amount can''t be negative'; end if;

  if p_step = 'dates' then
    update payments set notice_by = coalesce(p_notice_by, notice_by), final_date = coalesce(p_final, final_date), dates_basis = 'Set by ' || coalesce(who, 'a person'), updated_at = now() where id = p_id returning * into p;
  elsif p.kind = 'pay' then
    if p_step = 'check' then
      if p.status not in ('new','checked') then raise exception 'This one is already %', p.status; end if;
      if p_amount is null then raise exception 'Enter the amount you agree'; end if;
      if p_amount is distinct from p.claimed and coalesce(trim(p_note), '') = '' then raise exception 'Say why the amount is different from what they claimed'; end if;
      update payments set status = 'checked', agreed = p_amount, check_note = nullif(trim(p_note), ''), checked_by = me, checked_at = now(), approved_by = null, approved_at = null, updated_at = now() where id = p_id returning * into p;
    elsif p_step = 'approve' then
      if not approver then raise exception 'Only Norbert, Billy, Azim or Sandra can approve payments'; end if;
      if p.status <> 'checked' then raise exception 'It has to be checked first'; end if;
      if p.checked_by = me then raise exception 'You checked this one, so someone else has to approve it'; end if;
      update payments set status = 'approved', approved_by = me, approved_at = now(), updated_at = now() where id = p_id returning * into p;
    elsif p_step = 'paid' then
      if p.status <> 'approved' then raise exception 'It has to be approved before it''s paid'; end if;
      update payments set status = 'paid', done_by = me, done_at = now(), updated_at = now() where id = p_id returning * into p;
    elsif p_step = 'reject' then
      if p.status = 'paid' then raise exception 'Already paid'; end if;
      if coalesce(trim(p_note), '') = '' then raise exception 'Say why'; end if;
      update payments set status = 'rejected', check_note = trim(p_note), updated_at = now() where id = p_id returning * into p;
    elsif p_step = 'reopen' then
      if p.status = 'paid' then raise exception 'Already paid'; end if;
      update payments set status = 'new', agreed = null, checked_by = null, checked_at = null, approved_by = null, approved_at = null, updated_at = now() where id = p_id returning * into p;
    else raise exception 'Unknown step'; end if;
  else
    if p_step = 'invoiced' then
      if p.status not in ('new','invoiced') then raise exception 'This one is already %', p.status; end if;
      if coalesce(trim(p_ref), '') = '' then raise exception 'Enter the invoice number'; end if;
      if p_amount is null then raise exception 'Enter the invoice amount, ex VAT'; end if;
      if p.claimed is not null and abs(p_amount - p.claimed) >= 0.01 and coalesce(trim(p_note), '') = '' then raise exception 'The invoice doesn''t match the payment notice — correct it, or say why'; end if;
      update payments set status = 'invoiced', invoice_number = trim(p_ref), invoice_amount = p_amount, check_note = nullif(trim(p_note), ''), done_by = me, done_at = now(), updated_at = now() where id = p_id returning * into p;
    elsif p_step = 'received' then
      if p.status <> 'invoiced' then raise exception 'Record the invoice first'; end if;
      update payments set status = 'received', updated_at = now() where id = p_id returning * into p;
    elsif p_step = 'close' then
      if coalesce(trim(p_note), '') = '' then raise exception 'Say why'; end if;
      update payments set status = 'closed', check_note = trim(p_note), done_by = me, done_at = now(), updated_at = now() where id = p_id returning * into p;
    elsif p_step = 'reopen' then
      update payments set status = 'new', done_by = null, done_at = null, updated_at = now() where id = p_id returning * into p;
    else raise exception 'Unknown step'; end if;
  end if;
  insert into payment_events (payment_id, actor_id, actor_name, step, amount, note)
    values (p_id, me, who, p_step, p_amount, concat_ws(' · ', nullif(trim(p_ref), ''), nullif(trim(p_note), ''), case when p_step = 'dates' then concat('notice by ', p.notice_by, ', final date ', p.final_date) end));
  return p;
end $$;
revoke all on function public.payment_step(uuid, text, numeric, text, text, date, date) from public, anon;
grant execute on function public.payment_step(uuid, text, numeric, text, text, date, date) to authenticated;

-- ── Contract dates ──────────────────────────────────────────────────────────
-- Days after a client's payment notice to send our VAT invoice, per job. Blank = 3.
alter table public.project_contract add column if not exists invoice_days int;

-- ── Rows from the Inbox ─────────────────────────────────────────────────────
create or replace function public.safe_date(t text) returns date language plpgsql immutable as $$
begin return t::date; exception when others then return null; end $$;
create or replace function public.safe_num(t text) returns numeric language plpgsql immutable as $$
begin return regexp_replace(t, '[£,\s]', '', 'g')::numeric; exception when others then return null; end $$;

-- "PN685/A04" → 4, "02" → 2, "C0 - App3-6854198" → 3, "2 - amended" → 2
create or replace function public.payment_no(t text) returns int language sql immutable as $$
  select coalesce(substring(t from '(?i)(?:app(?:lication)?|afp|pn|no|a)[\s#._-]*0*(\d{1,3})(?!\d)$'), substring(t from '(?i)app[\s#._-]*0*(\d{1,3})(?!\d)'), substring(t from '^\D{0,4}0*(\d{1,3})(?!\d)'))::int $$;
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
  insert into payments (kind, project_id, intake_item_id, doc_file_id, company, subcontractor_id, number, period_to, claimed, gross_to_date, received_on, notice_by, final_date, dates_basis, file_name)
  values (v_kind, v_project, i.id, (case when i.filed_to->>'file_id' ~ '^[0-9a-f-]{36}$' then (i.filed_to->>'file_id')::uuid end), v_company,
    v_sub, v_no, v_period, v_claimed, v_gross, v_got, v_notice, v_final, v_basis,
    regexp_replace(i.file_name, '^\d{4}-\d{2}-\d{2}[_ ]\d{3,4}\s*-\s*\S+@\S+\s*-\s*', ''))
  on conflict (intake_item_id) do update set doc_file_id = coalesce(excluded.doc_file_id, payments.doc_file_id), updated_at = now()
    where payments.doc_file_id is distinct from coalesce(excluded.doc_file_id, payments.doc_file_id)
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
revoke all on function public.payment_from_intake(public.intake_items, boolean) from public, anon, authenticated;

create or replace function public.payment_from_intake_trg() returns trigger language plpgsql security definer set search_path = public as $$
begin perform payment_from_intake(new); return null; end $$;
drop trigger if exists payments_from_intake on public.intake_items;
create trigger payments_from_intake after insert or update of status, doc_type, guess, filed_to on public.intake_items
  for each row when (new.doc_type in ('subcontractor_application','client_payment_notice')) execute function public.payment_from_intake_trg();

-- ── A payment notice uploaded by hand ───────────────────────────────────────
-- (the Inbox's own files are skipped: they already have their row, with the amount)
create or replace function public.payment_upload(new public.project_doc_files, p_quiet boolean default false) returns void language plpgsql security definer set search_path = public as $$
declare v_no text; v_days int; v_id uuid; v_who uuid; v_job text; v_client text; v_many boolean; v_got date := new.created_at::date;
begin
  if new.folder_key <> '03-payment-notice' or new.meta ? 'intake_item_id' or new.file_name ~* 'recommendation|adjusted' then return; end if;
  select project_name, client_name into v_job, v_client from projects where id = new.project_id;
  -- Our valuation number if it's there ("PN 75 … Val 11" is 11), else the notice's own
  v_no := coalesce(substring(new.file_name from '(?i)\mval(?:uation)?\s*(?:no\.?|#)?[\s_-]*0*(\d{1,3})(?!\d)'),
    substring(new.file_name from '(?i)(?:payment\s*(?:notice|certificate)|\mIPN|\mPN)\s*(?:no\.?|#)?[\s_-]*0*(\d{1,3})(?!\d)'));
  select count(*) >= 2 into v_many from project_doc_folders where project_id = new.project_id and parent_key = '03-payment-notice';
  if exists (select 1 from payments p where p.kind = 'invoice' and p.project_id = new.project_id
      and (p.doc_file_id = new.id or (not v_many and payment_no(p.number) = v_no::int)
        or regexp_replace(lower(p.file_name), '\s*\(\d+\)|\.[a-z0-9]+$', '', 'g') = regexp_replace(lower(new.file_name), '\s*\(\d+\)|\.[a-z0-9]+$', '', 'g'))) then return; end if;
  select invoice_days into v_days from project_contract where project_id = new.project_id;
  insert into payments (kind, project_id, doc_file_id, company, number, received_on, notice_by, dates_basis, file_name)
    values ('invoice', new.project_id, new.id, coalesce(v_client, 'Client'), v_no, v_got, v_got + coalesce(v_days, 3),
      case when v_days is null then 'Invoice within 3 days of the notice — check the contract' else 'From this job''s contract: invoice within ' || v_days || ' days of the notice' end, new.file_name) returning id into v_id;
  insert into payment_events (payment_id, actor_name, step, note) values (v_id, 'Payment agent', 'came in', new.file_name);
  if p_quiet then return; end if;
  for v_who in select a.user_id from payment_approvers a join profiles pr on pr.id = a.user_id where pr.role = 'accountant' loop
    insert into notifications (user_id, title, message, type, link) values (v_who, 'Raise an invoice — ' || coalesce(v_job, 'job'), 'Payment notice' || coalesce(' ' || v_no, '') || ' was uploaded. Send our invoice by ' || to_char(v_got + coalesce(v_days, 3), 'DD Mon') || '.', 'warning', '/payments');
  end loop;
exception when others then raise warning 'payment_upload: %', sqlerrm;      -- never stops an upload
end $$;
revoke all on function public.payment_upload(public.project_doc_files, boolean) from public, anon, authenticated;
create or replace function public.payment_from_upload() returns trigger language plpgsql security definer set search_path = public as $$
begin perform payment_upload(new); return null; end $$;
drop trigger if exists payments_from_upload on public.project_doc_files;
create trigger payments_from_upload after insert on public.project_doc_files
  for each row when (new.folder_key = '03-payment-notice') execute function public.payment_from_upload();

-- What's already here (quietly: no notifications for old ones)
select count(public.payment_from_intake(i, true)) from (select * from public.intake_items where doc_type in ('subcontractor_application','client_payment_notice') and status in ('filed','to_check') order by (file_name ~* 'notice|certificate|request|application') desc, coalesce(source_created_at, created_at)) i;
-- …and notices uploaded by hand since December (jobs with building folders are covered by the Inbox above)
select count(public.payment_upload(d, true)) from (select f.* from public.project_doc_files f where f.folder_key = '03-payment-notice' and f.created_at >= '2026-12-01'
  and (select count(*) from public.project_doc_folders b where b.project_id = f.project_id and b.parent_key = '03-payment-notice') < 2 order by f.created_at) d;
