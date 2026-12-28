-- 059 — Payments follow Xero
-- Our sales invoices (number, amount, paid or not — never the document) are read
-- from Xero with the bills, so nobody has to mark by hand what Xero already knows:
--   • a client's notice → "invoiced" when Xero has one invoice for that amount, "received" when it's paid
--   • a subcontractor's application → "paid" when its bill is paid in Xero
-- Only a clear, single match counts; anything else stays for a person. Read-only on Xero.
create table if not exists public.xero_sales (
  xero_invoice_id text primary key,
  invoice_number text, reference text, contact_name text, contact_id text, status text,
  date date, due_date date, fully_paid_on_date date,
  sub_total numeric, total_tax numeric, total numeric, amount_due numeric, amount_paid numeric,
  updated_date_utc timestamptz, synced_at timestamptz not null default now()
);
alter table public.xero_sales add column if not exists contact_id text, add column if not exists total_tax numeric;
alter table public.xero_sales enable row level security;
drop policy if exists xero_sales_read on public.xero_sales;
create policy xero_sales_read on public.xero_sales for select to authenticated using (public.can_see_payments());
revoke all on public.xero_sales from anon;
revoke insert, update, delete, truncate on public.xero_sales from authenticated;
grant select on public.xero_sales to authenticated;
grant all on public.xero_sales to service_role;

alter table public.payments add column if not exists xero_invoice_id text;
create unique index if not exists payments_xero on public.payments (kind, xero_invoice_id) where xero_invoice_id is not null;

create or replace function public.firm_word(t text) returns text language sql immutable as $$
  select split_part(regexp_replace(lower(trim(coalesce(t, ''))), '[^a-z0-9 ]', '', 'g'), ' ', 1) $$;

create or replace function public.payment_match_xero() returns jsonb language plpgsql security definer set search_path = public as $$
declare p payments; v_ids text[]; s xero_sales; b xero_bills; n_inv int := 0; n_rec int := 0; n_paid int := 0;
begin
  -- Money in: the notice's amount (give or take rounding) on one invoice raised around then.
  -- A notice can be sent again months later, so the window starts at its own period.
  -- No amount read → the one invoice for that job raised with the notice.
  for p in select * from payments where kind = 'invoice' and status = 'new' and xero_invoice_id is null loop
    select array_agg(x.xero_invoice_id) into v_ids from xero_sales x
      where x.status in ('AUTHORISED','PAID')
        and case when p.claimed > 0 then abs(x.sub_total - p.claimed) <= 0.05 and x.date between least(p.received_on - 21, p.period_to) and p.received_on + 60
            else x.date between p.received_on - 1 and p.received_on + 5
              and exists (select 1 from projects j where j.id = p.project_id and length(trim(j.project_name)) > 3 and x.reference ilike '%' || trim(j.project_name) || '%') end
        and not exists (select 1 from payments q where q.kind = 'invoice' and q.xero_invoice_id = x.xero_invoice_id);
    if coalesce(array_length(v_ids, 1), 0) <> 1 then continue; end if;
    select * into s from xero_sales where xero_invoice_id = v_ids[1];
    update payments set status = 'invoiced', xero_invoice_id = s.xero_invoice_id, invoice_number = s.invoice_number, invoice_amount = s.sub_total, done_at = s.date, updated_at = now() where id = p.id;
    insert into payment_events (payment_id, actor_name, step, amount, note) values (p.id, 'Xero', 'invoiced', s.sub_total, concat_ws(' ', s.invoice_number, 'dated', to_char(s.date, 'DD Mon YYYY')));
    n_inv := n_inv + 1;
  end loop;
  -- …and one that accounts marked by hand is found by its invoice number
  for p in select q.* from payments q where q.kind = 'invoice' and q.status = 'invoiced' loop
    select x.* into s from xero_sales x where x.status = 'PAID' and coalesce(x.amount_due, 0) = 0
      and (x.xero_invoice_id = p.xero_invoice_id or (p.xero_invoice_id is null and lower(trim(x.invoice_number)) = lower(trim(p.invoice_number)))) limit 1;
    if not found then continue; end if;
    update payments set status = 'received', updated_at = now() where id = p.id;
    insert into payment_events (payment_id, actor_name, step, amount, note) values (p.id, 'Xero', 'received', s.amount_paid, concat_ws(' ', s.invoice_number, 'paid', to_char(s.fully_paid_on_date, 'DD Mon YYYY')));
    n_rec := n_rec + 1;
  end loop;
  -- Money out: same firm, the amount applied for or agreed, in full or less 2.5%, 3% or 5% (discount or retention)
  for p in select * from payments where kind = 'pay' and status in ('new','checked','approved') and coalesce(agreed, claimed) > 0 and xero_invoice_id is null loop
    select array_agg(x.xero_invoice_id) into v_ids from xero_bills x
      where x.status = 'PAID' and firm_word(x.contact_name) = firm_word(p.company) and firm_word(p.company) <> ''
        and exists (select 1 from unnest(array[p.claimed, p.claimed * 0.975, p.claimed * 0.97, p.claimed * 0.95, p.agreed]) a where abs(x.sub_total - a) < 0.02)
        and x.date between p.received_on - 7 and p.received_on + 60
        and not exists (select 1 from payments q where q.kind = 'pay' and q.xero_invoice_id = x.xero_invoice_id);
    if coalesce(array_length(v_ids, 1), 0) <> 1 then continue; end if;
    select * into b from xero_bills where xero_invoice_id = v_ids[1];
    update payments set status = 'paid', xero_invoice_id = b.xero_invoice_id, done_at = b.fully_paid_on_date, updated_at = now() where id = p.id;
    insert into payment_events (payment_id, actor_name, step, amount, note) values (p.id, 'Xero', 'paid', b.sub_total,
      concat_ws(' ', 'Bill', b.invoice_number, 'paid', to_char(b.fully_paid_on_date, 'DD Mon YYYY')) || case when p.status <> 'approved' then ' · paid without an approval recorded here' else '' end);
    n_paid := n_paid + 1;
  end loop;
  return jsonb_build_object('invoiced', n_inv, 'received', n_rec, 'paid', n_paid);
end $$;
revoke all on function public.payment_match_xero() from public, anon, authenticated;
grant execute on function public.payment_match_xero() to service_role;

-- ── Payment terms per subcontractor: "30 days from the approved application" ──
alter table public.subcontractors add column if not exists pay_days_after_approval int check (pay_days_after_approval between 0 and 120);
create or replace function public.payment_terms() returns trigger language plpgsql security definer set search_path = public as $$
declare v int;
begin
  if new.kind <> 'pay' or new.subcontractor_id is null then return new; end if;
  select pay_days_after_approval into v from subcontractors where id = new.subcontractor_id;
  if v is null then return new; end if;
  if tg_op = 'INSERT' then
    new.notice_by := null; new.final_date := null; new.dates_basis := 'Payment is ' || v || ' days after we approve the application';
  elsif new.status = 'approved' and old.status is distinct from 'approved' then
    new.final_date := current_date + v; new.dates_basis := 'Payment is ' || v || ' days after we approved the application';
  end if;
  return new;
end $$;
revoke all on function public.payment_terms() from public, anon, authenticated;
drop trigger if exists payment_terms on public.payments;
create trigger payment_terms before insert or update of status on public.payments for each row execute function public.payment_terms();
notify pgrst, 'reload schema';
