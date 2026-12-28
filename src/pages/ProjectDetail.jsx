import { Fragment, useEffect, useRef, useState, lazy, Suspense } from 'react'
import { useParams, useNavigate, useSearchParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { fetchAll } from '../lib/fetchAll'
import { PROJECT_STATUSES, formatDate, formatMoney, parseMoney } from '../lib/utils'
import { Avatar, Pill, Spinner, IconPlus, IconEdit, IconTrash, IconChevron, ConfirmDialog, Modal, Field } from '../components/ui'
import { useAuth } from '../lib/auth'
import { useNav } from '../lib/access'
import ProjectModal from '../components/ProjectModal'
import EAModal from '../components/EAModal'
import FilingRecord from '../components/FilingRecord'
import { ContactPicker, loadEAContacts, peopleFor } from '../components/EAContacts'
// Tabs load when first opened, not with the page (the project page used to
// download every tab and editor up front).
const ProjectDocumentation = lazy(() => import('../components/ProjectDocumentation'))
const CaseStudyUploads = lazy(() => import('../components/CaseStudyUploads'))
const FitOutHandover = lazy(() => import('../components/FitOutHandover'))
const HandoverFile = lazy(() => import('../components/HandoverFile'))
// Drawings: a plain link to the job in the Design portal (the in-CRM register is retired)
const DesignLink = lazy(() => import('../components/DesignLink'))
const SubcontractorDocs = lazy(() => import('../components/SubcontractorDocs'))
import { SubCompletionModal, CompletedBadge, PracticalCompletionFact } from '../components/CompletionCertificates'
const ProjectQuotesTab = lazy(() => import('../components/ProjectQuotesTab'))
const ProcurementTab = lazy(() => import('./ProcurementTab'))
const JobContract = lazy(() => import('../components/JobContract'))

// ── Project tab groups ───────────────────────────────────────────────────
// Six top-level tabs; groups with several views show them as a sub-bar.
// The view keys are unchanged, so every existing view renders as before.
const TAB_GROUPS = [
  { key: 'overview',   label: 'Overview',   views: ['overview'] },
  { key: 'documents',  label: 'Documents',  views: ['documents'] },
  { key: 'drawings',   label: 'Drawings',   views: ['drawings'] },
  { key: 'people',     label: 'People',     views: ['ccg_team', 'design_team', 'subcontractors'] },
  { key: 'commercial', label: 'Commercial', views: ['contract', 'procurement', 'quotes'] },
  { key: 'handover',   label: 'Handover',   views: ['hs', 'casestudy'] },
]
const VIEW_LABELS = { ccg_team: 'CCG Team', design_team: 'Design Team', subcontractors: 'Subcontractors', contract: 'Contract', procurement: 'Procurement', quotes: 'Quotes', hs: 'H&S File & O&M', casestudy: 'Case Study' }
const ALL_VIEWS = TAB_GROUPS.flatMap(g => g.views)
import { fetchAllProjectPas, aggregateFinancials } from '../lib/paExtractor'

function calcDuration(start, end) {
  if (!start || !end) return null
  const days = Math.round((new Date(end) - new Date(start)) / (1000 * 60 * 60 * 24))
  if (days < 0) return null
  if (days < 7) return days + ' day' + (days !== 1 ? 's' : '')
  if (days < 30) return Math.round(days / 7) + ' week' + (Math.round(days / 7) !== 1 ? 's' : '')
  if (days < 365) return Math.round(days / 30) + ' month' + (Math.round(days / 30) !== 1 ? 's' : '')
  const yrs = (new Date(end).getFullYear() - new Date(start).getFullYear())
  return yrs + ' year' + (yrs !== 1 ? 's' : '')
}

// CCG Project Team — role hierarchy. Lower position_order = higher in the
// list. Multiple people allowed per role (no caps). 'Other' for free-text.
const CCG_TEAM_ROLES = [
  { value: 'Project Director',       order: 1 },
  { value: 'Operations Manager',     order: 2 },
  { value: 'Project Manager',        order: 3 },
  { value: 'Site Manager',           order: 4 },
  { value: 'Assistant Site Manager', order: 5 },
  { value: 'Quantity Surveyor',      order: 6 },
  { value: 'Design Manager',         order: 7 },
  { value: 'H&S Officer',            order: 8 },
  { value: 'Document Controller',    order: 9 },
  { value: 'Other',                  order: 99 },
]
const CCG_ROLE_ORDER = Object.fromEntries(CCG_TEAM_ROLES.map(r => [r.value, r.order]))

// EA per-project submission emails are stored as a single delimited string in
// project_employer_agents.submission_email. Split on commas / semicolons /
// whitespace so the user can be loose about how they type them. Returns an
// array of trimmed non-empty addresses.
function parseSubmissionEmails(raw) {
  if (!raw) return []
  return String(raw)
    .split(/[,;\s]+/)
    .map(s => s.trim())
    .filter(Boolean)
}
// Validate every entry looks like an email. Returns the first invalid
// address (or null if all are valid). Empty input is valid (= no override).
function findInvalidEmail(raw) {
  const list = parseSubmissionEmails(raw)
  for (const e of list) {
    if (!/^\S+@\S+\.\S+$/.test(e)) return e
  }
  return null
}

// ── Project File Search ───────────────────────────────────────────────────────
function ProjectFileSearch({ projectId, isTender }) {
  const { can, role } = useAuth()
  // Same visibility rules as the Documents tab (ProjectDocumentation): search
  // must never surface files from folders the person can't open.
  function docAllowed(f) {
    const hiddenFolders = [], hiddenSubfolders = []
    if (!can('view_payments')) hiddenFolders.push('02-payment-application', '03-payment-notice')
    if (!can('view_csa')) hiddenSubfolders.push('csa')
    if (!can('view_cff')) hiddenSubfolders.push('cff')
    if (f.folder_key === 'case_study') return can('view_case_study')
    if (hiddenSubfolders.includes(f.subfolder_key)) return false
    if (role === 'site_manager') return ['00-project-information', '05-progress-report', '06-project-programme'].includes(f.folder_key)
    if (isTender) return ['00-project-information', '06-project-programme'].includes(f.folder_key)
    return !hiddenFolders.includes(f.folder_key)
  }
  const hsAllowed = can('view_hs_handover') && !isTender
  const [query, setQuery] = useState('')
  const [results, setResults] = useState(null)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    if (!query.trim()) { setResults(null); return }
    const timer = setTimeout(() => doSearch(query.trim()), 300)
    return () => clearTimeout(timer)
  }, [query])

  async function doSearch(q) {
    setLoading(true)
    const term = `%${q}%`
    // File name, or what the Inbox read from it: drawing number / title / discipline / originator, who sent it
    const t = `%${q.replace(/[,()*%]/g, ' ').trim()}%`
    const byMeta = ['file_name', 'meta->drawing->>number', 'meta->drawing->>title', 'meta->drawing->>discipline', 'meta->drawing->>originator', 'meta->>sender'].map(c => `${c}.ilike.${t}`).join(',')
    const [docRes, hsRes] = await Promise.all([
      supabase.from('project_doc_files').select('id, file_name, file_size, folder_key, subfolder_key, storage_path, meta')
        .eq('project_id', projectId).or(byMeta).limit(40)
        .then(r => r.error ? supabase.from('project_doc_files').select('id, file_name, file_size, folder_key, subfolder_key, storage_path')
          .eq('project_id', projectId).ilike('file_name', term).limit(40) : r),
      hsAllowed
        ? supabase.from('hs_files').select('id, file_name, file_size, folder_key, storage_path')
            .eq('project_id', projectId).ilike('file_name', term).limit(10)
        : Promise.resolve({ data: [] }),
    ])
    setResults({
      docs: (docRes.data || []).filter(docAllowed).slice(0, 10).map(f => ({ ...f, section: 'Documents' })),
      hs: (hsRes.data || []).map(f => ({ ...f, section: 'H&S Handover' })),
    })
    setLoading(false)
  }

  async function downloadFile(file) {
    const bucket = file.section === 'H&S Handover' ? 'hs-handover' : 'project-docs'
    const { data } = await supabase.storage.from(bucket).createSignedUrl(file.storage_path, 120)
    if (data?.signedUrl) {
      try {
        const res = await fetch(data.signedUrl)
        const blob = await res.blob()
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = file.file_name
        document.body.appendChild(a); a.click(); document.body.removeChild(a)
        setTimeout(() => URL.revokeObjectURL(a.href), 2000)
      } catch { window.open(data.signedUrl, '_blank') }
    }
  }

  const hasResults = results && (results.docs.length + results.hs.length) > 0
  const allResults = results ? [...results.docs, ...results.hs] : []

  return (
    <div style={{ position: 'relative', marginBottom: 12 }}>
      <div style={{ position: 'relative' }}>
        <svg style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text3)', pointerEvents: 'none' }} width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
          <path d="M11.742 10.344a6.5 6.5 0 10-1.397 1.398l3.85 3.85a1 1 0 001.415-1.414l-3.868-3.834zm-5.24 1.4a5 5 0 110-10 5 5 0 010 10z"/>
        </svg>
        <input
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder={hsAllowed ? 'Find a file in Documents or H&S File & O&M…' : 'Find a file in Documents…'}
          style={{ paddingLeft: 32, paddingRight: 32, fontSize: 14, height: 36, width: '100%' }}
        />
        {query && (
          <button onClick={() => { setQuery(''); setResults(null) }} style={{ position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', color: 'var(--text3)', fontSize: 16, cursor: 'pointer', lineHeight: 1 }}>×</button>
        )}
      </div>
      {query && results && (
        <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, marginTop: 4, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 'var(--radius-lg)', boxShadow: '0 8px 24px rgba(0,0,0,.12)', zIndex: 200, overflow: 'hidden', maxHeight: 360, overflowY: 'auto' }}>
          {loading && <div style={{ padding: '12px 16px', fontSize: 14, color: 'var(--text3)' }}>Searching...</div>}
          {!loading && !hasResults && <div style={{ padding: '12px 16px', fontSize: 14, color: 'var(--text3)' }}>No files found for "{query}"</div>}
          {!loading && hasResults && allResults.map(f => (
            <div key={f.id} onClick={() => downloadFile(f)}
              style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 14px', cursor: 'pointer', transition: 'background .1s' }}
              onMouseEnter={e => e.currentTarget.style.background = 'var(--surface2)'}
              onMouseLeave={e => e.currentTarget.style.background = 'transparent'}>
              <div style={{ width: 28, height: 28, borderRadius: 'var(--radius)', background: f.section === 'H&S Handover' ? '#e8f5e7' : '#E6F1FB', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                {f.section === 'H&S Handover'
                  ? <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#448a40" strokeWidth="1.5"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
                  : <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#378ADD" strokeWidth="1.5"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
                }
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 14, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--text)' }}>{f.file_name}</div>
                {f.meta?.drawing && (f.meta.drawing.number || f.meta.drawing.title) && (
                  <div style={{ fontSize: 12, color: 'var(--text2)', marginTop: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {[f.meta.drawing.number && `${f.meta.drawing.number}${f.meta.drawing.revision ? ' Rev ' + f.meta.drawing.revision : ''}`, f.meta.drawing.title, f.meta.drawing.originator].filter(Boolean).join(' · ')}
                  </div>
                )}
                <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 1 }}>
                  {f.section}{f.folder_key ? ' · ' + f.folder_key : ''}{f.subfolder_key ? ' / ' + f.subfolder_key : ''}
                </div>
              </div>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="var(--text3)" strokeWidth="2" style={{ flexShrink: 0 }}><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/></svg>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export default function ProjectDetail() {
  const { id } = useParams()
  const navigate = useNavigate()
  const { can, profile } = useAuth()
  const nav = useNav()
  const seeEA = nav.includes('ea')
  const [project, setProject] = useState(null)
  const [subs, setSubs] = useState([])
  const [allSubs, setAllSubs] = useState([])
  const [loading, setLoading] = useState(true)
  const _tabKey = 'tab:project:' + id
  const [searchParams, setSearchParams] = useSearchParams()
  const [activeTab, setActiveTabState] = useState(() => {
    const rawTab = searchParams.get('tab')
    const fromUrl = rawTab === 'om' ? 'hs' : rawTab   // the O&M builder now lives in H&S File & O&M
    if (fromUrl && ALL_VIEWS.includes(fromUrl)) return fromUrl
    let saved = null
    try { saved = localStorage.getItem(_tabKey) } catch {}
    return saved && ALL_VIEWS.includes(saved) ? saved : 'overview'
  })
  // Remember the last view per group so returning to "People" reopens the
  // sub-view you were on.
  const [lastInGroup, setLastInGroup] = useState({})
  function setActiveTab(v) {
    setActiveTabState(v)
    try { localStorage.setItem(_tabKey, v) } catch {}
    const g = TAB_GROUPS.find(g => g.views.includes(v))
    if (g) setLastInGroup(m => ({ ...m, [g.key]: v }))
    setSearchParams(prev => { const n = new URLSearchParams(prev); n.set('tab', v); return n }, { replace: true })
  }
  const [driveFolderId, setDriveFolderId] = useState(null)
  // Collapse the top "Project overview" block (info + financial + description +
  // EA) so the tabs sit higher. Remembered per browser.
  const [driveFolderName, setDriveFolderName] = useState(null)
  const [showEdit, setShowEdit] = useState(false)
  const [programmes, setProgrammes] = useState([])
  const [uploadingProgramme, setUploadingProgramme] = useState(false)
  const [showAssignSub, setShowAssignSub] = useState(false)
  const [showVariation, setShowVariation] = useState(null)
  const [variationForm, setVariationForm] = useState({ amount: '', notes: '' })
  const [savingVariation, setSavingVariation] = useState(false)
  const [showOrderValue, setShowOrderValue] = useState(null)
  const [orderValueForm, setOrderValueForm] = useState('')
  const [savingOrderValue, setSavingOrderValue] = useState(false)
  const [showEditAssign, setShowEditAssign] = useState(null)
  const [editAssignForm, setEditAssignForm] = useState({ trade_on_project: '', start_date: '', end_date: '', contract_value: '', status: 'active' })
  const [savingEditAssign, setSavingEditAssign] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(null)
  const [assignForm, setAssignForm] = useState({ subcontractor_id: '', trade_on_project: '', category: 'contractual_work', start_date: '', end_date: '', contract_value: '', variation_amount: 0, variation_notes: '' })
  // CCG Team state — internal team members assigned to the project
  const [team, setTeam] = useState([])
  const [showTeamModal, setShowTeamModal] = useState(false)
  const [editingTeamMember, setEditingTeamMember] = useState(null)
  const [teamForm, setTeamForm] = useState({ name: '', role: 'Site Manager', email: '', phone: '' })
  const [savingTeam, setSavingTeam] = useState(false)
  const [confirmRemoveTeam, setConfirmRemoveTeam] = useState(null)
  // PA financial summary (read live from latest PA xlsx in each PA subfolder).
  // Loads in background after the main project data so the header renders
  // immediately and updates when PA parsing completes.
  // Shape: { loading, breakdown: [{label, original, variations_total, variations_count}], totals: {original, variations_total, variations_count, total_value} }
  const [paFinancials, setPaFinancials] = useState({ loading: true, breakdown: [], totals: null })
  // EA state
  const [projectEAs, setProjectEAs] = useState([])
  const [allEAs, setAllEAs] = useState([])
  const [showAssignEA, setShowAssignEA] = useState(false)
  const [showEAProfile, setShowEAProfile] = useState(null)
  const [eaAssignForm, setEaAssignForm] = useState({ ea_id: '', submission_email: '', contact_ids: [] })
  const [eaContacts, setEaContacts] = useState({})   // { ea_id: [people at the firm] }
  const eaPending = useRef(null)   // a person typed into the picker but not yet added
  const [confirmRemoveEA, setConfirmRemoveEA] = useState(null)
  // Edit-EA-assignment state — lets user change the per-project submission
  // email list after the EA was first assigned. The EA company itself is
  // not editable here (use remove + re-assign for that).
  const [showEditEA, setShowEditEA] = useState(null)
  const [editEAForm, setEditEAForm] = useState({ submission_email: '', contact_ids: [] })
  const [savingEditEA, setSavingEditEA] = useState(false)
  // Inline sub docs state
  const [expandedSubId, setExpandedSubId] = useState(null)
  const [subFiles, setSubFiles] = useState([])
  const [completeSub, setCompleteSub] = useState(null)   // subcontractor being marked complete (needs the signed final account)

  useEffect(() => { load() }, [id])

  // Background load: fetch + parse the latest PA xlsx in each PA subfolder
  // (or root) to compute the financial summary card. Runs separately from
  // the main load() because xlsx parsing is heavy and we want the header to
  // render immediately. Re-runs if `id` changes.
  useEffect(() => {
    let cancelled = false
    async function loadPaFinancials() {
      setPaFinancials({ loading: true, breakdown: [], totals: null })
      const paList = await fetchAllProjectPas(supabase, id)
      if (cancelled) return
      // Per-building breakdown — useful for tooltip / future expansion
      const breakdown = paList.map(pa => {
        const variations_total = (pa.extract.variations || [])
          .reduce((s, v) => s + (parseFloat(v.cost_impact) || 0), 0)
        return {
          label: pa.subfolder_label || 'Whole project',
          original: pa.extract.totals?.total || 0,
          variations_total,
          variations_count: (pa.extract.variations || []).length,
        }
      })
      const totals = aggregateFinancials(paList)
      setPaFinancials({ loading: false, breakdown, totals })
    }
    if (id) loadPaFinancials()
    return () => { cancelled = true }
  }, [id])

  // When project loads (or status changes), make sure the active tab is still
  // visible — tender projects hide H&S Handover and Case Study, so if a user
  // last viewed one of those tabs and the project is in tender stage, fall
  // back to Documents to avoid a blank screen.
  useEffect(() => {
    if (!project) return
    if (!viewAllowed(activeTab)) setActiveTab('overview')
  }, [project?.status, project?.division, activeTab])

  async function load() {
    setLoading(true)
    const [projRes, subsRes, allSubsRes, eaRes, allEARes, teamRes] = await Promise.all([
      supabase.from('projects').select('*, director:profiles!projects_project_director_id_fkey(full_name), manager:profiles!projects_project_manager_id_fkey(full_name)').eq('id', id).single(),
      supabase.from('project_subcontractors').select('*, subcontractors(id, company_name, trade, status, email, phone, contact_name)').eq('project_id', id),
      supabase.from('subcontractors').select('id, company_name, trade').order('company_name'),
      supabase.from('project_employer_agents').select('*, employer_agents(id, company_name, contact_name, email, phone, payment_submission_email, street_address, city, postcode)').eq('project_id', id),
      supabase.from('employer_agents').select('id, company_name, payment_submission_email, city, division').eq('status', 'active').order('company_name'),
      supabase.from('project_team_members').select('*').eq('project_id', id).order('position_order').order('created_at'),
    ])
    setProject(projRes.data)
    setDriveFolderId(projRes.data?.drive_folder_id || null)
    setDriveFolderName(projRes.data?.drive_folder_name || null)
    setSubs(subsRes.data || [])
    setAllSubs(allSubsRes.data || [])
    setProjectEAs(eaRes.data || [])
    // Assign-EA dropdown offers only THIS project's division's firms —
    // filtered here because projRes only exists after the batch resolves.
    const projDivision = projRes.data?.division || 'construction'
    const divEAs = (allEARes.data || []).filter(ea => (ea.division || 'construction') === projDivision)
    setAllEAs(divEAs)
    // People at each firm — separate query so the page still loads if the table isn't there yet
    loadEAContacts([...divEAs.map(e => e.id), ...(eaRes.data || []).map(p => p.ea_id)]).then(setEaContacts)
    setTeam(teamRes.data || [])
    // Load subcontractor files
    const { data: sfData } = await fetchAll(() => supabase.from('project_sub_files').select('*').eq('project_id', id).order('created_at', { ascending: false }))
    setSubFiles(sfData || [])
    const { data: progData } = await supabase.from('project_programmes').select('*').eq('project_id', id).order('created_at', { ascending: false })
    setProgrammes(progData || [])
    setLoading(false)
  }

  async function uploadProgramme(files) {
    if (!files.length) return
    setUploadingProgramme(true)
    for (const file of files) {
      const path = `projects/${id}/programmes/${Date.now()}-${file.name}`
      const { error } = await supabase.storage.from('company-docs').upload(path, file)
      if (!error) {
        const isPdf = file.name.toLowerCase().endsWith('.pdf')
        const isMpp = file.name.toLowerCase().endsWith('.mpp') || file.name.toLowerCase().endsWith('.mppx')
        await supabase.from('project_programmes').insert({
          project_id: id,
          storage_path: path,
          file_name: file.name,
          file_size: file.size,
          file_type: isPdf ? 'pdf' : isMpp ? 'mpp' : 'other',
        })
      }
    }
    setUploadingProgramme(false)
    const { data } = await supabase.from('project_programmes').select('*').eq('project_id', id).order('created_at', { ascending: false })
    setProgrammes(data || [])
  }

  async function deleteProgramme(prog) {
    await supabase.storage.from('company-docs').remove([prog.storage_path])
    await supabase.from('project_programmes').delete().eq('id', prog.id)
    setProgrammes(p => p.filter(x => x.id !== prog.id))
  }

  async function downloadProgramme(prog) {
    const { data } = await supabase.storage.from('company-docs').createSignedUrl(prog.storage_path, 60)
    if (data?.signedUrl) {
      const a = document.createElement('a')
      a.href = data.signedUrl
      a.download = prog.file_name
      a.click()
    }
  }

  async function saveVariation() {
    if (!variationForm.amount) return
    setSavingVariation(true)
    const ps = showVariation
    const currentVariation = parseFloat(ps.variation_amount) || 0
    const addAmount = parseMoney(variationForm.amount) || 0
    const newVariation = Math.round((currentVariation + addAmount) * 100) / 100
    const line = new Date().toLocaleDateString('en-GB') + ': ' + formatMoney(addAmount) + (variationForm.notes ? ' — ' + variationForm.notes : '')
    const newNotes = ps.variation_notes ? ps.variation_notes + '\n' + line : line
    const { data: upd, error } = await supabase.from('project_subcontractors').update({
      variation_amount: newVariation,
      variation_notes: newNotes
    }).eq('id', ps.id).select('id')
    setSavingVariation(false)
    // Keep the form open on failure so nothing typed is lost
    if (error) { alert('Variation not saved: ' + error.message + (/integer/i.test(error.message) ? ' — run 039_completion_certificates.sql so variations can hold pence.' : '')); return }
    if (!upd?.length) { alert('Variation not saved — you don’t have permission to change this assignment.'); return }
    setShowVariation(null)
    setVariationForm({ amount: '', notes: '' })
    load()
  }

  async function saveOrderValue() {
    if (!orderValueForm) return
    setSavingOrderValue(true)
    const ps = showOrderValue
    const newValue = parseMoney(orderValueForm) || 0
    const { data: upd, error } = await supabase.from('project_subcontractors').update({
      contract_value: newValue
    }).eq('id', ps.id).select('id')
    setSavingOrderValue(false)
    if (error) { alert('Order value not saved: ' + error.message); return }
    if (!upd?.length) { alert('Order value not saved — you don’t have permission to change this assignment.'); return }
    setShowOrderValue(null)
    setOrderValueForm('')
    load()
  }

  async function saveEditAssign() {
    const ps = showEditAssign
    if (!ps) return
    setSavingEditAssign(true)
    const payload = {
      trade_on_project: editAssignForm.trade_on_project || null,
      start_date: editAssignForm.start_date || null,
      end_date: editAssignForm.end_date || null,
      contract_value: parseMoney(editAssignForm.contract_value),
      status: editAssignForm.status || 'active',
    }
    // Completed needs the signed final account — save the rest, then ask for it
    const needsProof = payload.status === 'completed' && ps.status !== 'completed'
    if (needsProof) payload.status = ps.status || 'active'
    const { data: upd, error } = await supabase.from('project_subcontractors').update(payload).eq('id', ps.id).select('id')
    setSavingEditAssign(false)
    if (error) { alert('Could not save: ' + error.message); return }
    if (!upd?.length) { alert('Not saved — you don’t have permission to change this assignment.'); return }
    setShowEditAssign(null)
    load()
    if (needsProof) setCompleteSub({ ...ps, ...payload })
  }

  // Export Project Directory (Design Team) or Procured Works (Subcontractors) as PDF
  // Landscape A4, single 5-column table, with company letterhead + logo on every page.
  async function exportDirectoryPDF(category) {
    console.log('[exportDirectoryPDF] clicked', category)
    try {
      const isDesignTeam = category === 'design_team'
      const title = isDesignTeam ? 'Project Directory' : 'Packages Procured'

      // Filter assigned companies for this category
      const catSubs = subs.filter(ps => {
        const c = ps.category && ps.category.trim() ? ps.category.trim() : 'contractual_work'
        return c === category
      })

      // Build entries. EAs always appear first (pinned), then alphabetical subs/design team.
      const eaEntries = []
      const subEntries = []
      if (isDesignTeam) {
        for (const pea of (projectEAs || [])) {
          const ea = pea.employer_agents || {}
          eaEntries.push({
            role: "Employer\u2019s Agent",
            company: ea.company_name || '',
            contact: ea.contact_name || '',
            phone: ea.phone || '',
            email: ea.email || '',
          })
        }
      }
      for (const ps of catSubs) {
        const s = ps.subcontractors || {}
        subEntries.push({
          role: s.trade || ps.trade_on_project || '',
          company: s.company_name || '',
          contact: s.contact_name || '',
          phone: s.phone || '',
          email: s.email || '',
        })
      }
      // Sort EAs and subs each alphabetically by company name (case-insensitive),
      // then combine: EAs always come first in the final list.
      const alphaSort = (a, b) => String(a.company).localeCompare(String(b.company), undefined, { sensitivity: 'base', numeric: true })
      eaEntries.sort(alphaSort)
      subEntries.sort(alphaSort)
      const entries = [...eaEntries, ...subEntries]
      console.log('[exportDirectoryPDF] entries:', entries.length, '(EAs:', eaEntries.length, ')')

      // Load jsPDF + autoTable from CDN
      const loadScript = (src) => new Promise((resolve, reject) => {
        const s = document.createElement('script'); s.src = src
        s.onload = resolve; s.onerror = () => reject(new Error('Failed to load ' + src))
        document.head.appendChild(s)
      })
      if (!window.jspdf) {
        await loadScript('https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js')
      }
      if (!window.jspdf?.jsPDF?.API?.autoTable) {
        await loadScript('https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.8.2/jspdf.plugin.autotable.min.js')
      }
      const { jsPDF } = window.jspdf

      // Load logo as base64 data URL (from /cltd-logo.jpg in public folder)
      let logoDataUrl = null
      try {
        const resp = await fetch('/cltd-logo.jpg')
        if (resp.ok) {
          const blob = await resp.blob()
          logoDataUrl = await new Promise((resolve) => {
            const reader = new FileReader()
            reader.onloadend = () => resolve(reader.result)
            reader.readAsDataURL(blob)
          })
        }
      } catch (e) { console.warn('[exportDirectoryPDF] logo load failed:', e) }

      const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' })
      const pageW = doc.internal.pageSize.getWidth()   // 297mm
      const pageH = doc.internal.pageSize.getHeight()  // 210mm

      // Draw letterhead on every page via didDrawPage hook
      const drawLetterhead = () => {
        // Logo top-right (28mm tall, width preserves source aspect ratio)
        if (logoDataUrl) {
          try {
            const p = doc.getImageProperties(logoDataUrl)
            const h = 28
            const w = (p.width / p.height) * h
            doc.addImage(logoDataUrl, 'JPEG', pageW - 12 - w, 8, w, h)
          } catch (e) { console.warn('addImage failed', e) }
        }

        // Company name top left (bold, 16pt)
        doc.setFont('helvetica', 'bold')
        doc.setFontSize(14)
        doc.setTextColor(45, 45, 45)
        doc.text('City Construction Group', 15, 16)

        // Address line (7.5pt grey)
        doc.setFont('helvetica', 'normal')
        doc.setFontSize(7.5)
        doc.setTextColor(90, 90, 90)
        doc.text('One Canada Square, Canary Wharf, London E14 5AA', 15, 22)
        doc.text('T: 0203 948 1930   E: info@cltd.co.uk   W: www.cltd.co.uk', 15, 26)

        // Thin divider under letterhead — below the logo which ends at ~y=36
        doc.setDrawColor(207, 207, 207)
        doc.setLineWidth(0.2)
        doc.line(15, 40, pageW - 15, 40)
      }

      // Initial letterhead + title
      drawLetterhead()
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(16)
      doc.setTextColor(45, 45, 45)
      doc.text(title, 15, 50)

      if (entries.length === 0) {
        doc.setFont('helvetica', 'italic')
        doc.setFontSize(11)
        doc.setTextColor(150, 150, 150)
        doc.text(isDesignTeam ? 'No design team members assigned to this project yet.' : 'No subcontractors assigned to this project yet.', pageW / 2, 70, { align: 'center' })
      } else {
        const body = entries.map(e => [e.role, e.company, e.contact, e.phone, e.email])
        doc.autoTable({
          startY: 56,
          head: [['Role', 'Company', 'Contact Name', 'Telephone', 'Email']],
          body,
          theme: 'plain',
          styles: { font: 'helvetica', fontSize: 9.5, cellPadding: 3.5, textColor: [45, 45, 45], lineWidth: 0, overflow: 'linebreak' },
          headStyles: { fillColor: [45, 45, 45], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 10, cellPadding: { top: 2, bottom: 2, left: 4, right: 4 }, minCellHeight: 7 },
          alternateRowStyles: { fillColor: [249, 249, 249] },
          columnStyles: {
            0: { cellWidth: 53 },  // Role
            1: { cellWidth: 56 },  // Company
            2: { cellWidth: 46 },  // Contact
            3: { cellWidth: 45 },  // Telephone
            4: { cellWidth: 'auto' }, // Email
          },
          margin: { left: 15, right: 15, top: 46 },
          didDrawPage: (data) => {
            // On any new page, re-draw the letterhead
            if (data.pageNumber > 1) {
              drawLetterhead()
            }
          },
        })
      }

      // Footer on every page
      const pageCount = doc.internal.getNumberOfPages()
      for (let i = 1; i <= pageCount; i++) {
        doc.setPage(i)
        doc.setFont('helvetica', 'normal')
        doc.setFontSize(8)
        doc.setTextColor(160, 160, 160)
        doc.text('City Construction Group', pageW / 2, pageH - 8, { align: 'center' })
        doc.text(`Page ${i} of ${pageCount}`, pageW - 15, pageH - 8, { align: 'right' })
      }

      const filename = `${project?.project_name || 'Project'} - ${title}.pdf`
      doc.save(filename)
      console.log('[exportDirectoryPDF] saved:', filename)
    } catch (err) {
      console.error('[exportDirectoryPDF] error:', err)
      alert('PDF export failed: ' + (err?.message || err))
    }
  }

  async function assignSub() {
    await supabase.from('project_subcontractors').insert({ project_id: id, ...assignForm, contract_value: parseMoney(assignForm.contract_value) })
    setShowAssignSub(false)
    setAssignForm({ subcontractor_id: '', trade_on_project: '', category: 'contractual_work', start_date: '', end_date: '', contract_value: '', variation_amount: 0, variation_notes: '' })
    load()
  }

  async function removeSub(psId) {
    await supabase.from('project_subcontractors').delete().eq('id', psId)
    setConfirmRemove(null)
    load()
  }

  // ─── CCG Team helpers ───────────────────────────────────────────────────
  // Open the modal for either a new team member (member=null) or to edit an
  // existing one. Pre-populates the form from the existing row when editing.
  function openTeamModal(member) {
    if (member) {
      setEditingTeamMember(member)
      setTeamForm({ name: member.name || '', role: member.role || 'Site Manager', email: member.email || '', phone: member.phone || '' })
    } else {
      setEditingTeamMember(null)
      setTeamForm({ name: '', role: 'Site Manager', email: '', phone: '' })
    }
    setShowTeamModal(true)
  }

  async function saveTeamMember() {
    if (!teamForm.name.trim() || !teamForm.role.trim()) return
    setSavingTeam(true)
    try {
      // Map role to its hierarchy position. Unknown/custom roles fall back to
      // 99 so they sort to the end of the list.
      const order = CCG_ROLE_ORDER[teamForm.role] ?? 99
      const payload = {
        project_id: id,
        name: teamForm.name.trim(),
        role: teamForm.role.trim(),
        email: teamForm.email.trim() || null,
        phone: teamForm.phone.trim() || null,
        position_order: order,
      }
      if (editingTeamMember) {
        await supabase.from('project_team_members').update(payload).eq('id', editingTeamMember.id)
      } else {
        payload.created_by = profile?.id
        await supabase.from('project_team_members').insert(payload)
      }
      setShowTeamModal(false)
      setEditingTeamMember(null)
      load()
    } catch (e) {
      alert('Could not save: ' + (e?.message || e))
    }
    setSavingTeam(false)
  }

  async function removeTeamMember(memberId) {
    await supabase.from('project_team_members').delete().eq('id', memberId)
    setConfirmRemoveTeam(null)
    load()
  }

  // Export CCG Team as PDF — uses the same letterhead/styling as
  // exportDirectoryPDF. Lives in its own function to keep the PDF code
  // self-contained and reuse-friendly.
  async function exportCCGTeamPDF() {
    try {
      // Sort by hierarchy position, then by created_at within same role
      const sorted = [...team].sort((a, b) => {
        if (a.position_order !== b.position_order) return a.position_order - b.position_order
        return new Date(a.created_at) - new Date(b.created_at)
      })

      const loadScript = (src) => new Promise((resolve, reject) => {
        const s = document.createElement('script'); s.src = src
        s.onload = resolve; s.onerror = () => reject(new Error('Failed to load ' + src))
        document.head.appendChild(s)
      })
      if (!window.jspdf) {
        await loadScript('https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js')
      }
      if (!window.jspdf?.jsPDF?.API?.autoTable) {
        await loadScript('https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.8.2/jspdf.plugin.autotable.min.js')
      }
      const { jsPDF } = window.jspdf

      // Reuse the company logo from /cltd-logo.jpg
      let logoDataUrl = null
      try {
        const resp = await fetch('/cltd-logo.jpg')
        if (resp.ok) {
          const blob = await resp.blob()
          logoDataUrl = await new Promise((resolve) => {
            const reader = new FileReader()
            reader.onloadend = () => resolve(reader.result)
            reader.readAsDataURL(blob)
          })
        }
      } catch (e) { console.warn('[exportCCGTeamPDF] logo load failed:', e) }

      const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' })
      const pageW = doc.internal.pageSize.getWidth()
      const pageH = doc.internal.pageSize.getHeight()

      // Same letterhead used by the Project Directory PDF — keeps both
      // documents looking like part of the same family.
      const drawLetterhead = () => {
        if (logoDataUrl) {
          try {
            const p = doc.getImageProperties(logoDataUrl)
            const h = 28
            const w = (p.width / p.height) * h
            doc.addImage(logoDataUrl, 'JPEG', pageW - 12 - w, 8, w, h)
          } catch (e) { console.warn('addImage failed', e) }
        }
        doc.setFont('helvetica', 'bold')
        doc.setFontSize(14)
        doc.setTextColor(45, 45, 45)
        doc.text('City Construction Group', 15, 16)
        doc.setFont('helvetica', 'normal')
        doc.setFontSize(7.5)
        doc.setTextColor(90, 90, 90)
        doc.text('One Canada Square, Canary Wharf, London E14 5AA', 15, 22)
        doc.text('T: 0203 948 1930   E: info@cltd.co.uk   W: www.cltd.co.uk', 15, 26)
        doc.setDrawColor(207, 207, 207)
        doc.setLineWidth(0.2)
        doc.line(15, 40, pageW - 15, 40)
      }

      drawLetterhead()
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(16)
      doc.setTextColor(45, 45, 45)
      doc.text('CCG Project Team', 15, 50)

      // Project context line under the title (project name + ref)
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(10)
      doc.setTextColor(90, 90, 90)
      const ctx = [project?.project_name, project?.project_ref].filter(Boolean).join(' — ')
      if (ctx) doc.text(ctx, 15, 56)

      if (sorted.length === 0) {
        doc.setFont('helvetica', 'italic')
        doc.setFontSize(11)
        doc.setTextColor(150, 150, 150)
        doc.text('No team members assigned to this project yet.', pageW / 2, 76, { align: 'center' })
      } else {
        const body = sorted.map(m => [m.role, m.name, m.email || '', m.phone || ''])
        doc.autoTable({
          startY: 62,
          head: [['Role', 'Name', 'Email', 'Telephone']],
          body,
          theme: 'plain',
          styles: { font: 'helvetica', fontSize: 9.5, cellPadding: 3.5, textColor: [45, 45, 45], lineWidth: 0, overflow: 'linebreak' },
          headStyles: { fillColor: [45, 45, 45], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 10, cellPadding: { top: 2, bottom: 2, left: 4, right: 4 }, minCellHeight: 7 },
          alternateRowStyles: { fillColor: [249, 249, 249] },
          columnStyles: {
            0: { cellWidth: 60 },  // Role
            1: { cellWidth: 65 },  // Name
            2: { cellWidth: 'auto' }, // Email
            3: { cellWidth: 50 },  // Phone
          },
          margin: { left: 15, right: 15, top: 46 },
          didDrawPage: (data) => {
            if (data.pageNumber > 1) drawLetterhead()
          },
        })
      }

      const pageCount = doc.internal.getNumberOfPages()
      for (let i = 1; i <= pageCount; i++) {
        doc.setPage(i)
        doc.setFont('helvetica', 'normal')
        doc.setFontSize(8)
        doc.setTextColor(160, 160, 160)
        doc.text('City Construction Group', pageW / 2, pageH - 8, { align: 'center' })
        doc.text(`Page ${i} of ${pageCount}`, pageW - 15, pageH - 8, { align: 'right' })
      }

      const filename = `${project?.project_name || 'Project'} - CCG Project Team.pdf`
      doc.save(filename)
    } catch (err) {
      console.error('[exportCCGTeamPDF] error:', err)
      alert('PDF export failed: ' + (err?.message || err))
    }
  }


  async function assignEA() {
    if (!eaAssignForm.ea_id) return
    // A person typed in but not yet added — add them now rather than lose them
    let contactIds = eaAssignForm.contact_ids
    if (eaPending.current) { const c = await eaPending.current(); if (!c) return; contactIds = [...contactIds, c.id] }
    // Validate the per-project override list. Stays optional — empty means
    // "use the EA's own default email". When non-empty, every comma/semicolon
    // separated entry must look like an email.
    const invalid = findInvalidEmail(eaAssignForm.submission_email)
    if (invalid) {
      alert(`"${invalid}" is not a valid email address. Please separate multiple emails with commas.`)
      return
    }
    // Canonicalize: trim + comma-join so the stored format is consistent
    // regardless of whether the user typed semicolons or extra whitespace.
    const list = parseSubmissionEmails(eaAssignForm.submission_email)
    const canonical = list.length > 0 ? list.join(', ') : null

    const row = { project_id: id, ea_id: eaAssignForm.ea_id, submission_email: canonical }
    if (contactIds.length) row.contact_ids = contactIds
    let { error } = await supabase.from('project_employer_agents').insert(row)
    // Before 035_ea_contacts.sql has run there's no contact_ids column — assign the firm anyway
    if (error && row.contact_ids && /contact_ids/.test(error.message)) { delete row.contact_ids; ({ error } = await supabase.from('project_employer_agents').insert(row)) }
    if (error) { alert('Could not assign: ' + error.message); return }
    setShowAssignEA(false)
    setEaAssignForm({ ea_id: '', submission_email: '', contact_ids: [] })
    load()
  }

  async function removeEA(peaId) {
    await supabase.from('project_employer_agents').delete().eq('id', peaId)
    setConfirmRemoveEA(null)
    load()
  }

  // Open the edit-EA modal and pre-fill with the current per-project email
  // override (or, if the override is empty, the EA's own default email so
  // the user can see what's currently active and edit from there).
  function openEditEAModal(pea) {
    const current = pea.submission_email || pea.employer_agents?.payment_submission_email || ''
    setEditEAForm({ submission_email: current, contact_ids: pea.contact_ids || [] })
    setShowEditEA(pea)
  }

  // Save edits to a single EA assignment. Mirrors assignEA validation —
  // optional, but if provided every entry must look like an email.
  async function saveEditEA() {
    if (!showEditEA) return
    const invalid = findInvalidEmail(editEAForm.submission_email)
    if (invalid) {
      alert(`"${invalid}" is not a valid email address. Please separate multiple emails with commas.`)
      return
    }
    const list = parseSubmissionEmails(editEAForm.submission_email)
    const canonical = list.length > 0 ? list.join(', ') : null
    // A person typed in but not yet added — add them now rather than lose them
    let contactIds = editEAForm.contact_ids
    if (eaPending.current) { const c = await eaPending.current(); if (!c) return; contactIds = [...contactIds, c.id] }
    setSavingEditEA(true)
    try {
      let { error } = await supabase.from('project_employer_agents')
        .update({ submission_email: canonical, contact_ids: contactIds })
        .eq('id', showEditEA.id)
      // Before 035_ea_contacts.sql has run there's no contact_ids column
      if (error && /contact_ids/.test(error.message)) ({ error } = await supabase.from('project_employer_agents').update({ submission_email: canonical }).eq('id', showEditEA.id))
      if (error) throw error
      setShowEditEA(null)
      setEditEAForm({ submission_email: '', contact_ids: [] })
      load()
    } catch (e) {
      alert('Could not save: ' + (e?.message || e))
    }
    setSavingEditEA(false)
  }

  // Which views this person / project can see (same rules as before).
  function viewAllowed(v) {
    if (!project) return true
    const fitout = project.division === 'fitout'
    const tender = project.status === 'tender'
    if (v === 'procurement') return !fitout
    if (v === 'contract') return can('manage_projects') || can('view_project_value')
    if (v === 'quotes') return !fitout && nav.includes('quotes')
    if (v === 'design_team') return nav.includes('design_team')
    if (v === 'hs') return can('view_hs_handover') && !tender
    if (v === 'casestudy') return can('view_case_study') && !tender
    return ALL_VIEWS.includes(v)
  }
  function renderTabBar() {
    const groups = TAB_GROUPS
      .map(g => ({ ...g, views: g.views.filter(viewAllowed) }))
      .filter(g => g.views.length)
    const current = groups.find(g => g.views.includes(activeTab)) || groups[0]
    const designCount = subs.filter(ps => ps.category === 'design_team').length
    const subCount = subs.filter(ps => { const c = ps.category && ps.category.trim() ? ps.category.trim() : 'contractual_work'; return c === 'contractual_work' }).length
    const counts = { people: team.length + subs.length, ccg_team: team.length, design_team: designCount, subcontractors: subCount }
    return (
      <>
        <div className="proj-tabs" role="tablist">
          {groups.map(g => (
            <button key={g.key} role="tab" aria-selected={current?.key === g.key}
              className={`filter-tab ${current?.key === g.key ? 'active' : ''}`}
              onClick={() => setActiveTab(lastInGroup[g.key] && g.views.includes(lastInGroup[g.key]) ? lastInGroup[g.key] : g.views[0])}>
              {g.label}{counts[g.key] ? <span className="tab-badge">{counts[g.key]}</span> : null}
            </button>
          ))}
        </div>
        {current && current.views.length > 1 && (
          <div className="proj-subtabs" role="tablist">
            {current.views.map(v => (
              <button key={v} role="tab" aria-selected={activeTab === v} className={activeTab === v ? 'on' : ''} onClick={() => setActiveTab(v)}>
                {VIEW_LABELS[v] || v}{counts[v] != null ? <span className="sub-count">{counts[v]}</span> : null}
              </button>
            ))}
          </div>
        )}
      </>
    )
  }

  if (loading && !project) return <Spinner />
  if (!project) return <div style={{ padding: 40, color: 'var(--text2)' }}>Project not found.</div>

  return (
    <div>
      {/* Project header — REF, name and the key facts stay visible on every
          tab (address especially, which people need while working). */}
      <div className="proj-head">
        <button className="proj-back" onClick={() => navigate('/projects')}><IconChevron size={13} dir="left" /> Projects</button>
        <div className="proj-head-row">
          <div className="proj-head-title">
            {project.project_ref && <span className="proj-ref-badge" title="Project reference"><span className="ref-lbl">REF</span><span className="ref-num">{project.project_ref}</span></span>}
            <h2>{project.project_name}</h2>
            {PROJECT_STATUSES[project.status] && <Pill cls={PROJECT_STATUSES[project.status]?.cls || 'pill-gray'}>{PROJECT_STATUSES[project.status]?.label}</Pill>}
          </div>
          {can('manage_projects') && <button className="btn btn-sm" onClick={() => setShowEdit(true)}><IconEdit size={13} /> Edit</button>}
        </div>
        {(() => {
          const addr = [project.site_address, project.city, project.postcode].filter(Boolean).join(', ')
          const lead = project.director?.full_name || project.manager?.full_name
          const dur = calcDuration(project.start_date, project.end_date)
          return (
            <div className="proj-facts">
              <div className="proj-fact proj-fact-addr">
                <span className="proj-fact-label">Site address</span>
                {addr
                  ? <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(addr)}`} target="_blank" rel="noopener noreferrer" title="Open in Google Maps">
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>
                      {addr}
                    </a>
                  : <span className="proj-fact-empty">Not set</span>}
              </div>
              <div className="proj-fact">
                <span className="proj-fact-label">Client</span>
                {project.client_name
                  ? (project.client_id ? <a onClick={() => navigate(`/clients/${project.client_id}`)} role="link">{project.client_name}</a> : <span>{project.client_name}</span>)
                  : <span className="proj-fact-empty">Not set</span>}
              </div>
              <div className="proj-fact">
                <span className="proj-fact-label">{project.director?.full_name ? 'Project lead' : 'Project manager'}</span>
                {lead ? <span>{lead}</span> : <span className="proj-fact-empty">Not set</span>}
              </div>
              <div className="proj-fact">
                <span className="proj-fact-label">Programme</span>
                {(project.start_date || project.end_date)
                  ? <span>{project.start_date ? formatDate(project.start_date) : '—'} → {project.end_date ? formatDate(project.end_date) : '—'}{dur ? <em> · {dur}</em> : null}</span>
                  : <span className="proj-fact-empty">Not set</span>}
              </div>
              <PracticalCompletionFact project={project} canManage={can('manage_projects')} onSaved={load} />
              {can('view_project_value') && project.value ? (
                <div className="proj-fact">
                  <span className="proj-fact-label">Contract</span>
                  <span className="num">{formatMoney(project.value)}</span>
                </div>
              ) : null}
            </div>
          )
        })()}
      </div>

      {renderTabBar()}

      <Suspense fallback={<div className="tab-loading"><Spinner /></div>}>
      {activeTab === 'overview' && (
      <div>
      {/* Header row — project info card + financial summary card side by side.
          Stacks vertically on narrower screens via flex-wrap. */}
      <div style={{ display: 'flex', gap: 12, marginBottom: 20, flexWrap: 'wrap' }}>
        <div className="card card-pad" style={{ flex: '1 1 420px', minWidth: 0 }}>
          {/* Name, status and Edit now live in the page header above. */}
          <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text3)', textTransform: 'uppercase', letterSpacing: '.05em', marginBottom: 14 }}>Project details</div>

          {/* 2-column layout with vertical divider in the middle.
              Left: client / assignee / location.
              Right: schedule (start/end/duration).
              Field labels use --text2 (brighter than the old --text3) so they
              stay readable against the dark surface. Stacked label-above-value
              style — the left column's location can wrap to multiple lines
              without disrupting the right column. */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1px 1fr', gap: 22, fontSize: 14 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }}>
              {project.client_name && (
                <div>
                  <div style={{ color: 'var(--text3)', fontSize: 12, marginBottom: 3, textTransform: 'uppercase', letterSpacing: '0.04em', fontWeight: 500 }}>Client</div>
                  {project.client_id ? (
                    <span
                      onClick={() => navigate(`/clients/${project.client_id}`)}
                      style={{ fontWeight: 600, color: 'var(--text)', cursor: 'pointer' }}
                      onMouseEnter={e => e.currentTarget.style.textDecoration = 'underline'}
                      onMouseLeave={e => e.currentTarget.style.textDecoration = 'none'}
                    >{project.client_name}</span>
                  ) : (
                    <span style={{ fontWeight: 600, color: 'var(--text)' }}>{project.client_name}</span>
                  )}
                </div>
              )}
              {project.director?.full_name && (
                <div>
                  <div style={{ color: 'var(--text3)', fontSize: 12, marginBottom: 3, textTransform: 'uppercase', letterSpacing: '0.04em', fontWeight: 500 }}>Project Assigned To</div>
                  <span style={{ fontWeight: 600, color: 'var(--text)' }}>{project.director.full_name}</span>
                </div>
              )}
              {project.manager?.full_name && (
                <div>
                  <div style={{ color: 'var(--text3)', fontSize: 12, marginBottom: 3, textTransform: 'uppercase', letterSpacing: '0.04em', fontWeight: 500 }}>Project Manager</div>
                  <span style={{ fontWeight: 600, color: 'var(--text)' }}>{project.manager.full_name}</span>
                </div>
              )}
              {(() => {
                const addr = [project.site_address, project.city, project.postcode].filter(Boolean).join(', ')
                return addr ? (
                  <div>
                    <div style={{ color: 'var(--text3)', fontSize: 12, marginBottom: 3, textTransform: 'uppercase', letterSpacing: '0.04em', fontWeight: 500 }}>Location</div>
                    <a
                      href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(addr)}`}
                      target="_blank" rel="noopener noreferrer"
                      style={{ color: 'var(--text)', fontWeight: 600, textDecoration: 'none' }}
                      onMouseEnter={e => e.currentTarget.style.textDecoration = 'underline'}
                      onMouseLeave={e => e.currentTarget.style.textDecoration = 'none'}
                      title="Open in Google Maps"
                    >{addr}</a>
                  </div>
                ) : null
              })()}
            </div>

            {/* Vertical divider — uses border colour so it inherits theme */}
            <div style={{ background: 'var(--border)', width: 1 }}></div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }}>
              {project.start_date && (
                <div>
                  <div style={{ color: 'var(--text3)', fontSize: 12, marginBottom: 3, textTransform: 'uppercase', letterSpacing: '0.04em', fontWeight: 500 }}>Start Date</div>
                  <span style={{ fontWeight: 600, color: 'var(--text)' }}>{formatDate(project.start_date)}</span>
                </div>
              )}
              {project.end_date && (
                <div>
                  <div style={{ color: 'var(--text3)', fontSize: 12, marginBottom: 3, textTransform: 'uppercase', letterSpacing: '0.04em', fontWeight: 500 }}>End Date</div>
                  <span style={{ fontWeight: 600, color: 'var(--text)' }}>{formatDate(project.end_date)}</span>
                </div>
              )}
              {(() => {
                const dur = calcDuration(project.start_date, project.end_date)
                return dur ? (
                  <div>
                    <div style={{ color: 'var(--text3)', fontSize: 12, marginBottom: 3, textTransform: 'uppercase', letterSpacing: '0.04em', fontWeight: 500 }}>Duration</div>
                    <span style={{ fontWeight: 600, color: 'var(--text)' }}>{dur}</span>
                  </div>
                ) : null
              })()}
            </div>
          </div>
        </div>

        {/* Financial Summary card — reads variations and original contract sum
            from the latest PA xlsx in each PA subfolder. For multi-building
            projects (Merton-style) sums across all sub-buildings.
            Only visible to users who can view project value. */}
        {can('view_project_value') && (
          <div className="card card-pad" style={{ flex: '1 1 320px', minWidth: 0 }}>
            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text3)', textTransform: 'uppercase', letterSpacing: '.05em', marginBottom: 12 }}>
              Financial Summary
            </div>
            {paFinancials.loading ? (
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: 100 }}>
                <Spinner size={20} />
              </div>
            ) : (() => {
              // Resolve original contract: prefer PA-derived value (real line
              // items from the xlsx), fall back to projects.value if no PA
              // exists yet (e.g. tender stage before any PA upload).
              const t = paFinancials.totals
              const hasPaData = t && t.original > 0
              const original = hasPaData ? t.original : (project.value || 0)
              const variations_total = hasPaData ? t.variations_total : 0
              const variations_count = hasPaData ? t.variations_count : 0
              const total_value = original + variations_total
              const buildings = paFinancials.breakdown
              return (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                    <span style={{ fontSize: 14, color: 'var(--text3)' }}>Original contract</span>
                    <span style={{ fontSize: 16, fontWeight: 600 }}>{formatMoney(original)}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                    <span style={{ fontSize: 14, color: 'var(--text3)' }}>
                      Variations
                      {variations_count > 0 && <span style={{ color: 'var(--text3)' }}> ({variations_count})</span>}
                    </span>
                    <span style={{ fontSize: 16, fontWeight: 600, color: variations_total > 0 ? 'var(--green, #448a40)' : 'var(--text)' }}>
                      {variations_total > 0 ? '+ ' : ''}{formatMoney(variations_total)}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', paddingTop: 10, borderTop: '0.5px solid var(--border)' }}>
                    <span style={{ fontSize: 14, fontWeight: 600 }}>Total order value</span>
                    <span style={{ fontSize: 18, fontWeight: 700 }}>{formatMoney(total_value)}</span>
                  </div>
                  {buildings.length > 1 && (
                    <div style={{ marginTop: 8, paddingTop: 10, borderTop: '0.5px solid var(--border)' }}>
                      <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text3)', textTransform: 'uppercase', letterSpacing: '.05em', marginBottom: 6 }}>
                        By Sub-building
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        {buildings.map((b, i) => (
                          <div key={i} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                            <span style={{ color: 'var(--text2)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, marginRight: 8 }}>{b.label}</span>
                            <span style={{ color: 'var(--text2)' }}>{formatMoney(b.original + b.variations_total)}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  {!hasPaData && (
                    <div style={{ fontSize: 12, color: 'var(--text3)', fontStyle: 'italic', marginTop: 4 }}>
                      No Payment Application uploaded yet — showing project's manually entered value.
                    </div>
                  )}
                </div>
              )
            })()}
          </div>
        )}
      </div>

      {project.description && (
        <div className="card card-pad" style={{ marginBottom: 16 }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text3)', textTransform: 'uppercase', letterSpacing: '.05em', marginBottom: 8 }}>Project Description</div>
          <div style={{ fontSize: 14, color: 'var(--text)', lineHeight: 1.7, whiteSpace: 'pre-wrap' }}>{project.description}</div>
        </div>
      )}

      {/* Employers Agent — always visible directly under Project Description */}
      {seeEA && <div style={{ marginBottom: 16 }}>
        <div className="section-band section-band-blue" style={{ marginBottom: projectEAs.length > 0 ? 8 : 0 }}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
            <rect x="2" y="3" width="20" height="18" rx="2"/><path d="M8 3v3"/><path d="M16 3v3"/><circle cx="12" cy="13" r="3"/><path d="M6 21v-1a6 6 0 0 1 12 0v1"/>
          </svg>
          <div className="section-band-title">Employers Agent</div>
          <div className="section-band-sub">{projectEAs.length > 0 ? `${projectEAs.length} assigned` : 'None assigned'}</div>
          {(can('manage_projects') || can('manage_subcontractors')) && (
            <button className="btn btn-sm" onClick={() => setShowAssignEA(true)}>
              <IconPlus size={13} /> Assign EA
            </button>
          )}
        </div>
        {projectEAs.length > 0 && (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Company</th><th>Contact(s) on this job</th><th>Email</th><th>Payment Application Email (This Project)</th><th></th></tr></thead>
              <tbody>
                {projectEAs.map(pea => (
                  <tr key={pea.id}>
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: pea.employer_agents ? 'pointer' : 'default' }}
                        onClick={() => pea.employer_agents && setShowEAProfile(pea.employer_agents)}
                        title={pea.employer_agents ? 'View company profile' : ''}>
                        <div style={{ width: 28, height: 28, borderRadius: '50%', background: '#E6F1FB', color: '#185FA5', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: 600, flexShrink: 0 }}>
                          {pea.employer_agents?.company_name?.split(' ').map(w => w[0]).join('').slice(0,2).toUpperCase() || '?'}
                        </div>
                        <div>
                          <div style={{ fontWeight: 700, color: pea.employer_agents ? '#185FA5' : 'var(--text)' }}>
                            {pea.employer_agents?.company_name}
                          </div>
                          {(pea.employer_agents?.city || pea.employer_agents?.postcode) && (
                            <div style={{ fontSize: 12, color: 'var(--text3)' }}>
                              {pea.employer_agents?.city || ''}{pea.employer_agents?.city && pea.employer_agents?.postcode ? ' · ' : ''}{pea.employer_agents?.postcode || ''}
                            </div>
                          )}
                        </div>
                      </div>
                    </td>
                    <td>
                      {(() => {
                        const ppl = peopleFor(pea, eaContacts)
                        if (!ppl.length) return <span className="td-muted">—</span>
                        return <div className="eac-cell">{ppl.map(c => (
                          <div key={c.id}><b>{c.name}</b>{c.job_title && <span className="td-muted"> · {c.job_title}</span>}{c.phone && <div className="td-muted">{c.phone}</div>}</div>
                        ))}</div>
                      })()}
                    </td>
                    <td className="td-muted">
                      {(() => {
                        const em = peopleFor(pea, eaContacts).map(c => c.email).filter(Boolean)
                        return em.length ? <div className="eac-cell">{em.map(e => <a key={e} href={`mailto:${e}`} style={{ color: 'inherit', textDecoration: 'none' }}>{e}</a>)}</div> : '—'
                      })()}
                    </td>
                    <td>
                      {(() => {
                        // Resolve effective email: per-project override → EA's default → none.
                        // Per-project value can be a comma-separated list of emails (multiple
                        // recipients at the EA company); render each as its own mailto link.
                        const raw = pea.submission_email || pea.employer_agents?.payment_submission_email || ''
                        const list = parseSubmissionEmails(raw)
                        if (list.length === 0) {
                          return <span style={{ color: 'var(--text3)', fontWeight: 400 }}>—</span>
                        }
                        return (
                          <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                            {list.map((e, i) => (
                              <a key={i} href={`mailto:${e}`}
                                style={{ fontWeight: 500, color: 'var(--blue)', textDecoration: 'none' }}
                                onMouseEnter={ev => ev.currentTarget.style.textDecoration = 'underline'}
                                onMouseLeave={ev => ev.currentTarget.style.textDecoration = 'none'}>
                                {e}
                              </a>
                            ))}
                          </span>
                        )
                      })()}
                    </td>
                    <td>
                      {can('manage_projects') && (
                        <div style={{ display: 'flex', gap: 4 }}>
                          <button className="btn btn-sm" onClick={() => openEditEAModal(pea)} title="Change who looks after this job, or the submission emails">
                            <IconEdit size={12}/>
                          </button>
                          <button className="btn btn-sm btn-danger" onClick={() => setConfirmRemoveEA(pea.id)} title="Remove EA from this project">
                            <IconTrash size={12}/>
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>}
      </div>
      )}

      {(activeTab === 'documents' || activeTab === 'hs') && <ProjectFileSearch projectId={id} isTender={project?.status === 'tender'} />}

      {activeTab === 'casestudy' && can('view_case_study') && project?.status !== 'tender' && (
        <CaseStudyPanel projectId={id} projectName={project?.project_name} canManage={can('manage_projects')} />
      )}

      {(activeTab === 'subcontractors' || activeTab === 'design_team') && (() => {
        const isDesignTeam = activeTab === 'design_team'
        const categoryKey = isDesignTeam ? 'design_team' : 'contractual_work'
        const catSubs = subs.filter(ps => {
          const c = ps.category && ps.category.trim() ? ps.category.trim() : 'contractual_work'
          return c === categoryKey
        })
        const catLabel = isDesignTeam ? 'Design Team' : 'Subcontractors'
        const catColor = isDesignTeam ? '#85B7EB' : '#97C459'
        const catBg = isDesignTeam ? '#042C53' : '#173404'
        return (
        <div>
          <div className="section-header">
            <div className="section-title">Assigned {catLabel}</div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn btn-sm" onClick={() => exportDirectoryPDF(categoryKey)}
                disabled={catSubs.length === 0 && (!isDesignTeam || (projectEAs || []).length === 0)}
                title={catSubs.length === 0 && (!isDesignTeam || (projectEAs || []).length === 0) ? 'Nothing to export yet' : 'Export as PDF'}>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ marginRight: 4 }}>
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                  <polyline points="7 10 12 15 17 10"/>
                  <line x1="12" y1="15" x2="12" y2="3"/>
                </svg>
                {isDesignTeam ? 'Export Project Directory PDF' : 'Export Packages Procured PDF'}
              </button>
              {(can('manage_projects') || can('manage_subcontractors')) && (
                <button className="btn btn-primary btn-sm" onClick={() => { setAssignForm(f => ({ ...f, category: categoryKey })); setShowAssignSub(true) }}>
                  <IconPlus size={13} /> Assign {catLabel === 'Subcontractors' ? 'Subcontractor' : 'Design Team'}
                </button>
              )}
            </div>
          </div>

          {catSubs.length === 0 ? (
            <div className="card card-pad" style={{ textAlign: 'center', color: 'var(--text3)', fontSize: 14 }}>No {catLabel.toLowerCase()} assigned to this project yet.</div>
          ) : (
            <>
              <div style={{ marginBottom: 16 }}>
                <div className="table-wrap">
                  <table>
                    <thead><tr><th>Company</th><th>Trade on Project</th><th>Start</th><th>End</th>{can('view_project_value') && <><th>Order Value</th><th>Variation</th><th>Total</th></>}<th>Status</th><th></th></tr></thead>
                    <tbody>
                      {catSubs.map(ps => {
                        const isExpanded = expandedSubId === ps.id
                        const colCount = 6 + (can('view_project_value') ? 3 : 0)
                        return (
                        <Fragment key={ps.id}>
                        <tr style={{ background: isExpanded ? 'var(--surface2)' : undefined }}>
                          <td>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <div style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 8, flex: 1 }} onClick={() => setExpandedSubId(isExpanded ? null : ps.id)}>
                                <Avatar name={ps.subcontractors?.company_name} size="sm" />
                                <div>
                                  <div style={{ fontWeight: 600 }}>{ps.subcontractors?.company_name}</div>
                                  {/* Clear, tappable toggle for this subcontractor's documents
                                      (replaces the tiny arrow). */}
                                  <button type="button" className={`sub-docs-toggle${isExpanded ? ' open' : ''}`}
                                    aria-expanded={isExpanded}
                                    onClick={e => { e.stopPropagation(); setExpandedSubId(isExpanded ? null : ps.id) }}>
                                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
                                    Documents
                                    <span className="sub-docs-count">{subFiles.filter(f => f.project_sub_id === ps.id).length}</span>
                                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" style={{ transform: isExpanded ? 'rotate(180deg)' : 'none', transition: 'transform .15s' }}><polyline points="6 9 12 15 18 9"/></svg>
                                  </button>
                                </div>
                              </div>
                              <span
                                onClick={e => { e.stopPropagation(); navigate(`/subcontractors/${ps.subcontractors?.id}`, { state: { from: `/projects/${id}` } }) }}
                                style={{ fontSize: 11, color: 'var(--accent)', cursor: 'pointer', whiteSpace: 'nowrap', padding: '2px 6px', borderRadius: 4, border: '0.5px solid var(--accent)', fontWeight: 500 }}>
                                View Profile
                              </span>
                            </div>
                          </td>
                          <td>{ps.subcontractors?.trade || ps.trade_on_project}</td>
                          <td className="td-muted">{formatDate(ps.start_date)}</td>
                          <td className="td-muted">{formatDate(ps.end_date)}</td>
                          {can('view_project_value') && (
                          <>
                          <td style={{ fontWeight: 500, whiteSpace: 'nowrap' }}>{ps.contract_value ? formatMoney(ps.contract_value) : (
                            can('manage_projects') ? (
                              <button className="btn btn-sm" style={{ fontSize: 11, padding: '2px 8px' }} onClick={e => { e.stopPropagation(); setShowOrderValue(ps); setOrderValueForm('') }}>
                                + Add
                              </button>
                            ) : <span style={{ color: 'var(--text3)' }}>—</span>
                          )}</td>
                          <td>
                            {ps.variation_amount > 0 ? (
                              <div>
                                <span style={{ color: 'var(--amber)', fontWeight: 600, whiteSpace: 'nowrap' }}>+{formatMoney(ps.variation_amount)}</span>
                                {ps.variation_notes && ps.variation_notes.split('\n').map((line, i) => (
                                  <div key={i} style={{ fontSize: 11, color: 'var(--text2)', marginTop: 2 }}>{line}</div>
                                ))}
                              </div>
                            ) : (
                              can('manage_projects') && (
                                <button className="btn btn-sm" style={{ fontSize: 11, padding: '2px 8px' }} onClick={e => { e.stopPropagation(); setShowVariation(ps); setVariationForm({ amount: '', notes: '' }) }}>
                                  + Add
                                </button>
                              )
                            )}
                          </td>
                          <td style={{ fontWeight: 600, whiteSpace: 'nowrap', color: (parseFloat(ps.contract_value)||0) + (parseFloat(ps.variation_amount)||0) > 0 ? 'var(--text)' : 'var(--text3)' }}>
                            {(parseFloat(ps.contract_value)||0) + (parseFloat(ps.variation_amount)||0) > 0
                              ? formatMoney((parseFloat(ps.contract_value)||0) + (parseFloat(ps.variation_amount)||0))
                              : '—'}
                          </td>
                          </>
                          )}
                          <td><CompletedBadge ps={ps} canManage={can('manage_projects')} onAddProof={setCompleteSub} /></td>
                          <td>
                            <div style={{ display: 'flex', gap: 4 }}>
                              {can('manage_projects') && (
                                <button className="btn btn-sm" style={{ fontSize: 11, padding: '2px 8px' }} title="Edit assignment"
                                  onClick={e => {
                                    e.stopPropagation()
                                    setEditAssignForm({
                                      trade_on_project: ps.trade_on_project || '',
                                      start_date: ps.start_date ? ps.start_date.substring(0, 10) : '',
                                      end_date: ps.end_date ? ps.end_date.substring(0, 10) : '',
                                      contract_value: ps.contract_value != null ? String(ps.contract_value) : '',
                                      status: ps.status || 'active',
                                    })
                                    setShowEditAssign(ps)
                                  }}>
                                  <IconEdit size={12} />
                                </button>
                              )}
                              {can('manage_projects') && ps.variation_amount > 0 && (
                                <button className="btn btn-sm" style={{ fontSize: 11, padding: '2px 8px' }} title="Add variation" onClick={e => { e.stopPropagation(); setShowVariation(ps); setVariationForm({ amount: '', notes: '' }) }}>
                                  +VAR
                                </button>
                              )}
                              {can('manage_projects') && <button className="btn btn-sm btn-danger" onClick={() => setConfirmRemove(ps.id)}><IconTrash size={12}/></button>}
                            </div>
                          </td>
                        </tr>
                        {isExpanded && (
                          <tr>
                            <td colSpan={colCount} style={{ padding: 0, background: 'var(--surface2)' }}>
                              <SubcontractorDocs projectId={id} projectSubId={ps.id} subFiles={subFiles.filter(f => f.project_sub_id === ps.id)} onReload={load} canManage={can('manage_projects') || can('manage_documents')} />
                            </td>
                          </tr>
                        )}
                        </Fragment>
                      )})}
                    </tbody>
                  </table>
                </div>
              </div>
              {can('view_project_value') && catSubs.length > 1 && (() => {
                const totalOrder = catSubs.reduce((s, ps) => s + (parseFloat(ps.contract_value)||0), 0)
                const totalVar = catSubs.reduce((s, ps) => s + (parseFloat(ps.variation_amount)||0), 0)
                const totalAll = totalOrder + totalVar
                return (
                  <div style={{ display: 'flex', gap: 16, justifyContent: 'flex-end', padding: '12px 0', borderTop: '2px solid var(--border)', marginTop: 8 }}>
                    <div style={{ fontSize: 13, color: 'var(--text2)' }}>Total Order: <span style={{ fontWeight: 700, color: 'var(--text)' }}>{formatMoney(totalOrder)}</span></div>
                    {totalVar > 0 && <div style={{ fontSize: 13, color: 'var(--amber)' }}>Variations: <span style={{ fontWeight: 700 }}>+{formatMoney(totalVar)}</span></div>}
                    <div style={{ fontSize: 13, color: 'var(--green)' }}>Grand Total: <span style={{ fontWeight: 700 }}>{formatMoney(totalAll)}</span></div>
                  </div>
                )
              })()}
            </>
          )}
        </div>
      )})()}

      {activeTab === 'drawings' && (
        <DesignLink projectId={id} canManage={can('manage_projects')}
          onOpenDocuments={() => setActiveTab('documents')} />
      )}

      {activeTab === 'documents' && (
        <div>
          {/* Project Documentation folder system */}
          <ProjectDocumentation projectId={id} projectName={project?.project_name} projectStatus={project?.status} />
          <FilingRecord projectId={id} projectName={project?.project_name} />
        </div>
      )}

      {activeTab === 'procurement' && project.division !== 'fitout' && (
        <ProcurementTab
          projectId={id}
          project={project}
          appointed={(subs || []).map(ps => ({
            company: ps.subcontractors?.company_name || '',
            // Match on BOTH the company's recorded trade AND the role on this
            // project (design team rows usually carry their role here, e.g.
            // "Architect", "Structural engineer"). Joined so either can match.
            trade: [ps.subcontractors?.trade, ps.trade_on_project].filter(Boolean).join(' '),
            category: ps.category || 'contractual_work',
          })).filter(a => a.company)}
        />
      )}

      {activeTab === 'ccg_team' && (() => {
        // Sort team members by role hierarchy (position_order asc), then
        // by created_at within each role. Compact list view renders one
        // row per person with the role as a colored pill — no grouping
        // panels needed.
        const sorted = [...team].sort((a, b) => {
          if (a.position_order !== b.position_order) return a.position_order - b.position_order
          return new Date(a.created_at) - new Date(b.created_at)
        })
        return (
        <div>
          <div className="section-header">
            <div className="section-title">CCG Project Team</div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn btn-sm" onClick={exportCCGTeamPDF}
                disabled={team.length === 0}
                title={team.length === 0 ? 'Nothing to export yet' : 'Export team as PDF'}>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ marginRight: 4 }}>
                  <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                  <polyline points="7 10 12 15 17 10"/>
                  <line x1="12" y1="15" x2="12" y2="3"/>
                </svg>
                Export Team PDF
              </button>
              {can('manage_projects') && (
                <button className="btn btn-primary btn-sm" onClick={() => openTeamModal(null)}>
                  <IconPlus size={13} /> Add Team Member
                </button>
              )}
            </div>
          </div>

          {team.length === 0 ? (
            <div className="card card-pad" style={{ textAlign: 'center', color: 'var(--text3)', fontSize: 14 }}>
              No team members assigned yet. Click <strong>Add Team Member</strong> to get started.
            </div>
          ) : (
            <div className="card card-pad" style={{ padding: 0, overflow: 'hidden' }}>
              {/* Compact list view — all team members in a single table
                  sorted by role hierarchy (position_order). No more
                  per-role panels. Each row is one person; role is shown
                  as a small pill. Edit + Delete buttons inline at right.
                  Mirrors the look of the External Users table on Settings. */}
              <div className="table-wrap">
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead>
                    <tr>
                      <th style={{ textAlign: 'left' }}>Name</th>
                      <th style={{ textAlign: 'left' }}>Role</th>
                      <th style={{ textAlign: 'left' }}>Email</th>
                      <th style={{ textAlign: 'left' }}>Phone</th>
                      {can('manage_projects') && <th style={{ width: 130 }}></th>}
                    </tr>
                  </thead>
                  <tbody>
                    {sorted.map(m => (
                      <tr key={m.id}>
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                            <Avatar name={m.name} size="sm" />
                            <div style={{ fontWeight: 500, fontSize: 14 }}>{m.name}</div>
                          </div>
                        </td>
                        <td>
                          <RoleHierarchyPill role={m.role} positionOrder={m.position_order} />
                        </td>
                        <td className="td-muted">
                          {m.email
                            ? <a href={`mailto:${m.email}`} style={{ color: 'var(--text2)', textDecoration: 'none' }}>{m.email}</a>
                            : <span style={{ color: 'var(--text3)', fontStyle: 'italic' }}>—</span>
                          }
                        </td>
                        <td className="td-muted">
                          {m.phone || <span style={{ color: 'var(--text3)', fontStyle: 'italic' }}>—</span>}
                        </td>
                        {can('manage_projects') && (
                          <td>
                            <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                              <button className="btn btn-sm" onClick={() => openTeamModal(m)}>
                                <IconEdit size={11} /> Edit
                              </button>
                              <button
                                className="btn btn-sm btn-danger"
                                onClick={() => setConfirmRemoveTeam(m.id)}
                                title={`Remove ${m.name}`}
                              >
                                <IconTrash size={11} />
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
        )
      })()}


      {/* Variation Modal */}
      {showVariation && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}
          onClick={() => setShowVariation(null)}>
          <div style={{ background: 'var(--surface)', borderRadius: 'var(--radius-lg)', padding: 24, width: '100%', maxWidth: 440, boxShadow: '0 8px 32px rgba(0,0,0,0.2)' }}
            onClick={e => e.stopPropagation()}>
            <h3 style={{ fontSize: 15, fontWeight: 600, marginBottom: 4 }}>Add Variation</h3>
            <div style={{ fontSize: 14, color: 'var(--text2)', marginBottom: 20 }}>
              {showVariation.subcontractors?.company_name} · Current order: {formatMoney(showVariation.contract_value)}
              {showVariation.variation_amount > 0 && <> · Existing variation: <span style={{ color: 'var(--amber)' }}>+{formatMoney(showVariation.variation_amount)}</span></>}
            </div>
            {showVariation.variation_notes && (
              <div style={{ background: 'var(--surface2)', borderRadius: 'var(--radius)', padding: '10px 14px', fontSize: 13, color: 'var(--text2)', marginBottom: 16, maxHeight: 100, overflowY: 'auto' }}>
                <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text3)', marginBottom: 4 }}>VARIATION HISTORY</div>
                {showVariation.variation_notes.split('\n').map((line, i) => <div key={i}>{line}</div>)}
              </div>
            )}
            <Field label="Variation Amount (£) *">
              <input type="number" step="0.01" inputMode="decimal" value={variationForm.amount} onChange={e => setVariationForm(f => ({ ...f, amount: e.target.value }))}
                placeholder="e.g. 5000" autoFocus />
            </Field>
            <div style={{ marginTop: 12 }}>
              <Field label="Description (optional)">
                <input value={variationForm.notes} onChange={e => setVariationForm(f => ({ ...f, notes: e.target.value }))}
                  placeholder="e.g. Additional groundworks due to unforeseen conditions" />
              </Field>
            </div>
            {variationForm.amount && (
              <div style={{ background: 'var(--amber-bg)', border: '1px solid var(--amber-border)', borderRadius: 'var(--radius)', padding: '10px 14px', fontSize: 14, marginTop: 12 }}>
                <div style={{ color: 'var(--amber)', fontWeight: 600 }}>New total for {showVariation.subcontractors?.company_name}:</div>
                <div style={{ fontSize: 16, fontWeight: 700, marginTop: 2 }}>
                  {formatMoney((parseFloat(showVariation.contract_value)||0) + (parseFloat(showVariation.variation_amount)||0) + (parseFloat(variationForm.amount)||0))}
                </div>
              </div>
            )}
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 20 }}>
              <button className="btn" onClick={() => setShowVariation(null)}>Cancel</button>
              <button className="btn btn-primary" onClick={saveVariation} disabled={savingVariation || !variationForm.amount}>
                {savingVariation ? 'Saving...' : 'Save Variation'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Order Value Modal */}
      {showOrderValue && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 999, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}
          onClick={() => setShowOrderValue(null)}>
          <div style={{ background: 'var(--surface)', borderRadius: 'var(--radius-lg)', padding: 24, width: '100%', maxWidth: 440, boxShadow: '0 8px 32px rgba(0,0,0,0.2)' }}
            onClick={e => e.stopPropagation()}>
            <h3 style={{ fontSize: 15, fontWeight: 600, marginBottom: 4 }}>Add Order Value</h3>
            <div style={{ fontSize: 14, color: 'var(--text2)', marginBottom: 20 }}>
              {showOrderValue.subcontractors?.company_name}
            </div>
            <Field label="Order Value (£) *">
              <input type="number" step="0.01" inputMode="decimal" value={orderValueForm} onChange={e => setOrderValueForm(e.target.value)}
                placeholder="e.g. 50000.00" autoFocus />
            </Field>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 20 }}>
              <button className="btn" onClick={() => setShowOrderValue(null)}>Cancel</button>
              <button className="btn btn-primary" onClick={saveOrderValue} disabled={savingOrderValue || !orderValueForm}>
                {savingOrderValue ? 'Saving...' : 'Save Order Value'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Assignment Modal */}
      <Modal open={!!showEditAssign} onClose={() => setShowEditAssign(null)} title={showEditAssign ? `Edit: ${showEditAssign.subcontractors?.company_name}` : 'Edit Assignment'} size="sm"
        footer={<>
          <button className="btn" onClick={() => setShowEditAssign(null)}>Cancel</button>
          <button className="btn btn-primary" onClick={saveEditAssign} disabled={savingEditAssign}>
            {savingEditAssign ? 'Saving…' : editAssignForm.status === 'completed' && showEditAssign?.status !== 'completed' ? 'Save & add certificate' : 'Save Changes'}
          </button>
        </>}>
        <div className="form-grid">
          <div className="full">
            <Field label="Trade on Project">
              <input value={editAssignForm.trade_on_project} onChange={e => setEditAssignForm(f => ({ ...f, trade_on_project: e.target.value }))} placeholder="e.g. Electrical" />
            </Field>
          </div>
          <Field label="Start Date">
            <input type="date" value={editAssignForm.start_date} onChange={e => setEditAssignForm(f => ({ ...f, start_date: e.target.value }))} />
          </Field>
          <Field label="End Date">
            <input type="date" value={editAssignForm.end_date} onChange={e => setEditAssignForm(f => ({ ...f, end_date: e.target.value }))} />
          </Field>
          {can('view_project_value') && (
            <div className="full">
              <Field label="Order Value (£)">
                <input type="number" value={editAssignForm.contract_value} onChange={e => setEditAssignForm(f => ({ ...f, contract_value: e.target.value }))} placeholder="e.g. 50000.00" min="0" step="0.01" inputMode="decimal" />
              </Field>
            </div>
          )}
          <div className="full">
            <Field label="Status">
              <select value={editAssignForm.status} onChange={e => setEditAssignForm(f => ({ ...f, status: e.target.value }))}>
                <option value="active">Active</option>
                <option value="completed">Completed</option>
                <option value="on_hold">On Hold</option>
                <option value="cancelled">Cancelled</option>
              </select>
            </Field>
            {editAssignForm.status === 'completed' && showEditAssign?.status !== 'completed' && (
              <div className="cc-next">Next you'll upload the final account signed by both parties — it's checked before the status changes.</div>
            )}
          </div>
          {showEditAssign && showEditAssign.variation_amount > 0 && (
            <div className="full" style={{ background: 'var(--amber-bg)', border: '1px solid var(--amber-border)', borderRadius: 'var(--radius)', padding: '10px 12px', fontSize: 13, color: 'var(--text2)' }}>
              <div style={{ fontWeight: 600, color: 'var(--amber)', marginBottom: 2 }}>Note: Variation of +{formatMoney(showEditAssign.variation_amount)} is attached to this assignment.</div>
              <div>Use the +VAR button on the row to manage variations separately.</div>
            </div>
          )}
        </div>
      </Modal>

      {completeSub && <SubCompletionModal ps={completeSub} project={project} onClose={() => setCompleteSub(null)} onDone={() => { setCompleteSub(null); load() }} />}

      {activeTab === 'contract' && (
        <JobContract projectId={id} project={project} onChanged={load} />
      )}

      {activeTab === 'quotes' && project.division !== 'fitout' && (
        <ProjectQuotesTab projectId={id} />
      )}

      {activeTab === 'hs' && can('view_hs_handover') && project?.status !== 'tender' && (
        project.division === 'fitout'
          ? <FitOutHandover projectId={id} projectName={project?.project_name} />
          : <><HandoverFile projectId={id} project={project} />
              <FilingRecord projectId={id} projectName={project?.project_name} area="handover" /></>
      )}

      {showEdit && <ProjectModal project={project} onClose={() => setShowEdit(false)} onSaved={() => { setShowEdit(false); load() }} />}

      <Modal open={showAssignSub} onClose={() => setShowAssignSub(false)} title="Assign Subcontractor" size="sm"
        footer={<><button className="btn" onClick={() => setShowAssignSub(false)}>Cancel</button><button className="btn btn-primary" onClick={assignSub}>Assign</button></>}>
        <div className="form-grid">
          <div className="full"><Field label="Subcontractor *"><select value={assignForm.subcontractor_id} onChange={e => {
            const selected = allSubs.find(s => s.id === e.target.value)
            setAssignForm(f => ({ ...f, subcontractor_id: e.target.value, trade_on_project: selected?.trade || '' }))
          }}><option value="">Select…</option>{allSubs.filter(s => !subs.find(ps => ps.subcontractors?.id === s.id)).map(s => <option key={s.id} value={s.id}>{s.company_name} – {s.trade}</option>)}</select></Field></div>
          <div className="full"><Field label="Category *"><select value={assignForm.category} onChange={e => setAssignForm(f => ({ ...f, category: e.target.value }))}>
            <option value="design_team">Design Team</option>
            <option value="contractual_work">Contractual Work</option>
          </select></Field></div>
          <Field label="Start Date"><input type="date" value={assignForm.start_date} onChange={e => setAssignForm(f => ({ ...f, start_date: e.target.value }))} /></Field>
          <Field label="End Date"><input type="date" value={assignForm.end_date} onChange={e => setAssignForm(f => ({ ...f, end_date: e.target.value }))} /></Field>
          <div className="full"><Field label="Order Value (£)"><input type="number" step="0.01" inputMode="decimal" value={assignForm.contract_value} onChange={e => setAssignForm(f => ({ ...f, contract_value: e.target.value }))} placeholder="e.g. 50000.00" /></Field></div>
        </div>
      </Modal>

      <ConfirmDialog open={!!confirmRemove} onClose={() => setConfirmRemove(null)} onConfirm={() => removeSub(confirmRemove)} title="Remove subcontractor" message="Remove this subcontractor from the project? Their profile and documents are not affected." danger />

      {/* Assign EA Modal */}
      <Modal open={showAssignEA} onClose={() => setShowAssignEA(false)} title="Assign Employers Agent" size="md"
        footer={<><button className="btn" onClick={() => setShowAssignEA(false)}>Cancel</button><button className="btn btn-primary" onClick={assignEA} disabled={!eaAssignForm.ea_id}>Assign</button></>}>
        <div className="form-grid">
          <div className="full"><Field label="Employers Agent *"><select value={eaAssignForm.ea_id} onChange={e => {
            const sel = allEAs.find(ea => ea.id === e.target.value)
            const main = (eaContacts[e.target.value] || []).find(c => c.is_primary)
            setEaAssignForm(f => ({ ...f, ea_id: e.target.value, submission_email: sel?.payment_submission_email || '', contact_ids: main ? [main.id] : [] }))
          }}><option value="">Select EA…</option>{allEAs.filter(ea => !projectEAs.find(p => p.ea_id === ea.id)).map(ea => <option key={ea.id} value={ea.id}>{ea.company_name}</option>)}</select></Field></div>
          {eaAssignForm.ea_id && <div className="full"><Field label="Who looks after this job?">
            <ContactPicker eaId={eaAssignForm.ea_id} contacts={eaContacts[eaAssignForm.ea_id] || []} value={eaAssignForm.contact_ids}
              onChange={ids => setEaAssignForm(f => ({ ...f, contact_ids: ids }))}
              onAdded={c => setEaContacts(m => ({ ...m, [c.ea_id]: [...(m[c.ea_id] || []), c] }))} pendingRef={eaPending} />
          </Field></div>}
          <div className="full"><Field label="Submission Email(s) for this project">
            <input type="text" value={eaAssignForm.submission_email} onChange={e => setEaAssignForm(f => ({ ...f, submission_email: e.target.value }))} placeholder="e.g. john@ea.co.uk, sarah@ea.co.uk" />
            <div style={{ fontSize: 12, color: 'var(--text3)', marginTop: 4 }}>
              Separate multiple emails with commas. Leave blank to use the EA's default submission email.
            </div>
          </Field></div>
        </div>
      </Modal>

      <ConfirmDialog open={!!confirmRemoveEA} onClose={() => setConfirmRemoveEA(null)} onConfirm={() => removeEA(confirmRemoveEA)} title="Remove Employers Agent" message="Remove this EA from the project?" danger />

      {/* Edit EA assignment — change the per-project submission email list.
          The EA company itself is not editable here (use remove + re-assign
          for that). Modal shows the EA name in the title for context. */}
      <Modal open={!!showEditEA} onClose={() => { setShowEditEA(null); setEditEAForm({ submission_email: '', contact_ids: [] }) }}
        title={showEditEA ? `Edit: ${showEditEA.employer_agents?.company_name || 'EA'}` : 'Edit EA'} size="md"
        footer={
          <>
            <button className="btn" onClick={() => { setShowEditEA(null); setEditEAForm({ submission_email: '', contact_ids: [] }) }}>Cancel</button>
            <button className="btn btn-primary" onClick={saveEditEA} disabled={savingEditEA}>
              {savingEditEA ? 'Saving…' : 'Save'}
            </button>
          </>
        }>
        <div className="form-grid">
          {showEditEA && <div className="full"><Field label="Who looks after this job?">
            <ContactPicker eaId={showEditEA.ea_id} contacts={eaContacts[showEditEA.ea_id] || []} value={editEAForm.contact_ids}
              onChange={ids => setEditEAForm(f => ({ ...f, contact_ids: ids }))}
              onAdded={c => setEaContacts(m => ({ ...m, [c.ea_id]: [...(m[c.ea_id] || []), c] }))} pendingRef={eaPending} />
          </Field></div>}
          <div className="full"><Field label="Submission Email(s) for this project">
            <input type="text" value={editEAForm.submission_email}
              onChange={e => setEditEAForm(f => ({ ...f, submission_email: e.target.value }))}
              placeholder="e.g. john@ea.co.uk, sarah@ea.co.uk" autoFocus />
            <div style={{ fontSize: 12, color: 'var(--text3)', marginTop: 4 }}>
              Separate multiple emails with commas. Leave blank to use the EA's default submission email
              {showEditEA?.employer_agents?.payment_submission_email && (
                <> (<span style={{ fontFamily: 'monospace' }}>{showEditEA.employer_agents.payment_submission_email}</span>)</>
              )}.
            </div>
          </Field></div>
        </div>
      </Modal>

      {showEAProfile && <EAModal ea={showEAProfile} onClose={() => setShowEAProfile(null)} onSaved={() => { setShowEAProfile(null); load() }} />}

      {/* CCG Team — Add / Edit Team Member modal */}
      <Modal open={showTeamModal} onClose={() => { setShowTeamModal(false); setEditingTeamMember(null) }}
        title={editingTeamMember ? 'Edit Team Member' : 'Add Team Member'} size="sm"
        footer={
          <>
            <button className="btn" onClick={() => { setShowTeamModal(false); setEditingTeamMember(null) }}>Cancel</button>
            <button className="btn btn-primary" onClick={saveTeamMember} disabled={savingTeam || !teamForm.name.trim()}>
              {savingTeam ? 'Saving…' : (editingTeamMember ? 'Save' : 'Add')}
            </button>
          </>
        }>
        <div className="form-grid">
          <div className="full"><Field label="Full Name *">
            <input value={teamForm.name} onChange={e => setTeamForm(f => ({ ...f, name: e.target.value }))}
              placeholder="e.g. John Smith" autoFocus />
          </Field></div>
          <div className="full"><Field label="Role *">
            <select value={teamForm.role} onChange={e => setTeamForm(f => ({ ...f, role: e.target.value }))}>
              {CCG_TEAM_ROLES.map(r => <option key={r.value} value={r.value}>{r.value}</option>)}
            </select>
          </Field></div>
          <Field label="Email">
            <input type="email" value={teamForm.email} onChange={e => setTeamForm(f => ({ ...f, email: e.target.value }))}
              placeholder="john@cltd.co.uk" />
          </Field>
          <Field label="Telephone">
            <input value={teamForm.phone} onChange={e => setTeamForm(f => ({ ...f, phone: e.target.value }))}
              placeholder="07xxx xxxxxx" />
          </Field>
        </div>
      </Modal>

      <ConfirmDialog open={!!confirmRemoveTeam} onClose={() => setConfirmRemoveTeam(null)}
        onConfirm={() => removeTeamMember(confirmRemoveTeam)}
        title="Remove team member" message="Remove this team member from the project?" danger />
      </Suspense>
    </div>
  )
}

// ── Case Study Panel ─────────────────────────────────────────
// Lightweight wrapper shown in the Case Study tab. Detects if a case
// study exists for this project; shows "Create" or summary card,
// opens CaseStudyEditor in a fullscreen overlay.
function CaseStudyPanel({ projectId, canManage }) {
  // Upload-only for now: the finished case study PDF is attached here.
  // The auto-generated builder (CaseStudyEditor) is retired from the UI —
  // its component and any saved case_studies rows are left untouched.
  return (
    <div>
      <div className="section-header" style={{ marginBottom: 16 }}>
        <div>
          <div className="section-title">Case Study</div>
          <div style={{ fontSize: 13, color: 'var(--text3)', marginTop: 2 }}>Upload the finished case study for this project.</div>
        </div>
      </div>
      <CaseStudyUploads projectId={projectId} canManage={canManage} />
    </div>
  )
}


// ── Programme Card Component ─────────────────────────────────
function ProgrammeCard({ prog, onDownload, onDelete, canDelete }) {
  const [pdfThumb, setPdfThumb] = useState(null)
  const [loadingThumb, setLoadingThumb] = useState(false)
  const [viewUrl, setViewUrl] = useState(null)
  const isPdf = prog.file_type === 'pdf'
  const isMpp = prog.file_type === 'mpp'

  useEffect(() => {
    if (!isPdf) return
    setLoadingThumb(true)
    supabase.storage.from('company-docs').createSignedUrl(prog.storage_path, 3600)
      .then(({ data }) => {
        if (data?.signedUrl) { setPdfThumb(data.signedUrl); setViewUrl(data.signedUrl) }
        setLoadingThumb(false)
      })
  }, [prog.storage_path, isPdf])

  async function openView() {
    if (viewUrl) { window.open(viewUrl, '_blank'); return }
    const { data } = await supabase.storage.from('company-docs').createSignedUrl(prog.storage_path, 3600)
    if (data?.signedUrl) { setViewUrl(data.signedUrl); window.open(data.signedUrl, '_blank') }
  }

  const fileSize = prog.file_size ? (prog.file_size / 1024 / 1024).toFixed(1) + ' MB' : ''

  return (
    <div style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius-lg)', overflow: 'hidden', background: 'var(--surface)' }}>
      {/* Thumbnail area — larger than company docs */}
      <div style={{ height: 180, background: 'var(--surface2)', position: 'relative', overflow: 'hidden', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        {isPdf && pdfThumb ? (
          <iframe
            src={`${pdfThumb}#page=1&zoom=page-fit&toolbar=0&navpanes=0&scrollbar=0`}
            style={{ width: '100%', height: '100%', border: 'none', pointerEvents: 'none' }}
            title={prog.file_name}
          />
        ) : isPdf && loadingThumb ? (
          <div style={{ color: 'var(--text3)', fontSize: 13 }}>Loading preview...</div>
        ) : isMpp ? (
          <div style={{ textAlign: 'center', padding: 20 }}>
            <div style={{ width: 56, height: 56, background: '#1a73e8', borderRadius: 'var(--radius)', margin: '0 auto 10px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none"><rect x="3" y="3" width="18" height="18" rx="2" fill="white" fillOpacity=".2"/><path d="M7 8h10M7 12h6M7 16h8" stroke="white" strokeWidth="1.5" strokeLinecap="round"/></svg>
            </div>
            <div style={{ fontSize: 13, fontWeight: 700, color: '#1a73e8' }}>Microsoft Project</div>
            <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 3 }}>.{prog.file_name.split('.').pop().toUpperCase()} file</div>
          </div>
        ) : (
          <div style={{ textAlign: 'center', padding: 20 }}>
            <div style={{ width: 56, height: 56, background: 'var(--surface3, var(--border))', borderRadius: 'var(--radius)', margin: '0 auto 10px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" stroke="var(--text3)" strokeWidth="1.5"/><polyline points="14 2 14 8 20 8" stroke="var(--text3)" strokeWidth="1.5"/></svg>
            </div>
            <div style={{ fontSize: 12, color: 'var(--text3)' }}>{prog.file_name.split('.').pop().toUpperCase()} file</div>
          </div>
        )}
        {/* Overlay download button */}
        <button onClick={onDownload} style={{ position: 'absolute', top: 8, right: 8, background: 'rgba(0,0,0,0.55)', border: 'none', borderRadius: 'var(--radius)', padding: '4px 8px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4 }}>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
          <span style={{ fontSize: 12, color: 'white', fontWeight: 600 }}>Download</span>
        </button>
      </div>
      {/* Footer */}
      <div style={{ padding: '10px 12px' }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginBottom: 2 }}>{prog.file_name}</div>
        {fileSize && <div style={{ fontSize: 12, color: 'var(--text3)', marginBottom: 8 }}>{fileSize}</div>}
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <button className="btn btn-sm" style={{ flex: 1, fontSize: 12, padding: '5px 6px' }} onClick={openView}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ marginRight: 4 }}><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
            {isMpp ? 'Download to View' : 'View'}
          </button>
          <button className="btn btn-sm" style={{ fontSize: 12, padding: '5px 8px' }} onClick={onDownload} title="Download">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
          </button>
          {canDelete && (
            <button className="btn btn-sm btn-danger" style={{ fontSize: 12, padding: '5px 8px' }} onClick={onDelete}>✕</button>
          )}
        </div>
      </div>
    </div>
  )
}

// ─── RoleHierarchyPill ────────────────────────────────────────────────
//
// Small color-coded pill showing a CCG team member's role. Uses the
// shared Pill component which is theme-aware via CSS variables — works
// in both light and dark themes (the previous hardcoded RGB colors were
// dark-on-dark in dark mode and unreadable). Falls back to gray for
// unrecognised roles.
const ROLE_PILL_CLASSES = {
  'Project Director':       'pill-purple',
  'Operations Manager':     'pill-green',
  'Project Manager':        'pill-blue',
  'Site Manager':           'pill-amber',
  'Assistant Site Manager': 'pill-amber',
  'Quantity Surveyor':      'pill-green',
  'Design Manager':         'pill-purple',
  'H&S Officer':            'pill-red',
  'Document Controller':    'pill-blue',
}

function RoleHierarchyPill({ role }) {
  const cls = ROLE_PILL_CLASSES[role] || 'pill-gray'
  return <Pill cls={cls}>{role}</Pill>
}
