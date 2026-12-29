import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { fetchAll } from '../lib/fetchAll'
import { useAuth } from '../lib/auth'
import { formatDate } from '../lib/utils'
import { Spinner } from '../components/ui'

// ─────────────────────────────────────────────────────────────────────────────
// Datasheets — one for every material that stays in a building, for the O&M.
//   To check: fire, structural and other safety items wait for a person.
//   Emails:   what suppliers and subcontractors are being asked for, and when.
//   Materials: what each job bought and which sheet covers it.
// The agent does the rest (supabase/functions/datasheets).
// ─────────────────────────────────────────────────────────────────────────────

const LEADS = ['admin', 'project_manager', 'operations_manager', 'project_director']
const REQ = { queued: ['Going', 'pill-blue'], held: ['On hold', 'pill-amber'], sent: ['Sent', 'pill-green'], received: ['Reply received', 'pill-gray'], stopped: ['Stopped', 'pill-gray'], failed: ['Not sent', 'pill-red'] }
const MAT = r => r.datasheet_status === 'not_needed' ? ['Not needed', 'pill-gray'] : r.datasheet_status === 'filed' ? ['In the Handover', 'pill-green']
  : r.sheet_id ? (r.purchased ? ['Waiting for a check', 'pill-amber'] : ['Found, waiting for delivery', 'pill-blue'])
  : r.need === 'ask' ? ['Supplier to be asked', 'pill-blue'] : r.datasheet_status === 'not_found' ? ['Not found, supplier to be asked', 'pill-blue'] : ['Looking', 'pill-amber']

async function callAgent(body) {
  const { data, error } = await supabase.functions.invoke('datasheets', { body })
  if (error) { let m = error.message; try { m = (await error.context?.json())?.error || m } catch { /* keep */ } throw new Error(m) }
  if (data?.error) throw new Error(data.error)
  return data
}

export default function Datasheets() {
  const { profile } = useAuth()
  const [tab, setTab] = useState('check')
  const [job, setJob] = useState('')
  const [d, setD] = useState(null)
  const [err, setErr] = useState('')

  async function load() {
    const [mats, sheets, reqs, jobs, checkers, set] = await Promise.all([
      fetchAll(() => supabase.from('job_materials').select('id, project_id, manufacturer, maker, family, product, code, supplier, need, safety, purchased, datasheet_status, sheet_id, cover_why, last_error, evidence_label').order('id')),
      fetchAll(() => supabase.from('product_sheets').select('id, maker, title, file_name, bucket, storage_path, source, source_url, safety, status, why, checked_by, reading').in('status', ['to_check', 'approved']).order('id')),
      supabase.from('doc_requests').select('*').order('created_at'),
      supabase.from('projects').select('id, project_name'),
      supabase.from('sheet_checkers').select('user_id'),
      supabase.from('datasheet_settings').select('emails_from, emails_on, paused, last_run').eq('id', 1).maybeSingle(),
    ])
    const e = mats.error || sheets.error || reqs.error
    if (e) { setErr(e.message); return }
    setD({ mats: mats.data || [], sheets: Object.fromEntries((sheets.data || []).map(s => [s.id, s])), reqs: reqs.data || [], jobs: Object.fromEntries((jobs.data || []).map(j => [j.id, j.project_name])), checkers: (checkers.data || []).map(c => c.user_id), set: set.data || {} })
  }
  useEffect(() => { load() }, [])

  const canCheck = profile?.role === 'admin' || d?.checkers.includes(profile?.id)
  const isLead = LEADS.includes(profile?.role)
  const inJob = r => !job || r.project_id === job
  const waiting = useMemo(() => {
    const m = new Map()
    for (const r of d?.mats || []) if (r.datasheet_status === 'found' && r.sheet_id && d.sheets[r.sheet_id]?.status === 'to_check' && inJob(r)) { if (!m.has(r.sheet_id)) m.set(r.sheet_id, []); m.get(r.sheet_id).push(r) }
    return [...m.entries()].map(([id, uses]) => ({ s: d.sheets[id], uses })).sort((a, b) => b.uses.length - a.uses.length)
  }, [d, job])

  if (err) return <div className="pay"><p className="pay-err" role="alert">{err}</p></div>
  if (!d) return <div className="tab-loading"><Spinner /></div>
  const reqs = d.reqs.filter(inJob)
  const jobIds = [...new Set(d.mats.map(m => m.project_id))].sort((a, b) => (d.jobs[a] || '').localeCompare(d.jobs[b] || ''))
  return (
    <div className="pay">
      <h1 className="page-title" style={{ margin: 0 }}>Datasheets</h1>
      <p className="pay-sub">Every material that stays in a building gets a datasheet in that job’s Handover. One already on file is used wherever it covers the product.</p>
      <div className="pay-tabs" role="tablist">
        {[['check', 'To check', waiting.length], ['emails', 'Emails', reqs.filter(r => ['held', 'failed'].includes(r.status)).length], ['materials', 'Materials', null]].map(([k, l, n]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}{n ? <span className="pay-n">{n}</span> : null}</button>
        ))}
      </div>
      <div className="pay-bar">
        <select value={job} onChange={e => setJob(e.target.value)} aria-label="Job"><option value="">All jobs</option>{jobIds.map(id => <option key={id} value={id}>{d.jobs[id]}</option>)}</select>
      </div>
      {tab === 'check' && <Check list={waiting} jobs={d.jobs} canCheck={canCheck} onDone={load} />}
      {tab === 'emails' && <Emails list={reqs} jobs={d.jobs} isLead={isLead} from={d.set.emails_from} onDone={load} />}
      {tab === 'materials' && <Materials rows={d.mats.filter(inJob)} sheets={d.sheets} jobs={d.jobs} />}
    </div>
  )
}

async function openSheet(s) {
  const w = window.open('', '_blank')
  const { data } = await supabase.storage.from(s.bucket || 'hs-handover').createSignedUrl(s.storage_path, 600)
  if (data?.signedUrl && w) w.location = data.signedUrl; else { w?.close(); alert('Couldn’t open that file.') }
}

function Check({ list, jobs, canCheck, onDone }) {
  const [busy, setBusy] = useState('')
  async function decide(s, ok) {
    setBusy(s.id)
    const { error } = await supabase.rpc('check_sheet', { p_id: s.id, p_ok: ok })
    if (error) alert(error.message)
    else { try { if (ok) await callAgent({ action: 'file' }) } catch { /* the timer files it within minutes */ } await onDone() }
    setBusy('')
  }
  if (!list.length) return <div className="card pay-none">Nothing to check. Fire, structural and other safety items will wait here.</div>
  return list.map(({ s, uses }) => (
    <div key={s.id} className="card pay-row"><div className="pay-body" style={{ borderTop: 0 }}>
      <div className="pay-who"><b>{[s.maker, s.title].filter(Boolean).join(' — ') || s.file_name}</b>
        <small>{s.safety ? 'Safety item' : 'The match needs a person’s eye'} · {s.source === 'web' ? 'found online' : s.source === 'inbox' ? 'came in by email' : 'from another job’s Handover'}</small></div>
      <ul className="ds-uses">{uses.slice(0, 6).map(u => <li key={u.id}>{jobs[u.project_id]}: {u.product}{u.cover_why ? <span> · {u.cover_why}</span> : null}</li>)}{uses.length > 6 && <li>and {uses.length - 6} more</li>}</ul>
      <div className="pay-form">
        <button className="btn" onClick={() => openSheet(s)}>Open the datasheet</button>
        {canCheck && <button className="btn btn-primary" disabled={!!busy} onClick={() => decide(s, true)}>{busy === s.id ? 'Filing…' : 'Right one, file it'}</button>}
        {canCheck && <button className="btn" disabled={!!busy} onClick={() => decide(s, false)}>Wrong one</button>}
        {!canCheck && <p className="pay-hint">Billy, Azim, Chris, Jim or an admin approves these.</p>}
      </div>
    </div></div>
  ))
}

function Emails({ list, jobs, isLead, from, onDone }) {
  const [open, setOpen] = useState(null)
  const [draft, setDraft] = useState({})
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  async function change(r, args) {
    setBusy(true); setMsg('')
    const { error } = await supabase.rpc('change_request', { p_id: r.id, ...args })
    if (error) setMsg(error.message); else { setDraft({}); await onDone() }
    setBusy(false)
  }
  async function preview(r) {
    setBusy(true); setMsg('')
    try { await callAgent({ action: 'preview', id: r.id }); setMsg('Sent to you only.') } catch (e) { setMsg(e.message) }
    setBusy(false)
  }
  const order = { held: 0, failed: 0, queued: 1, sent: 2, received: 3, stopped: 4 }
  if (!list.length) return <div className="card pay-none">No emails yet. They’re written when a datasheet can’t be found, or when a job is close to finishing.</div>
  return <>
    <p className="pay-hint">These go by themselves on working days{from && new Date(from) > new Date() ? `, from ${formatDate(from)}` : ''}, copying whoever runs the job plus Billy and Azim. Two reminders follow, a week apart, if nothing comes back.</p>
    {[...list].sort((a, b) => order[a.status] - order[b.status] || a.company.localeCompare(b.company)).map(r => {
      const [label, cls] = REQ[r.status], on = open === r.id, editable = isLead && ['queued', 'held', 'failed'].includes(r.status)
      const email = draft.email ?? r.to_email ?? '', body = draft.body ?? r.body ?? ''
      return (
        <div key={r.id} className="card pay-row">
          <button className="pay-top" aria-expanded={on} onClick={() => { setOpen(on ? null : r.id); setDraft({}); setMsg('') }}>
            <span className="pay-who"><b>{r.company}</b><small>{jobs[r.project_id]} · {(r.items || []).length} item{(r.items || []).length === 1 ? '' : 's'}</small></span>
            <span className="pay-amt"><span className={`pill ${cls}`}>{label}</span></span>
          </button>
          <div className="pay-dates"><span className="pay-due">{r.note || (r.status === 'queued' ? `Goes ${formatDate(r.send_on)}` : r.sent_at ? `Last sent ${formatDate(r.sent_at)}${r.times > 1 ? `, ${r.times} times` : ''}` : '')}</span></div>
          {on && <div className="pay-body">
            <div className="pay-form" style={{ marginTop: 0 }}>
              <label className="wide">To<input type="email" value={email} disabled={!editable} onChange={e => setDraft(x => ({ ...x, email: e.target.value }))} /></label>
              <label className="wide">Copied in<input value={(r.cc || []).join(', ')} disabled /></label>
              <label className="wide">Message<textarea className="ds-msg" rows={12} value={body} disabled={!editable} onChange={e => setDraft(x => ({ ...x, body: e.target.value }))} /></label>
              {editable && (draft.email != null || draft.body != null) && <button className="btn btn-primary" disabled={busy} onClick={() => change(r, { p_email: draft.email ?? null, p_body: draft.body ?? null })}>Save changes</button>}
              {editable && r.status !== 'queued' && <button className="btn btn-primary" disabled={busy || !email} onClick={() => change(r, { p_status: 'queued', p_email: email })}>Let it go</button>}
              {isLead && r.status === 'queued' && <button className="btn" disabled={busy} onClick={() => change(r, { p_status: 'held' })}>Hold</button>}
              {isLead && ['queued', 'held', 'sent', 'failed'].includes(r.status) && <button className="btn" disabled={busy} onClick={() => change(r, { p_status: 'stopped' })}>Don’t ask</button>}
              {isLead && r.status === 'stopped' && <button className="btn" disabled={busy} onClick={() => change(r, { p_status: 'held' })}>Bring back</button>}
              {isLead && <button className="btn" disabled={busy} onClick={() => preview(r)}>Send me a copy</button>}
              {msg && <p className="pay-hint" role="status">{msg}</p>}
            </div>
          </div>}
        </div>
      )
    })}
  </>
}

function Materials({ rows, sheets, jobs }) {
  const [q, setQ] = useState('')
  const [all, setAll] = useState(false)
  const list = rows.filter(r => (all || r.datasheet_status !== 'not_needed') && (!q || [r.maker, r.manufacturer, r.family, r.product, r.code, r.supplier].join(' ').toLowerCase().includes(q.toLowerCase())))
  const need = rows.filter(r => r.datasheet_status !== 'not_needed'), done = need.filter(r => r.datasheet_status === 'filed').length
  return <>
    <div className="pay-bar">
      <input value={q} onChange={e => setQ(e.target.value)} placeholder="Find a product or supplier" aria-label="Find a product or supplier" style={{ flex: '1 1 220px' }} />
      <label className="ds-all"><input type="checkbox" checked={all} onChange={e => setAll(e.target.checked)} /> Show items that need no sheet</label>
      <span className="pay-tot">{done} of {need.length} in the Handover</span>
    </div>
    {list.slice(0, 200).map(r => {
      const [label, cls] = MAT(r), s = sheets[r.sheet_id]
      return (
        <div key={r.id} className="card ds-mat">
          <div className="pay-who"><b>{[r.maker || r.manufacturer, r.product].filter(Boolean).join(' — ')}</b>
            <small>{jobs[r.project_id]} · {r.evidence_label || r.supplier}{s ? <> · <button className="pay-link" onClick={() => openSheet(s)}>{s.title || 'Datasheet'}</button></> : r.last_error && r.need === 'sheet' ? ` · ${r.last_error}` : ''}</small></div>
          <span className={`pill ${cls}`}>{label}</span>
        </div>
      )
    })}
    {list.length > 200 && <p className="pay-hint">Showing 200 of {list.length}. Search to narrow it down.</p>}
    {!list.length && <div className="card pay-none">Nothing matches.</div>}
    <p className="pay-hint">Materials come from delivery notes, invoices and Xero. Something missing? <Link to="/inbox">Add it in the Inbox</Link>, under Materials.</p>
  </>
}
