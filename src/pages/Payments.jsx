import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { formatDate } from '../lib/utils'
import { Spinner } from '../components/ui'

// ─────────────────────────────────────────────────────────────────────────────
// Payments — money out and money in, one list each.
//   Pay out:  a subcontractor applies → someone checks it → an approver approves
//             it → it's marked paid. The checker can't approve their own check.
//   Invoice:  a client's payment notice arrives → accounts raise the matching
//             invoice → it's marked received.
// The Inbox fills this in by itself. The rules are in the database (058), so this
// page only shows them; nothing here sends a notice or moves money.
// ─────────────────────────────────────────────────────────────────────────────

const GBP = new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP', minimumFractionDigits: 2 })
const money = v => v == null ? 'Amount not read' : GBP.format(v)
const parse = s => { const n = parseFloat(String(s ?? '').replace(/[£,\s]/g, '')); return Number.isFinite(n) ? Math.round(n * 100) / 100 : null }
const OPEN = { pay: ['new', 'checked', 'approved'], invoice: ['new', 'invoiced'] }
const STATUS = {
  pay: { new: ['To check', 'pill-amber'], checked: ['To approve', 'pill-blue'], approved: ['To pay', 'pill-green'], paid: ['Paid', 'pill-gray'], rejected: ['Rejected', 'pill-red'] },
  invoice: { new: ['To invoice', 'pill-amber'], invoiced: ['Waiting for money', 'pill-blue'], received: ['Received', 'pill-gray'], closed: ['Closed', 'pill-gray'] },
}
const dayDiff = d => { const a = new Date(d + 'T00:00:00'), b = new Date(); b.setHours(0, 0, 0, 0); return Math.round((a - b) / 864e5) }
function Due({ date, label }) {
  if (!date) return null
  const n = dayDiff(date)
  const when = n < 0 ? `${-n} day${n === -1 ? '' : 's'} late` : n === 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days`
  return <span className={`pay-due${n < 0 ? ' late' : n <= 3 ? ' soon' : ''}`}>{label} {formatDate(date)} ({when})</span>
}
const STEP = { 'came in': 'Came in', check: 'Checked', approve: 'Approved', paid: 'Marked paid', reject: 'Rejected', reopen: 'Opened again', invoiced: 'Invoice raised', received: 'Money received', close: 'Closed', dates: 'Dates changed', 'part paid': 'Part paid', 'amount read': 'Amount read' }

export default function Payments() {
  const { profile } = useAuth()
  const [rows, setRows] = useState(null)
  const [jobs, setJobs] = useState({})
  const [people, setPeople] = useState({})
  const [approvers, setApprovers] = useState([])
  const [tab, setTab] = useState(() => profile?.role === 'accountant' ? 'invoice' : 'pay')
  const [show, setShow] = useState('open')
  const [job, setJob] = useState('')
  const [err, setErr] = useState('')

  async function load() {
    const [p, j, u, a] = await Promise.all([
      supabase.from('payments').select('*').order('notice_by', { ascending: true }).limit(1000),
      supabase.from('projects').select('id, project_name'),
      supabase.from('profiles').select('id, full_name'),
      supabase.from('payment_approvers').select('user_id'),
    ])
    if (p.error) { setErr(p.error.message); setRows([]); return }
    setRows(p.data || [])
    setJobs(Object.fromEntries((j.data || []).map(x => [x.id, x.project_name])))
    setPeople(Object.fromEntries((u.data || []).map(x => [x.id, x.full_name])))
    setApprovers((a.data || []).map(x => x.user_id))
  }
  useEffect(() => { load() }, [])

  const canWork = profile && profile.role !== 'director_viewer'
  const list = useMemo(() => (rows || []).filter(r => r.kind === tab && (!job || r.project_id === job) && (show === 'all' || OPEN[tab].includes(r.status)))
    .sort((a, b) => (OPEN[tab].indexOf(a.status) < 0) - (OPEN[tab].indexOf(b.status) < 0) || String(a.notice_by || '9').localeCompare(String(b.notice_by || '9'))), [rows, tab, show, job])
  const count = k => (rows || []).filter(r => r.kind === k && ['new', 'checked'].includes(r.status)).length
  const total = list.filter(r => OPEN[tab].includes(r.status)).reduce((s, r) => s + Number(r.agreed ?? r.invoice_amount ?? r.claimed ?? 0), 0)
  const jobList = [...new Set((rows || []).filter(r => r.kind === tab).map(r => r.project_id))].filter(Boolean).sort((a, b) => String(jobs[a]).localeCompare(String(jobs[b])))

  if (rows == null) return <div style={{ padding: 60, textAlign: 'center' }}><Spinner /></div>
  return (
    <div className="pay">
      <div className="section-header"><div>
        <h2 style={{ fontSize: 20, margin: 0 }}>Payments</h2>
        <p className="pay-sub">{tab === 'pay' ? 'What subcontractors have applied for. One person checks it, then a different person approves it before it’s paid.' : 'What clients have certified. Raise an invoice that matches each payment notice.'}</p>
      </div></div>
      {err && <div className="pay-err">{err}</div>}
      <div className="pay-tabs" role="tablist">
        {[['pay', 'To pay'], ['invoice', 'To invoice']].map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => { setTab(k); setJob('') }}>{l}{count(k) > 0 && <span className="pay-n">{count(k)}</span>}</button>
        ))}
      </div>
      <div className="pay-bar">
        <select value={job} onChange={e => setJob(e.target.value)} aria-label="Job"><option value="">All jobs</option>{jobList.map(id => <option key={id} value={id}>{jobs[id]}</option>)}</select>
        <select value={show} onChange={e => setShow(e.target.value)} aria-label="Show"><option value="open">Still open</option><option value="all">Everything</option></select>
        {total > 0 && <span className="pay-tot">{GBP.format(total)} open, ex VAT</span>}
      </div>
      {!list.length && <div className="card pay-none">{tab === 'pay' ? 'No applications waiting.' : 'No payment notices waiting for an invoice.'}</div>}
      {list.map(r => <Row key={r.id} r={r} job={jobs[r.project_id]} people={people} me={profile?.id} approver={approvers.includes(profile?.id)} approverNames={approvers.map(a => people[a]).filter(Boolean)} canWork={canWork} onDone={load} />)}
    </div>
  )
}

function Row({ r, job, people, me, approver, approverNames, canWork, onDone }) {
  const [open, setOpen] = useState(false)
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  const [ref, setRef] = useState('')
  const [dates, setDates] = useState(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [log, setLog] = useState(null)
  const [label, cls] = STATUS[r.kind][r.status] || [r.status, 'pill-gray']
  const pay = r.kind === 'pay'
  const startAmount = r.agreed ?? r.claimed
  useEffect(() => { setAmount(startAmount == null ? '' : Number(startAmount).toFixed(2)); setNote(''); setErr('') }, [r.id, r.status, startAmount])
  useEffect(() => { if (open) supabase.from('payment_events').select('*').eq('payment_id', r.id).order('id').then(({ data }) => setLog(data || [])) }, [open, r.updated_at])

  async function step(s, extra = {}) {
    setBusy(true); setErr('')
    const { error } = await supabase.rpc('payment_step', { p_id: r.id, p_step: s, ...extra })
    setBusy(false)
    if (error) { setErr(error.message); return false }
    await onDone(); return true
  }
  async function openFile() {
    setErr('')
    const w = window.open('', '_blank')          // opened now, so phones don't block it
    let path = null
    if (r.sub_file_id) path = (await supabase.from('project_sub_files').select('storage_path').eq('id', r.sub_file_id).maybeSingle()).data?.storage_path
    if (!path && r.doc_file_id) path = (await supabase.from('project_doc_files').select('storage_path').eq('id', r.doc_file_id).maybeSingle()).data?.storage_path
    if (!path && r.intake_item_id) path = (await supabase.from('intake_items').select('staged_path').eq('id', r.intake_item_id).maybeSingle()).data?.staged_path
    const { data } = path ? await supabase.storage.from('project-docs').createSignedUrl(path, 600) : { data: null }
    if (data?.signedUrl && w) w.location = data.signedUrl
    else { w?.close(); setErr('Couldn’t open the document. Find it under the job’s Subcontractors or Documents.') }
  }
  const val = parse(amount)
  const differs = val != null && r.claimed != null && Math.abs(val - Number(r.claimed)) >= 0.01
  const mine = r.checked_by === me

  return (
    <div className="card pay-row">
      <button type="button" className="pay-top" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        <span className="pay-who"><b>{r.company}</b><small>{job || 'No job'}{r.number ? ` · No. ${r.number}` : ''}{r.period_to ? ` · to ${formatDate(r.period_to)}` : ''}</small></span>
        <span className="pay-amt"><b>{money(r.agreed ?? r.claimed)}</b><span className={`pill ${cls}`}>{label}</span></span>
      </button>
      <div className="pay-dates">
        {pay ? (<>
          {['new', 'checked'].includes(r.status) && (r.notice_by ? <Due date={r.notice_by} label="Our notice by" /> : <Due date={r.final_date} label="Pay by" />)}
          {r.status === 'approved' && <Due date={r.final_date} label="Pay by" />}
        </>) : r.status === 'new' && <Due date={r.notice_by} label="Invoice by" />}
      </div>
      {open && (
        <div className="pay-body">
          <dl>
            <div><dt>{pay ? 'They claimed' : 'Client certified'}</dt><dd>{money(r.claimed)} ex VAT</dd></div>
            {r.agreed != null && <div><dt>We agreed</dt><dd>{money(r.agreed)} ex VAT</dd></div>}
            {r.gross_to_date != null && <div><dt>Total to date</dt><dd>{money(r.gross_to_date)}</dd></div>}
            {r.invoice_number && <div><dt>Our invoice</dt><dd>{r.invoice_number}, {money(r.invoice_amount)}</dd></div>}
            <div><dt>Came in</dt><dd>{formatDate(r.received_on)}</dd></div>
            {pay && r.notice_by && <div><dt>Our notice by</dt><dd>{formatDate(r.notice_by)}</dd></div>}
            {pay && r.final_date && <div><dt>{r.notice_by ? 'Final date to pay' : 'Pay by'}</dt><dd>{formatDate(r.final_date)}</dd></div>}
            {r.checked_by && <div><dt>Checked by</dt><dd>{people[r.checked_by]}, {formatDate(r.checked_at)}</dd></div>}
            {r.approved_by && <div><dt>Approved by</dt><dd>{people[r.approved_by]}, {formatDate(r.approved_at)}</dd></div>}
          </dl>
          {r.check_note && <p className="pay-note">“{r.check_note}”</p>}
          <p className="pay-basis">{r.dates_basis}{canWork && !dates && <> · <button type="button" className="pay-link" onClick={() => setDates({ n: r.notice_by || '', f: r.final_date || '' })}>Change dates</button></>}</p>
          {dates && (
            <div className="pay-form">
              <label>{pay ? 'Our notice by' : 'Invoice by'}<input type="date" value={dates.n} onChange={e => setDates({ ...dates, n: e.target.value })} /></label>
              {pay && <label>Final date to pay<input type="date" value={dates.f} onChange={e => setDates({ ...dates, f: e.target.value })} /></label>}
              <button className="btn btn-sm" disabled={busy} onClick={async () => { if (await step('dates', { p_notice_by: dates.n || null, p_final: dates.f || null })) setDates(null) }}>Save dates</button>
              <button className="btn btn-sm" onClick={() => setDates(null)}>Cancel</button>
            </div>
          )}
          <div className="pay-links"><button type="button" className="btn btn-sm" onClick={openFile}>Open the {pay ? 'application' : 'notice'}</button>{r.project_id && <Link className="btn btn-sm" to={`/projects/${r.project_id}?tab=documents`}>Open the job</Link>}</div>

          {canWork && pay && ['new', 'checked'].includes(r.status) && !(r.status === 'checked' && approver && !mine) && (
            <div className="pay-form">
              <label>Amount you agree, ex VAT<input inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} /></label>
              <label className="wide">{differs ? 'Why it’s different (needed)' : 'Note (optional)'}<input value={note} onChange={e => setNote(e.target.value)} placeholder="e.g. second fix not finished on level 2" /></label>
              <p className="pay-hint">Check the work is done on site, earlier payments and retention are taken off, and any variations were agreed.</p>
              <button className="btn btn-primary" disabled={busy || val == null || (differs && !note.trim())} onClick={() => step('check', { p_amount: val, p_note: note })}>{r.status === 'checked' ? 'Save the check again' : 'Checked, send for approval'}</button>
              <button className="btn" disabled={busy || !note.trim()} title={note.trim() ? '' : 'Say why in the note first'} onClick={() => step('reject', { p_note: note })}>Reject</button>
            </div>
          )}
          {canWork && pay && r.status === 'checked' && (
            approver && !mine
              ? <div className="pay-form"><button className="btn btn-primary" disabled={busy} onClick={() => step('approve')}>Approve {money(r.agreed)}</button><button className="btn" disabled={busy} onClick={() => step('reopen')}>Send back for checking</button></div>
              : <p className="pay-hint">{mine ? 'You checked this one, so someone else has to approve it: ' : 'Waiting for approval from '}{approverNames.filter(n => n !== people[r.checked_by]).join(', ')}.</p>
          )}
          {canWork && pay && r.status === 'approved' && <div className="pay-form"><button className="btn btn-primary" disabled={busy} onClick={() => step('paid')}>Mark as paid</button><button className="btn" disabled={busy} onClick={() => step('reopen')}>Open again</button></div>}
          {canWork && !pay && r.status === 'new' && (
            <div className="pay-form">
              <label>Invoice number<input value={ref} onChange={e => setRef(e.target.value)} /></label>
              <label>Invoice amount, ex VAT<input inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} /></label>
              <label className="wide">{differs ? 'Why it doesn’t match the notice (needed)' : 'Note (optional)'}<input value={note} onChange={e => setNote(e.target.value)} /></label>
              <button className="btn btn-primary" disabled={busy || !ref.trim() || val == null || (differs && !note.trim())} onClick={() => step('invoiced', { p_amount: val, p_ref: ref, p_note: note })}>Invoice sent</button>
              <button className="btn" disabled={busy || !note.trim()} title={note.trim() ? '' : 'Say why in the note first'} onClick={() => step('close', { p_note: note })}>No invoice needed</button>
            </div>
          )}
          {canWork && !pay && r.status === 'invoiced' && <div className="pay-form"><button className="btn btn-primary" disabled={busy} onClick={() => step('received')}>Money received</button><button className="btn" disabled={busy} onClick={() => step('reopen')}>Open again</button></div>}
          {canWork && ['rejected', 'closed'].includes(r.status) && <div className="pay-form"><button className="btn" disabled={busy} onClick={() => step('reopen')}>Open again</button></div>}
          {err && <div className="pay-err">{err}</div>}
          {log?.length > 0 && <ul className="pay-log">{log.map(e => <li key={e.id}><b>{STEP[e.step] || e.step}</b> {e.amount != null && GBP.format(e.amount)} <span>{e.actor_name} · {new Date(e.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}{e.note && e.step !== 'came in' ? ` · ${e.note}` : ''}</span></li>)}</ul>}
        </div>
      )}
    </div>
  )
}
