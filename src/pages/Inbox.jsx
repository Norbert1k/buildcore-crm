import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { DOCUMENT_TYPES } from '../lib/utils'
import { Spinner } from '../components/ui'

// Inbox — files your email automation saved to Google Drive, filed into the
// CRM by the `intake` function (every 5 minutes). Confident ones are filed
// automatically; the rest wait here with Claude's best guess, one tap to file.
// Google Drive itself is only ever read.

const FILERS = ['admin', 'project_manager', 'operations_manager', 'project_director', 'document_controller']
const SETTINGS_ROLES = ['admin', 'operations_manager', 'project_director']

const FOLDERS = [
  { v: '00-project-information|drawings', label: '01. Drawings', types: ['drawing'] },
  { v: '00-project-information|reports', label: '02. Surveys & Reports', types: ['survey_report'] },
  { v: '00-project-information|hs', label: '06. Health & Safety', types: ['rams'] },
  { v: '00-project-information|planning', label: '09. Planning', types: ['planning'] },
  { v: '00-project-information|meetings', label: '11. Meetings', types: ['meeting_minutes'] },
  { v: '00-project-information|csa', label: '03. CSA', types: [] },
  { v: '00-project-information|utilities', label: '10. Utilities', types: [] },
  { v: '01-project-order|', label: '01. Project Order', types: ['client_order'] },
  { v: '02-payment-application|', label: '02. Payment Application', types: ['our_payment_application'] },
  { v: '03-payment-notice|', label: '03. Payment Notice (Client)', types: ['client_payment_notice'] },
  { v: '04-variations|', label: '04. Variations', types: ['variation'] },
  { v: '06-project-programme|', label: '06. Project Programme', types: ['programme'] },
  { v: 'job:Orders & Deliveries|', label: '00. Orders & Deliveries', types: ['supplier_order'] },
  { v: 'job:RFIs|', label: '00. RFIs', types: ['rfi'] },
  // What a subcontractor sent us: into their own folders on the job
  { v: 'sub:payment-applications|', label: 'Subcontractor › 02. Payment Applications', types: ['subcontractor_application'] },
  { v: 'sub:variations|', label: 'Subcontractor › 03. Variations', types: [] },
]
const TYPE_LABEL = {
  drawing: 'Drawing', survey_report: 'Survey / report', rams: 'RAMS', planning: 'Planning', meeting_minutes: 'Minutes',
  our_payment_application: 'Our PA', client_payment_notice: 'Payment notice', variation: 'Variation', programme: 'Programme',
  rfi: 'RFI', subcontractor_quote: 'Subcontractor quote', supplier_quote: 'Supplier quote', insurance: 'Insurance',
  certificate: 'Certificate', accreditation: 'Accreditation', invoice: 'Invoice', other: 'Other',
  client_order: 'Client order / contract', subcontractor_application: 'Subcontractor application', supplier_order: 'Order / delivery note',
  product_datasheet: 'Datasheet', om_manual: 'O&M manual', warranty: 'Warranty', test_certificate: 'Test certificate', as_built_drawing: 'As-built drawing',
}
const HANDOVER_TYPES = ['product_datasheet', 'om_manual', 'warranty', 'test_certificate', 'as_built_drawing']
const targetForType = t => HANDOVER_TYPES.includes(t) ? 'handover' : (t === 'subcontractor_quote' || t === 'supplier_quote') ? 'quote'
  : (t === 'insurance' || t === 'certificate' || t === 'accreditation') ? 'compliance' : 'project_doc'

const fmtWhen = iso => {
  if (!iso) return ''
  const d = new Date(iso), mins = (Date.now() - d.getTime()) / 60000
  if (mins < 1) return 'just now'
  if (mins < 60) return `${Math.round(mins)} min ago`
  if (mins < 1440) return `${Math.round(mins / 60)} h ago`
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
}
const driveFolderId = s => {
  const m = String(s || '').match(/folders\/([\w-]{10,})/) || String(s || '').match(/[?&]id=([\w-]{10,})/)
  return m ? m[1] : String(s || '').trim()
}

async function call(body) {
  const { data, error } = await supabase.functions.invoke('intake', { body })
  if (error) {
    let msg = error.message
    try { msg = (await error.context?.json())?.error || msg } catch { /* keep */ }
    throw new Error(msg)
  }
  if (data?.error) throw new Error(data.error)
  return data
}

export default function Inbox() {
  const { profile } = useAuth()
  const canFile = FILERS.includes(profile?.role)
  const canSet = SETTINGS_ROLES.includes(profile?.role)
  // Back from the Xero sign-in (?xero=ok|error&msg=…)
  const [xeroBack] = useState(() => {
    const q = new URLSearchParams(window.location.search)
    return q.get('xero') ? { success: q.get('xero') === 'ok', message: q.get('msg') || '' } : null
  })
  const [tab, setTab] = useState(xeroBack ? 'materials' : 'check')
  useEffect(() => {
    if (!xeroBack) return
    window.history.replaceState(null, '', window.location.pathname)
    // Opened as the sign-in window: tell the CRM page that opened it, then close
    try {
      if (window.opener && window.opener !== window) {
        window.opener.postMessage({ source: 'xero-oauth-callback', ...xeroBack }, window.location.origin)
        window.close()
      }
    } catch { /* stay open and show it here */ }
  }, [xeroBack])
  const [items, setItems] = useState(null)
  const [settings, setSettings] = useState(null)
  const [missing, setMissing] = useState(false)
  const [lists, setLists] = useState({ projects: [], subs: [], sups: [], reqs: [] })
  const [running, setRunning] = useState(false)
  const [msg, setMsg] = useState('')

  async function load() {
    const [it, st] = await Promise.all([
      supabase.from('intake_items').select('*').order('created_at', { ascending: false }).limit(400),
      supabase.from('intake_settings').select('*').eq('id', 1).maybeSingle(),
    ])
    if (it.error && /intake_items/.test(it.error.message)) { setMissing(true); setItems([]); return }
    setItems(it.data || [])
    setSettings(st.data || null)
  }
  useEffect(() => {
    load()
    Promise.all([
      supabase.from('projects').select('id, project_ref, project_name, status').neq('status', 'cancelled'),
      supabase.from('subcontractors').select('id, company_name, trade').order('company_name'),
      supabase.from('suppliers').select('id, company_name').order('company_name'),
      supabase.from('tasks').select('id, project_id, title, status').eq('is_quote', true).neq('status', 'closed'),
    ]).then(([p, s, u, r]) => setLists({
      projects: (p.data || []).sort((a, b) => String(b.project_ref || '').localeCompare(String(a.project_ref || ''))),
      subs: s.data || [], sups: u.data || [], reqs: r.data || [],
    }))
    const t = setInterval(load, 30000)
    return () => clearInterval(t)
  }, [])

  const groups = useMemo(() => {
    const g = { check: [], filed: [], other: [], pending: [] }
    for (const i of items || []) {
      if (i.status === 'to_check') g.check.push(i)
      else if (i.status === 'filed') g.filed.push(i)
      else if (i.status === 'pending' || i.status === 'error') g.pending.push(i)
      else g.other.push(i)
    }
    return g
  }, [items])

  async function runNow() {
    setRunning(true); setMsg('')
    try { const r = await call({ action: 'run' }); setMsg(r.note || 'Checked') } catch (e) { setMsg(e.message) }
    setRunning(false); load()
  }

  if (missing) return (
    <div className="ib">
      <h1 className="ib-h">Inbox</h1>
      <div className="ib-empty">The Inbox isn't set up yet — run <b>supabase-sql/040_intake.sql</b> and deploy the <b>intake</b> function (see docs/INBOX_SETUP.md).</div>
    </div>
  )

  const mode = !settings?.drive_folder_id ? { t: 'Not connected', c: 'ib-chip-grey' }
    : !settings.enabled ? { t: 'Off', c: 'ib-chip-grey' }
    : settings.trial ? { t: 'Trial — suggests only', c: 'ib-chip-amber' }
    : { t: 'On — filing automatically', c: 'ib-chip-green' }

  return (
    <div className="ib">
      <div className="ib-top">
        <div>
          <h1 className="ib-h">Inbox</h1>
          <div className="ib-sub">Files from your email folder in Google Drive. Sure ones are filed for you; the rest wait here.</div>
        </div>
        <div className="ib-top-r">
          <span className={'ib-chip ' + mode.c}>{mode.t}</span>
          {canFile && settings?.drive_folder_id && <button className="btn btn-sm" onClick={runNow} disabled={running}>{running ? 'Checking…' : 'Check now'}</button>}
        </div>
      </div>
      {(msg || settings?.last_run_at) && (
        <div className="ib-run">{msg || <>Last check {fmtWhen(settings.last_run_at)} · {settings.last_run_note}</>}</div>
      )}

      <div className="ib-tabs" role="tablist">
        {[['check', 'To check', groups.check.length], ['filed', 'Filed', groups.filed.length],
          ['other', 'Ignored & duplicates', groups.other.length], ['pending', 'Waiting', groups.pending.length], ['materials', 'Materials', null],
          ...(canSet ? [['settings', 'Settings', null]] : [])].map(([k, l, n]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={'ib-tab' + (tab === k ? ' on' : '')} onClick={() => setTab(k)}>
            {l}{n ? <span className="ib-n">{n}</span> : null}
          </button>
        ))}
      </div>

      {items === null ? <div className="tab-loading"><Spinner /></div> : (
        <>
          {tab === 'check' && (groups.check.length
            ? groups.check.map(i => <CheckCard key={i.id} item={i} lists={lists} canFile={canFile} onDone={load} />)
            : <div className="ib-empty">Nothing to check.</div>)}
          {tab === 'filed' && (groups.filed.length
            ? <div className="ib-list">{groups.filed.slice(0, 150).map(i => <FiledRow key={i.id} item={i} />)}</div>
            : <div className="ib-empty">Nothing filed yet.</div>)}
          {tab === 'other' && (groups.other.length
            ? <div className="ib-list">{groups.other.slice(0, 150).map(i => <OtherRow key={i.id} item={i} canFile={canFile} onDone={load} />)}</div>
            : <div className="ib-empty">Nothing here.</div>)}
          {tab === 'pending' && (groups.pending.length
            ? <div className="ib-list">{groups.pending.map(i => (
                <div key={i.id} className="ib-row"><div className="ib-row-main"><div className="ib-fn">{i.file_name}</div>
                  <div className="ib-meta">{i.status === 'error' ? `Retrying — ${i.last_error || ''}` : 'Waiting to be read'} · {fmtWhen(i.created_at)}</div></div></div>))}</div>
            : <div className="ib-empty">Nothing waiting.</div>)}
          {tab === 'materials' && <Materials projects={lists.projects} canFile={canFile} isAdmin={profile?.role === 'admin'} xeroBack={xeroBack} />}
          {tab === 'settings' && canSet && <Settings settings={settings} onSaved={load} projects={lists.projects} />}
        </>
      )}
    </div>
  )
}

function useOpen(item) {
  return async () => {
    const w = window.open('', '_blank')
    try { const { url } = await call({ action: 'url', item_id: item.id }); if (w && url) w.location.href = url; else w?.close() }
    catch (e) { w?.close(); alert(e.message) }
  }
}

function CheckCard({ item, lists, canFile, onDone }) {
  const g = item.guess || {}
  const plan = g._plan || null
  const open = useOpen(item)
  const [target, setTarget] = useState(plan?.target === 'sub_file' ? 'project_doc' : plan?.target || targetForType(g.doc_type))
  const [projectId, setProjectId] = useState(plan?.project_id || g.project_id || '')
  const firstFolder = FOLDERS.find(f => f.types.includes(g.doc_type))?.v || FOLDERS[0].v
  const jobFolder = plan?.new_folder && FOLDERS.find(f => f.v === `job:${plan.new_folder.name}|`)?.v
  const planBase = plan && (plan.target === 'sub_file' ? `sub:${plan.area}|` : jobFolder ? jobFolder : FOLDERS.find(f => f.v.startsWith(plan.folder_key + '|') && f.types.includes(g.doc_type))?.v)
  const [folder, setFolder] = useState(plan ? (!jobFolder && plan.target !== 'sub_file' && FOLDERS.some(f => f.v === `${plan.folder_key}|${plan.subfolder_key || ''}`) ? `${plan.folder_key}|${plan.subfolder_key || ''}` : (planBase || firstFolder)) : firstFolder)
  const [company, setCompany] = useState((jobFolder ? plan.new_folder.sub : null) || (g.doc_type === 'rfi' ? '' : g.vendor?.name) || '')
  const [building, setBuilding] = useState('')
  const [buildings, setBuildings] = useState([])
  // Sub-folders inside the chosen section (e.g. 01. Drawings › 14. CIAO …)
  const [subTree, setSubTree] = useState([])
  const [subPick, setSubPick] = useState(plan?.new_folder && !jobFolder ? 'new' : (plan?.subfolder_key || ''))
  const [newSub, setNewSub] = useState((!jobFolder && plan?.new_folder?.name) || '')
  const [newSubParent] = useState(plan?.new_folder?.parent_key || null)
  const [subId, setSubId] = useState(plan?.subcontractor_id || (g.vendor?.kind === 'subcontractor' ? g.vendor.id : '') || '')
  const [vendor, setVendor] = useState(
    plan?.subcontractor_id ? 's:' + plan.subcontractor_id : plan?.supplier_id ? 'u:' + plan.supplier_id
      : g.vendor?.id ? (g.vendor.kind === 'supplier' ? 'u:' : 's:') + g.vendor.id : '')
  const [docType, setDocType] = useState(plan?.document_type || g.compliance?.document_type || 'public_liability')
  const [expiry, setExpiry] = useState(g.compliance?.expiry_date || '')
  const [reqId, setReqId] = useState(plan?.task_id || g.quote?.request_id || '')
  const [newTitle, setNewTitle] = useState(g.quote?.trade || '')
  const [amount, setAmount] = useState(g.quote?.amount != null ? String(g.quote.amount) : '')
  const [busy, setBusy] = useState(false)
  const [companyCat, setCompanyCat] = useState(plan?.category || (g.doc_type === 'insurance' ? 'insurance' : 'certifications'))

  // Jobs with a folder per building (PAs / notices)
  const [fk] = folder.split('|')
  useEffect(() => {
    setBuildings([]); setBuilding('')
    if (target !== 'project_doc' || !projectId || !['02-payment-application', '03-payment-notice'].includes(fk)) return
    supabase.from('project_doc_folders').select('folder_key, label').eq('project_id', projectId).eq('parent_key', fk)
      .then(({ data }) => setBuildings(data || []))
  }, [target, projectId, fk])

  // Load the section's sub-folders for this job
  const [fk0, baseSub0] = folder.split('|')
  const baseSub = /^(job|sub):/.test(fk0) ? '' : (baseSub0 || (fk0 === '01-project-order' ? fk0 : ''))
  useEffect(() => {
    setSubTree([])
    if (target !== 'project_doc' || !projectId || !baseSub) return
    supabase.from('project_doc_folders').select('folder_key, parent_key, label').eq('project_id', projectId).then(({ data }) => {
      const out = []
      const walk = (parent, prefix, depth) => {
        if (depth > 4) return
        ;(data || []).filter(f => f.parent_key === parent)
          .sort((a, b) => String(a.label).localeCompare(String(b.label), undefined, { numeric: true }))
          .forEach(f => { out.push({ key: f.folder_key, path: prefix ? prefix + ' / ' + f.label : f.label, depth }); walk(f.folder_key, prefix ? prefix + ' / ' + f.label : f.label, depth + 1) })
      }
      walk(baseSub, '', 0)
      setSubTree(out)
    })
  }, [target, projectId, baseSub])

  const reqs = lists.reqs.filter(r => r.project_id === projectId)
  const project = lists.projects.find(p => p.id === projectId)

  async function file() {
    let decision
    if (target === 'handover') {
      decision = { target, project_id: projectId, material_id: plan?.material_id || null }
    } else if (target === 'project_doc' && folder.startsWith('sub:')) {
      decision = { target: 'sub_file', project_id: projectId, subcontractor_id: subId, area: folder.slice(4, -1) }
    } else if (target === 'project_doc' && folder.startsWith('job:')) {
      const name = folder.slice(4, -1)
      decision = { target, project_id: projectId, folder_key: '00-project-information', subfolder_key: null,
        new_folder: { parent_key: '00-project-information', name, ...(name !== 'RFIs' && company.trim() ? { sub: company.trim(), firm: true } : {}) } }
    } else if (target === 'project_doc') {
      const [folder_key, sub] = folder.split('|')
      decision = { target, project_id: projectId, folder_key, subfolder_key: building || (subPick && subPick !== 'new' ? subPick : sub) || null }
      if (subPick === 'new' && newSub.trim()) {
        const parentOk = newSubParent && (newSubParent === sub || subTree.some(t => t.key === newSubParent))
        decision.new_folder = { parent_key: parentOk ? newSubParent : sub, name: newSub.trim() }
      }
    } else if (target === 'compliance') {
      decision = { target, subcontractor_id: subId, document_type: docType, expiry_date: expiry || null }
    } else if (target === 'company_doc') {
      decision = { target, category: companyCat }
    } else {
      const [k, id] = vendor.split(':')
      decision = { target, project_id: projectId, task_id: reqId && reqId !== 'new' ? reqId : null,
        new_request_title: reqId === 'new' ? newTitle : null,
        subcontractor_id: k === 's' ? id : null, supplier_id: k === 'u' ? id : null,
        vendor_name: g.vendor?.name || null, amount: amount === '' ? null : Number(String(amount).replace(/[£,\s]/g, '')) }
    }
    setBusy(true)
    try { await call({ action: 'file', item_id: item.id, decision }); onDone() }
    catch (e) { alert('Couldn’t file: ' + e.message) }
    setBusy(false)
  }
  async function act(action) {
    setBusy(true)
    try { await call({ action, item_id: item.id }); onDone() } catch (e) { alert(e.message) }
    setBusy(false)
  }

  const ready = target === 'handover' ? !!projectId : target === 'project_doc' ? !!projectId && (!buildings.length || !!building) && (!folder.startsWith('sub:') || !!subId)
    : target === 'compliance' ? !!subId && !!docType
    : target === 'company_doc' ? !!companyCat
    : !!projectId && !!vendor && (reqId === 'new' ? !!newTitle.trim() : !!reqId)

  return (
    <div className="ib-card">
      <div className="ib-card-h">
        <button className="ib-fn ib-link" onClick={open} disabled={!item.staged_path} title="Open the file">{item.file_name}</button>
        {g.doc_type && <span className="ib-chip ib-chip-grey">{TYPE_LABEL[g.doc_type] || g.doc_type}</span>}
      </div>
      {item.summary && <div className="ib-sum">{item.summary}</div>}
      {plan?.path_label && <div className="ib-meta">Suggested: <b>{plan.path_label}</b></div>}
      <div className="ib-meta">
        <span className={item.reason?.startsWith('Trial') ? 'ib-ok' : 'ib-why'}>{item.reason}</span>
        {item.source_path ? <> · {item.source_path}</> : null} · {fmtWhen(item.source_created_at || item.created_at)}
      </div>

      {canFile && (
        <div className="ib-form">
          <select value={target} onChange={e => setTarget(e.target.value)} aria-label="Where it goes">
            <option value="project_doc">Job documents</option>
            <option value="quote">Quote for a job</option>
            <option value="compliance">Subcontractor compliance</option>
            <option value="handover">Job handover (H&S File / O&M)</option>
            <option value="company_doc">Company Docs (CCG's own)</option>
          </select>

          {target !== 'compliance' && target !== 'company_doc' && (
            <select value={projectId} onChange={e => { setProjectId(e.target.value); setReqId('') }} aria-label="Job">
              <option value="">Job…</option>
              {lists.projects.map(p => <option key={p.id} value={p.id}>{p.project_ref ? p.project_ref + ' · ' : ''}{p.project_name}</option>)}
            </select>
          )}

          {target === 'project_doc' && (
            <>
              <select value={folder} onChange={e => setFolder(e.target.value)} aria-label="Folder">
                {FOLDERS.map(f => <option key={f.v} value={f.v}>{f.label}</option>)}
              </select>
              {subTree.length > 0 || subPick === 'new' ? (
                <select value={subPick} onChange={e => setSubPick(e.target.value)} aria-label="Sub-folder">
                  <option value="">(main folder)</option>
                  {subTree.map(t => <option key={t.key} value={t.key}>{'\u00a0\u00a0'.repeat(t.depth)}{t.path.split(' / ').pop()}</option>)}
                  <option value="new">+ New sub-folder…</option>
                </select>
              ) : baseSub ? (
                <select value={subPick} onChange={e => setSubPick(e.target.value)} aria-label="Sub-folder">
                  <option value="">(main folder)</option>
                  <option value="new">+ New sub-folder…</option>
                </select>
              ) : null}
              {folder.startsWith('sub:') && (
                <select value={subId} onChange={e => setSubId(e.target.value)} aria-label="Subcontractor">
                  <option value="">Subcontractor…</option>
                  {lists.subs.map(s => <option key={s.id} value={s.id}>{s.company_name}</option>)}
                </select>
              )}
              {folder === 'job:Orders & Deliveries|' && <input value={company} onChange={e => setCompany(e.target.value)} placeholder="Company (its own folder)" />}
              {subPick === 'new' && <input value={newSub} onChange={e => setNewSub(e.target.value)} placeholder="e.g. KSA – Structural (number added for you)" />}
              {buildings.length > 0 && (
                <select value={building} onChange={e => setBuilding(e.target.value)} aria-label="Building">
                  <option value="">Building…</option>
                  {buildings.map(b => <option key={b.folder_key} value={b.folder_key}>{b.label}</option>)}
                </select>
              )}
            </>
          )}

          {target === 'compliance' && (
            <>
              <select value={subId} onChange={e => setSubId(e.target.value)} aria-label="Subcontractor">
                <option value="">Subcontractor…</option>
                {lists.subs.map(s => <option key={s.id} value={s.id}>{s.company_name}</option>)}
              </select>
              <select value={docType} onChange={e => setDocType(e.target.value)} aria-label="Document type">
                {Object.entries(DOCUMENT_TYPES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
              <label className="ib-inl">Expires <input type="date" value={expiry} onChange={e => setExpiry(e.target.value)} /></label>
            </>
          )}

          {target === 'company_doc' && (
            <select value={companyCat} onChange={e => setCompanyCat(e.target.value)} aria-label="Company Docs folder">
              <option value="insurance">Insurance</option>
              <option value="certifications">Certifications</option>
              <option value="policies">Policies</option>
              <option value="other">Other Documents</option>
            </select>
          )}

          {target === 'quote' && (
            <>
              <select value={reqId} onChange={e => setReqId(e.target.value)} aria-label="Quote request" disabled={!projectId}>
                <option value="">Quote request…</option>
                {reqs.map(r => <option key={r.id} value={r.id}>{r.title}</option>)}
                <option value="new">+ New request…</option>
              </select>
              {reqId === 'new' && <input value={newTitle} onChange={e => setNewTitle(e.target.value)} placeholder="What's being priced, e.g. Groundworks" />}
              <select value={vendor} onChange={e => setVendor(e.target.value)} aria-label="From">
                <option value="">From…</option>
                <optgroup label="Subcontractors">{lists.subs.map(s => <option key={s.id} value={'s:' + s.id}>{s.company_name}</option>)}</optgroup>
                <optgroup label="Suppliers">{lists.sups.map(s => <option key={s.id} value={'u:' + s.id}>{s.company_name}</option>)}</optgroup>
              </select>
              <label className="ib-inl">£ net <input inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} style={{ width: 110 }} /></label>
            </>
          )}

          <div className="ib-actions">
            <button className="btn btn-sm btn-primary" disabled={!ready || busy} onClick={file}>
              {busy ? 'Filing…' : g.doc_type === 'subcontractor_application' ? 'Checked — file it' : target === 'project_doc' && project ? `File to ${project.project_name}` : 'File'}
            </button>
            <button className="btn btn-sm" disabled={busy} onClick={() => act('ignore')}>Ignore</button>
            {(item.last_error || !item.staged_path) && <button className="btn btn-sm" disabled={busy} onClick={() => act('retry')}>Read again</button>}
          </div>
          {g.vendor?.name && !vendor && target !== 'project_doc' && (
            <div className="ib-meta">Sender on the file: “{g.vendor.name}” — add them in Subcontractors / Suppliers first if they're new.</div>
          )}
        </div>
      )}
    </div>
  )
}

function linkFor(f) {
  if (!f) return null
  if (f.task_id) return `/tasks/${f.task_id}`
  if (f.target === 'compliance' && f.subcontractor_id) return `/subcontractors/${f.subcontractor_id}`
  if (f.target === 'company_doc') return '/company-documents'
  if (f.target === 'sub_file' && f.project_id) return `/projects/${f.project_id}?tab=subcontractors`
  if (f.project_id) return `/projects/${f.project_id}?tab=documents`
  return null
}

function FiledRow({ item }) {
  const f = item.filed_to || {}
  const to = linkFor(f)
  return (
    <div className="ib-row">
      <div className="ib-row-main">
        <div className="ib-fn">{item.file_name}</div>
        <div className="ib-meta">→ {to ? <Link to={to}>{f.label || 'Open'}</Link> : (f.label || '—')} · {item.filed_by ? 'by hand' : 'automatically'} · {fmtWhen(item.filed_at)}</div>
      </div>
      {item.doc_type && <span className="ib-chip ib-chip-grey">{TYPE_LABEL[item.doc_type] || item.doc_type}</span>}
    </div>
  )
}

function OtherRow({ item, canFile, onDone }) {
  const [busy, setBusy] = useState(false)
  async function back() {
    setBusy(true)
    try { await call({ action: 'retry', item_id: item.id }); onDone() } catch (e) { alert(e.message) }
    setBusy(false)
  }
  const to = linkFor(item.filed_to)
  return (
    <div className="ib-row">
      <div className="ib-row-main">
        <div className="ib-fn">{item.file_name}</div>
        <div className="ib-meta">{item.status === 'duplicate' ? 'Duplicate' : 'Ignored'} — {item.reason}
          {to && <> · <Link to={to}>{item.filed_to.label || 'see original'}</Link></>} · {fmtWhen(item.updated_at)}</div>
      </div>
      {canFile && item.status !== 'duplicate' && <button className="btn btn-sm" disabled={busy} onClick={back}>Read again</button>}
    </div>
  )
}

function Settings({ settings, onSaved, projects = [] }) {
  const [map, setMap] = useState(() => ({ ...(settings?.folder_map || {}) }))
  const [driveFolders, setDriveFolders] = useState(null)
  const [loadingFolders, setLoadingFolders] = useState(false)
  async function loadFolders() {
    setLoadingFolders(true)
    try {
      const { folders } = await call({ action: 'folders' })
      setDriveFolders(folders)
      setMap(m => { const n = { ...m }; for (const f of folders) if (!(f.name in n) && f.suggestion) n[f.name] = f.suggestion; return n })
    } catch (e) { alert(e.message) }
    setLoadingFolders(false)
  }
  const [f, setF] = useState(() => ({
    folder: settings?.drive_folder_id || '', enabled: !!settings?.enabled, trial: settings?.trial !== false,
    threshold: Math.round((Number(settings?.auto_threshold) || 0.85) * 100),
    start: (settings?.start_from || new Date().toISOString()).slice(0, 10),
  }))
  const [saving, setSaving] = useState(false)
  const set = (k, v) => setF(x => ({ ...x, [k]: v }))
  async function save() {
    setSaving(true)
    const { data, error } = await supabase.from('intake_settings').update({
      drive_folder_id: driveFolderId(f.folder) || null, enabled: f.enabled, trial: f.trial,
      auto_threshold: Math.min(0.99, Math.max(0.5, Number(f.threshold) / 100 || 0.85)),
      start_from: new Date(f.start + 'T00:00:00Z').toISOString(), updated_at: new Date().toISOString(),
      folder_map: Object.fromEntries(Object.entries(map).filter(([, v]) => v)),
    }).eq('id', 1).select('id')
    setSaving(false)
    if (error || !data?.length) { alert('Couldn’t save' + (error ? ': ' + error.message : ' — you don’t have permission.')); return }
    onSaved()
  }
  return (
    <div className="ib-card ib-settings">
      <label>Google Drive folder (link or ID)
        <input value={f.folder} onChange={e => set('folder', e.target.value)} placeholder="https://drive.google.com/drive/folders/…" />
      </label>
      <div className="ib-hint">The folder your email automation saves attachments into. Share it (Viewer) with the service-account email from setup — the CRM can only read it.</div>
      <label className="ib-check"><input type="checkbox" checked={f.enabled} onChange={e => set('enabled', e.target.checked)} /> Check the folder every 5 minutes</label>
      <label className="ib-check"><input type="checkbox" checked={f.trial} onChange={e => set('trial', e.target.checked)} /> Trial — suggest only; nothing is filed until someone presses File</label>
      <label>Only files saved on or after
        <input type="date" value={f.start} onChange={e => set('start', e.target.value)} />
      </label>
      <label>File automatically when Claude is at least … sure
        <span className="ib-inl"><input type="number" min="50" max="99" value={f.threshold} onChange={e => set('threshold', e.target.value)} style={{ width: 70 }} /> %</span>
      </label>
      <div className="ib-hint">Lower = more filed automatically, more mistakes. 85% is a good start.</div>
      <div className="ib-maph">
        <b>Drive job folders → CRM jobs</b>
        <button className="btn btn-sm" onClick={loadFolders} disabled={loadingFolders || !settings?.drive_folder_id}>{loadingFolders ? 'Loading…' : driveFolders ? 'Reload' : 'Load from Drive'}</button>
      </div>
      <div className="ib-hint">The job a file's Drive folder belongs to is the strongest clue. Anything the file itself contradicts (another job's address or ref) waits in To check. "Skip" = never file from that folder.</div>
      {(driveFolders || Object.keys(map).map(name => ({ name }))).map(df => (
        <div key={df.name} className="ib-maprow">
          <span className="ib-mapname">{df.name}</span>
          <select value={map[df.name] || ''} onChange={e => setMap(m => ({ ...m, [df.name]: e.target.value }))}>
            <option value="">Let Claude decide</option>
            <option value="skip">Skip — not a job</option>
            <option value="auto">Read — Claude decides</option>
            {projects.map(p => <option key={p.id} value={p.id}>{p.project_ref ? p.project_ref + ' · ' : ''}{p.project_name}</option>)}
          </select>
        </div>
      ))}
      <div><button className="btn btn-primary btn-sm" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save'}</button></div>
    </div>
  )
}

// ─── Materials bought per job → datasheets for the O&M ─────────────────────
// Read from the invoices, delivery notes and order confirmations that came in
// by email. Datasheets go into a job's Handover only for products bought for
// that job; the CRM looks up missing ones each morning (each find waits in
// To check for approval).
// Xero, read-only: the robot reads the supplier invoice attached to each bill
// to see what was bought for which job. Nothing is written to Xero.
function XeroLink({ isAdmin, canFile, onRead, back }) {
  const [st, setSt] = useState(null)
  const [busy, setBusy] = useState('')
  const backMsg = b => b.success ? 'Connected — bills are read within the hour, or press Read bills now.' : (b.message || 'Xero didn’t connect.')
  const [msg, setMsg] = useState(() => back ? backMsg(back) : '')
  async function load() { try { setSt(await call({ action: 'xero_status' })) } catch (e) { setSt({ error: e.message }) } }
  useEffect(() => {
    load()
    const onMsg = e => { if (e.origin === window.location.origin && e?.data?.source === 'xero-oauth-callback') { setMsg(backMsg(e.data)); setBusy(''); load() } }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [])
  async function connect() {
    // Open the window first (phones block pop-ups opened after a wait), then send it to Xero
    const w = window.open('', 'xero-connect', 'width=620,height=760')
    setBusy('connect'); setMsg('')
    try {
      const { data, error } = await supabase.functions.invoke('xero-oauth-start', { body: { return_to: window.location.origin + '/inbox' } })
      if (error || !data?.url) throw new Error(data?.error || error?.message || 'Couldn’t start')
      if (w) w.location.href = data.url; else window.location.href = data.url
    } catch (e) { if (w) w.close(); setMsg(e.message); setBusy('') }
  }
  async function readNow() {
    setBusy('read'); setMsg('')
    try { const r = await call({ action: 'xero' }); setMsg(r.note || '') } catch (e) { setMsg(e.message) }
    setBusy(''); load(); onRead?.()
  }
  const r = st?.reads || {}
  const done = (r.read || 0) + (r.no_job || 0) + (r.no_products || 0)
  return (
    <div className="ib-xero">
      <div className="ib-maph" style={{ marginTop: 0, paddingTop: 0, borderTop: 'none' }}>
        <b>Xero bills <span className="ib-meta">· read-only</span></b>
        <span className="ib-xero-btns">
          {st?.connected && canFile && <button className="btn btn-sm" onClick={readNow} disabled={!!busy}>{busy === 'read' ? 'Reading…' : 'Read bills now'}</button>}
          {isAdmin && st && !st.error && (!st.connected || !st.attachments) && <button className="btn btn-sm btn-primary" onClick={connect} disabled={!!busy}>{busy === 'connect' ? 'Waiting for Xero…' : st.connected ? 'Reconnect Xero' : 'Connect Xero'}</button>}
        </span>
      </div>
      <div className="ib-hint" style={{ marginTop: 4 }}>
        {st === null ? 'Checking…'
          : st.error ? st.error
          : st.connected ? <>Connected to {st.tenant}. Every hour the CRM reads the supplier invoices attached to new bills to see what each job bought — {done} read, {r.read || 0} matched to a job{r.skipped ? `, ${r.skipped} skipped (labour, hire, fuel…)` : ''}.{st.last_sync?.started_at ? ` Last Xero check ${fmtWhen(st.last_sync.started_at)}.` : ''}</>
          : isAdmin ? 'Not connected. Connect once with your Xero login — the CRM can only read bills and the invoices attached to them, never change anything.'
          : 'Not connected — an admin connects it once.'}
        {msg ? ' ' + msg : ''}
      </div>
    </div>
  )
}

const DS = { needed: ['Needed', 'ib-chip-amber'], found: ['Found — check it', 'ib-chip-amber'], filed: ['In the O&M', 'ib-chip-green'], not_found: ['Not found online', 'ib-chip-grey'], not_needed: ['Not needed', 'ib-chip-grey'] }
function Materials({ projects, canFile, isAdmin, xeroBack }) {
  const [rows, setRows] = useState(null)
  const [job, setJob] = useState('')
  const [form, setForm] = useState({ manufacturer: '', product: '' })
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  async function load() {
    const { data, error } = await supabase.from('job_materials').select('*').order('created_at', { ascending: false }).limit(500)
    setRows(error ? [] : data || [])
  }
  useEffect(() => { load() }, [])
  const name = id => projects.find(p => p.id === id)?.project_name || 'Job'
  const list = (rows || []).filter(r => !job || r.project_id === job)
  async function add() {
    if (!job || !form.product.trim()) return
    const key = [form.manufacturer, form.product].join(' ').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(w => w.length > 1).sort().join(' ')
    const { error } = await supabase.from('job_materials').insert({ project_id: job, norm_key: key, manufacturer: form.manufacturer.trim() || null, product: form.product.trim(), source: 'manual', purchased: true, evidence_label: 'Added by hand' })
    if (error) { alert(error.message); return }
    setForm({ manufacturer: '', product: '' }); load()
  }
  async function notNeeded(r) { await supabase.from('job_materials').update({ datasheet_status: 'not_needed' }).eq('id', r.id); load() }
  async function findNow() {
    setBusy(true); setMsg('')
    try { const r = await call({ action: 'datasheets' }); setMsg(`Looked up ${r.checked} · found ${r.found} — see To check`) } catch (e) { setMsg(e.message) }
    setBusy(false); load()
  }
  return (
    <div className="ib-card">
      <XeroLink isAdmin={isAdmin} canFile={canFile} onRead={load} back={xeroBack} />
      <div className="ib-maph">
        <b>Materials bought → datasheets</b>
        {canFile && <button className="btn btn-sm" onClick={findNow} disabled={busy}>{busy ? 'Looking up…' : 'Find datasheets now'}</button>}
      </div>
      <div className="ib-hint" style={{ marginTop: 4 }}>From the invoices, delivery notes and orders that came in by email, and the supplier invoices on Xero bills. Only datasheets for these go into a job's O&M.{msg ? ' ' + msg : ''}</div>
      <div className="ib-form" style={{ borderTop: 'none', paddingTop: 0 }}>
        <select value={job} onChange={e => setJob(e.target.value)} aria-label="Job">
          <option value="">All jobs</option>
          {projects.map(p => <option key={p.id} value={p.id}>{p.project_ref ? p.project_ref + ' · ' : ''}{p.project_name}</option>)}
        </select>
        {canFile && job && <>
          <input value={form.manufacturer} onChange={e => setForm(f => ({ ...f, manufacturer: e.target.value }))} placeholder="Manufacturer" />
          <input value={form.product} onChange={e => setForm(f => ({ ...f, product: e.target.value }))} placeholder="Product bought, e.g. Kooltherm K118 62.5mm" />
          <button className="btn btn-sm" onClick={add} disabled={!form.product.trim()}>Add</button>
        </>}
      </div>
      {rows === null ? <div className="tab-loading"><Spinner /></div> : !list.length ? <div className="ib-empty">Nothing recorded yet — items appear as invoices, delivery notes and Xero bills come in.</div> : (
        <div className="ib-list" style={{ marginTop: 10 }}>
          {list.map(r => (
            <div key={r.id} className="ib-row">
              <div className="ib-row-main">
                <div className="ib-fn">{[r.manufacturer, r.product].filter(Boolean).join(' — ')}{r.qty ? <span className="ib-meta"> · {r.qty}</span> : null}</div>
                <div className="ib-meta">{name(r.project_id)} · {r.evidence_label || r.supplier || r.source}{r.datasheet_status === 'not_found' && r.last_error ? ' · ' + r.last_error : ''}</div>
              </div>
              <span className={'ib-chip ' + (DS[r.datasheet_status] || DS.needed)[1]}>{(DS[r.datasheet_status] || DS.needed)[0]}</span>
              {canFile && ['needed', 'not_found'].includes(r.datasheet_status) && <button className="na-link" onClick={() => notNeeded(r)}>Not needed</button>}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
