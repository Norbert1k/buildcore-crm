import { addedByAgent, missingDetails } from '../lib/companyDetails'
import { useEffect, useState } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { SUB_STATUSES, TRADES, DESIGN_TEAM_TRADES, subDocSummary, initials, avatarColor, sortBy } from '../lib/utils'
import { Avatar, Pill, Spinner, EmptyState, IconPlus, IconSearch, IconEdit, IconTrash, ConfirmDialog } from '../components/ui'
import { RatingBadge } from '../components/PerformanceTab'
import { useAuth } from '../lib/auth'
import { useNav, useAllowedSubIds } from '../lib/access'
import SubcontractorModal from '../components/SubcontractorModal'
import EAModal from '../components/EAModal'
import { loadEAContacts } from '../components/EAContacts'
import Documents from './Documents'

// ── Employers Agent List ─────────────────────────────────────
function EmployersAgentTab() {
  const [eas, setEas] = useState([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [showModal, setShowModal] = useState(false)
  const [editing, setEditing] = useState(null)
  const [confirmDelete, setConfirmDelete] = useState(null)
  const { can, division } = useAuth()
  const [people, setPeople] = useState({})   // { ea_id: [people at the firm] }

  // Reload when the division switches — the EA firms list is divisional,
  // so flipping Construction ⇄ Fit-Out must refetch, not show stale rows.
  useEffect(() => { load() }, [division])

  async function load() {
    setLoading(true)
    const { data } = await supabase.from('employer_agents').select('*').eq('division', division).order('company_name')
    setEas(sortBy(data || [], 'company_name'))
    loadEAContacts((data || []).map(e => e.id)).then(setPeople)
    setLoading(false)
  }

  async function deleteEA(id) {
    await supabase.from('employer_agents').delete().eq('id', id)
    setConfirmDelete(null)
    load()
  }

  const list = search
    ? eas.filter(e => e.company_name?.toLowerCase().includes(search.toLowerCase()) || e.contact_name?.toLowerCase().includes(search.toLowerCase()) || (people[e.id] || []).some(c => c.name?.toLowerCase().includes(search.toLowerCase())))
    : eas

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
        <p style={{ color: 'var(--text2)', fontSize: 14 }}>{eas.length} registered employer{eas.length !== 1 ? 's' : ''} agent{eas.length !== 1 ? 's' : ''}</p>
        {can('manage_subcontractors') && (
          <button className="btn btn-primary" onClick={() => { setEditing(null); setShowModal(true) }}>
            <IconPlus size={14} /> Add EA
          </button>
        )}
      </div>

      <div style={{ marginBottom: 16 }}>
        <div className="search-wrap" style={{ position: 'relative' }}>
          <span className="search-icon" style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)' }}><IconSearch size={13} /></span>
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search EAs…" style={{ paddingLeft: 32, width: 260 }} />
        </div>
      </div>

      {loading ? <Spinner /> : list.length === 0 ? (
        <EmptyState icon="🏢" title="No Employers Agents" message={search ? 'Try adjusting your search.' : 'Add your first Employers Agent to get started.'}
          action={can('manage_subcontractors') && <button className="btn btn-primary" onClick={() => setShowModal(true)}><IconPlus size={14} /> Add EA</button>} />
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Company</th>
                <th>Contact</th>
                <th>Email</th>
                <th>Location</th>
                <th>Submission Email</th>
                <th>Status</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {list.map(ea => (
                <tr key={ea.id}>
                  <td>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <div style={{ width: 36, height: 36, borderRadius: '50%', background: '#E6F1FB', color: '#185FA5', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, fontWeight: 600, flexShrink: 0 }}>
                        {initials(ea.company_name)}
                      </div>
                      <div>
                        <div style={{ fontWeight: 500 }}>{ea.company_name}</div>
                        {ea.website && <div className="td-muted" style={{ fontSize: 12 }}>{ea.website.replace('https://','').replace('http://','')}</div>}
                      </div>
                    </div>
                  </td>
                  <td>
                    <div>{ea.contact_name || '—'}</div>
                    <div className="td-muted">{ea.phone || ''}</div>
                    {(people[ea.id]?.length || 0) > 1 && <div className="td-muted" title={people[ea.id].map(c => c.name).join(', ')}>+{people[ea.id].length - 1} more {people[ea.id].length === 2 ? 'person' : 'people'}</div>}
                  </td>
                  <td className="td-muted">{ea.email || '—'}</td>
                  <td className="td-muted">
                    {ea.city || ea.postcode ? (
                      <>
                        {ea.city || ''}{ea.city && ea.postcode ? ' · ' : ''}{ea.postcode || ''}
                      </>
                    ) : '—'}
                  </td>
                  <td>
                    {ea.payment_submission_email ? (
                      <span style={{ fontSize: 13, fontWeight: 500, color: 'var(--blue)' }}>{ea.payment_submission_email}</span>
                    ) : <span style={{ color: 'var(--text3)' }}>—</span>}
                  </td>
                  <td>
                    <Pill cls={ea.status === 'active' ? 'pill-green' : 'pill-gray'}>{ea.status === 'active' ? 'Active' : 'Inactive'}</Pill>
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: 6 }}>
                      {can('manage_subcontractors') && (
                        <button className="btn btn-sm" onClick={() => { setEditing(ea); setShowModal(true) }}><IconEdit size={13} /></button>
                      )}
                      {can('delete') && (
                        <button className="btn btn-sm btn-danger" onClick={() => setConfirmDelete(ea)}><IconTrash size={13} /></button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <ConfirmDialog
        open={!!confirmDelete}
        onClose={() => setConfirmDelete(null)}
        onConfirm={() => deleteEA(confirmDelete?.id)}
        title="Delete Employers Agent"
        message={`Are you sure you want to permanently delete ${confirmDelete?.company_name}? This cannot be undone.`}
        danger
      />
      {showModal && (
        <EAModal
          ea={editing}
          onClose={() => setShowModal(false)}
          onSaved={() => { setShowModal(false); load() }}
        />
      )}
    </div>
  )
}

// ── All Subcontractors List (existing code) ─────────────────
function AllSubcontractorsTab({ designTeam }) {
  const [subs, setSubs] = useState([])
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState('all')
  const [tradeFilter, setTradeFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [showModal, setShowModal] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(null)
  const [editing, setEditing] = useState(null)
  // Click-to-sort state for the table headers. Defaults to company_name
  // ascending — the order the list loaded in before sorting existed.
  const [sortKey, setSortKey] = useState('company_name')
  const [sortDir, setSortDir] = useState('asc')
  const navigate = useNavigate()
  const { can } = useAuth()
  const allowed = useAllowedSubIds()   // null = everyone; Set = site manager's project subs

  useEffect(() => { if (allowed !== undefined) load() }, [allowed])

  async function deleteSub(id) {
    await supabase.from('subcontractors').delete().eq('id', id)
    setConfirmDelete(null)
    load()
  }

  async function load() {
    setLoading(true)
    let query = supabase
      .from('subcontractors')
      .select('*, documents_with_status(id, expiry_date, status), performance_ratings(id, rating_type)')
      .order('company_name')
    if (designTeam) {
      query = query.in('category', ['design_team', 'both'])
    } else {
      query = query.in('category', ['subcontractor', 'both'])
    }
    const { data, error } = await query
    if (error) console.error('[Subcontractors] load error:', error)
    const rows = allowed ? (data || []).filter(s => allowed.has(String(s.id))) : (data || [])
    setSubs(sortBy(rows, 'company_name'))
    setLoading(false)
  }

  // Toggle sort: clicking the active column flips direction; a new column
  // sorts ascending.
  function toggleSort(key) {
    if (sortKey === key) {
      setSortDir(d => (d === 'asc' ? 'desc' : 'asc'))
    } else {
      setSortKey(key)
      setSortDir('asc')
    }
  }

  function filtered() {
    let list = subs
    if (filter === 'blacklisted') list = list.filter(s => s.blacklisted)
    else if (filter !== 'all') list = list.filter(s => s.status === filter && !s.blacklisted)
    else list = list.filter(s => !s.blacklisted) // hide blacklisted from "All" by default
    if (tradeFilter !== 'all') list = list.filter(s => s.trade === tradeFilter)
    if (search) {
      const q = search.toLowerCase()
      list = list.filter(s =>
        s.company_name.toLowerCase().includes(q) ||
        s.contact_name.toLowerCase().includes(q) ||
        s.trade.toLowerCase().includes(q) ||
        s.city?.toLowerCase().includes(q)
      )
    }
    // sortBy sorts ascending (nulls last); reverse for descending.
    const sorted = sortBy(list, sortKey)
    return sortDir === 'desc' ? sorted.reverse() : sorted
  }

  // Unique trades present in the current tab, alphabetical — used for the dropdown
  const availableTrades = [...new Set(subs.map(s => s.trade).filter(Boolean))].sort()

  const counts = {
    all: subs.filter(s => !s.blacklisted).length,
    active: subs.filter(s => s.status === 'active' && !s.blacklisted).length,
    approved: subs.filter(s => s.status === 'approved' && !s.blacklisted).length,
    on_hold: subs.filter(s => s.status === 'on_hold' && !s.blacklisted).length,
    inactive: subs.filter(s => s.status === 'inactive' && !s.blacklisted).length,
    blacklisted: subs.filter(s => s.blacklisted).length,
  }

  const list = filtered()

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
        <p style={{ color: 'var(--text2)', fontSize: 14 }}>{subs.length} registered {designTeam ? 'design team members' : 'contractors'}</p>
        {can('manage_subcontractors') && (
          <button className="btn btn-primary" onClick={() => { setEditing(null); setShowModal(true) }}>
            <IconPlus size={14} /> {designTeam ? 'Add Design Team' : 'Add Subcontractor'}
          </button>
        )}
      </div>

      <div style={{ display: 'flex', gap: 12, marginBottom: 16, flexWrap: 'wrap', alignItems: 'center' }}>
        <div className="search-wrap" style={{ position: 'relative' }}>
          <span className="search-icon" style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)' }}><IconSearch size={13} /></span>
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search by name, trade, city…" style={{ paddingLeft: 32, width: 260 }} />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ fontSize: 13, color: 'var(--text3)', fontWeight: 500 }}>Trade:</span>
          <select value={tradeFilter} onChange={e => setTradeFilter(e.target.value)}
            style={{ padding: '6px 10px', borderRadius: 'var(--radius)', border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', fontSize: 14, cursor: 'pointer', minWidth: 160 }}>
            <option value="all">All trades ({subs.length})</option>
            {availableTrades.map(t => (
              <option key={t} value={t}>
                {t} ({subs.filter(s => s.trade === t).length})
              </option>
            ))}
          </select>
          {tradeFilter !== 'all' && (
            <button onClick={() => setTradeFilter('all')} title="Clear trade filter"
              style={{ fontSize: 12, padding: '4px 8px', border: '1px solid var(--border)', borderRadius: 'var(--radius)', background: 'transparent', cursor: 'pointer', color: 'var(--text2)' }}>
              ✕ Clear
            </button>
          )}
        </div>
        <div className="filter-tabs" style={{ marginBottom: 0 }}>
          {Object.entries({ all: 'All', active: 'Active', approved: 'Approved', on_hold: 'On Hold', inactive: 'Inactive', blacklisted: 'Blacklisted' }).map(([k, v]) => (
            <div key={k} className={`filter-tab ${filter === k ? 'active' : ''}`} onClick={() => setFilter(k)}>
              {k === 'all'
                ? <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{flexShrink:0}}><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
                : <span style={{ width: 8, height: 8, borderRadius: '50%', flexShrink: 0, background: k === 'active' ? '#448a40' : k === 'approved' ? '#378ADD' : k === 'on_hold' ? '#BA7517' : k === 'blacklisted' ? '#c00' : '#888780', display: 'inline-block' }} />
              }
              {v}<span className="tab-badge">{counts[k] || 0}</span>
            </div>
          ))}
        </div>
      </div>

      {tradeFilter !== 'all' && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', background: 'var(--blue-bg, #e6f1fb)', color: 'var(--blue, #185FA5)', borderRadius: 'var(--radius)', fontSize: 14, marginBottom: 12 }}>
          <span style={{ fontWeight: 500 }}>Showing {list.length} {tradeFilter}</span>
          <span style={{ opacity: 0.6 }}>— alphabetical by company</span>
          <button onClick={() => setTradeFilter('all')} style={{ marginLeft: 'auto', fontSize: 12, padding: '3px 8px', border: '1px solid currentColor', borderRadius: 4, background: 'transparent', cursor: 'pointer', color: 'inherit' }}>
            Show all trades
          </button>
        </div>
      )}

      {loading ? <Spinner /> : list.length === 0 ? (
        <EmptyState icon={designTeam ? '🏗️' : '👷'} title={designTeam ? 'No design team found' : 'No subcontractors found'} message={search ? 'Try adjusting your search.' : designTeam ? 'Add your first design team member to get started.' : 'Add your first subcontractor to get started.'} action={can('manage_subcontractors') && <button className="btn btn-primary" onClick={() => setShowModal(true)}><IconPlus size={14}/> {designTeam ? 'Add Design Team' : 'Add Subcontractor'}</button>} />
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                {[
                  ['Company', 'company_name'],
                  ['Trade', 'trade'],
                  ['Contact', 'contact_name'],
                  ['Location', 'city'],
                  ['Status', 'status'],
                ].map(([label, key]) => (
                  <th key={key}
                    onClick={() => toggleSort(key)}
                    style={{ cursor: 'pointer', userSelect: 'none', whiteSpace: 'nowrap' }}
                    title={`Sort by ${label}`}>
                    {label}
                    <span style={{ marginLeft: 4, fontSize: 10, color: sortKey === key ? 'var(--text2)' : 'var(--text3)', opacity: sortKey === key ? 1 : 0.35 }}>
                      {sortKey === key ? (sortDir === 'asc' ? '▲' : '▼') : '▲'}
                    </span>
                  </th>
                ))}
                {/* Documents and Rating are derived values, not plain
                    columns — left non-sortable for now. */}
                <th>Documents</th>
                <th>Rating</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {list.map(s => {
                const { expired, expiring, valid, total } = subDocSummary(s.documents_with_status)
                const docPill = expired > 0
                  ? <Pill cls="pill-red">{expired} expired</Pill>
                  : expiring > 0
                  ? <Pill cls="pill-amber">{expiring} expiring</Pill>
                  : total > 0
                  ? <Pill cls="pill-green">All valid</Pill>
                  : <Pill cls="pill-gray">No docs</Pill>
                return (
                  <tr key={s.id} style={{ cursor: 'pointer', background: s.blacklisted ? 'rgba(204,0,0,0.06)' : undefined }} onClick={() => navigate(`/subcontractors/${s.id}`)}>
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <Avatar name={s.company_name} />
                        <div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <div style={{ fontWeight: 500 }}>{s.company_name}</div>
                            {addedByAgent(s) && missingDetails(s, 'subcontractor').length > 0 && <span className="pill pill-amber" style={{ fontSize: 11 }} title={'Missing: ' + missingDetails(s, 'subcontractor').join(', ')}>Details missing</span>}
                            {s.blacklisted && (
                              <span style={{ fontSize: 10, fontWeight: 700, background: '#c00', color: 'white', borderRadius: 3, padding: '2px 6px', letterSpacing: '0.05em' }}>
                                ⛔ BLACKLISTED
                              </span>
                            )}
                          </div>
                          <div className="td-muted">{s.email}</div>
                        </div>
                      </div>
                    </td>
                    <td onClick={e => { e.stopPropagation(); setTradeFilter(s.trade) }} style={{ cursor: 'pointer' }} title={`Filter by ${s.trade}`}>
                      <Pill cls="pill-blue">{s.trade}</Pill>
                    </td>
                    <td>
                      <div>{s.contact_name}</div>
                      <div className="td-muted">{s.phone}</div>
                    </td>
                    <td>{s.city || '—'}</td>
                    <td>
                      <Pill cls={SUB_STATUSES[s.status]?.cls || 'pill-gray'}>{SUB_STATUSES[s.status]?.label || s.status}</Pill>
                    </td>
                    <td>{docPill}</td>
                    <td><RatingBadge ratings={s.performance_ratings} /></td>
                    <td>
                      <div style={{ display: 'flex', gap: 6 }} onClick={e => e.stopPropagation()}>
{can('manage_subcontractors') && (
                          <button className="btn btn-sm" onClick={() => { setEditing(s); setShowModal(true) }}><IconEdit size={13} /></button>
                        )}
                        {can('delete') && (
                          <button className="btn btn-sm btn-danger" onClick={() => setConfirmDelete(s)}><IconTrash size={13} /></button>
                        )}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      <ConfirmDialog
        open={!!confirmDelete}
        onClose={() => setConfirmDelete(null)}
        onConfirm={() => deleteSub(confirmDelete?.id)}
        title="Delete subcontractor"
        message={`Are you sure you want to permanently delete ${confirmDelete?.company_name}? All their documents, contacts and ratings will also be deleted. This cannot be undone.`}
        danger
      />
      {showModal && (
        <SubcontractorModal
          sub={editing}
          defaultCategory={designTeam ? 'design_team' : 'subcontractor'}
          onClose={() => setShowModal(false)}
          onSaved={() => { setShowModal(false); load() }}
        />
      )}
    </div>
  )
}

// ── Main Component with Sub-Navigation ──────────────────────
export default function Subcontractors() {
  const navigate = useNavigate()
  const location = useLocation()
  const nav = useNav()
  const seeEA = nav.includes('ea'), seeDT = nav.includes('design_team'), seeComp = nav.includes('documents')
  const showTabs = seeEA || seeDT || seeComp

  // Derive active tab from URL
  const activeTab = location.pathname === '/subcontractors/ea' ? 'ea'
    : location.pathname === '/subcontractors/design-team' ? 'design-team'
    : location.pathname === '/subcontractors/compliance' ? 'compliance'
    : 'subcontractors'

  return (
    <div>
      <div style={{ marginBottom: 20 }}>
        <h2 style={{ fontSize: 18, fontWeight: 600 }}>Subcontractors</h2>
      </div>

      {/* Sub-navigation */}
      {showTabs && <div className="filter-tabs" style={{ marginBottom: 20 }}>
        {seeEA && <div className={`filter-tab ${activeTab === 'ea' ? 'active' : ''}`}
          onClick={() => navigate('/subcontractors/ea')}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="2" y="3" width="20" height="18" rx="2"/><path d="M8 3v3"/><path d="M16 3v3"/><circle cx="12" cy="13" r="3"/><path d="M6 21v-1a6 6 0 0 1 12 0v1"/>
          </svg>
          01. Employers Agent
        </div>}
        <div className={`filter-tab ${activeTab === 'subcontractors' ? 'active' : ''}`}
          onClick={() => navigate('/subcontractors')}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{flexShrink:0}}>
            <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>
          </svg>
          02. Subcontractors
        </div>
        {seeDT && <div className={`filter-tab ${activeTab === 'design-team' ? 'active' : ''}`}
          onClick={() => navigate('/subcontractors/design-team')}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/>
          </svg>
          03. Design Team
        </div>}
        {seeComp && <div className={`filter-tab ${activeTab === 'compliance' ? 'active' : ''}`}
          onClick={() => navigate('/subcontractors/compliance')}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>
          </svg>
          04. Compliance
        </div>}
      </div>}

      {/* Tab content */}
      {activeTab === 'ea' && <EmployersAgentTab />}
      {activeTab === 'subcontractors' && <AllSubcontractorsTab />}
      {activeTab === 'design-team' && <AllSubcontractorsTab designTeam />}
      {activeTab === 'compliance' && <Documents />}
    </div>
  )
}
