import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'

// ─────────────────────────────────────────────────────────────────────
// Filing record — where every file and folder on the job has been: added,
// moved, renamed, replaced, deleted; when; and by whom (a person or the filing
// agent). Written by the database itself (supabase-sql/055_filing_record.sql),
// so nothing can be filed without a line here, and no line can be changed.
// ─────────────────────────────────────────────────────────────────────

const PAGE = 50
const SHOW = [['all', 'Everything'], ['moves', 'Moved or renamed'], ['agent', 'By the filing agent'], ['deleted', 'Deleted']]
const TONE = { added: 'pill-green', 'on file': 'pill-gray', moved: 'pill-blue', renamed: 'pill-blue', 'moved and renamed': 'pill-blue', 'new version': 'pill-green', deleted: 'pill-red' }
const LABEL = { 'on file': 'Already on file' }
const when = d => new Date(d).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
// "2026-12-17_0741 - tom@pmp.co.uk - F10.pdf" → who sent it
const sentBy = n => { const m = String(n || '').match(/^(\d{4})-(\d{2})-(\d{2})[_ ]\d{3,4}\s*-\s*(\S+@\S+)\s*-/); return m ? `email from ${m[4]}, ${m[3]}/${m[2]}/${m[1]}` : null }
const like = t => `%${t.trim().replace(/[\\%_]/g, '\\$&')}%`

function build(projectId, area, show, q) {
  let r = supabase.from('file_history').select('*').eq('project_id', projectId).eq('area', area).order('id', { ascending: false })
  if (show === 'moves') r = r.in('event', ['moved', 'renamed', 'moved and renamed'])
  if (show === 'agent') r = r.eq('by_agent', true)
  if (show === 'deleted') r = r.eq('event', 'deleted')
  if (q.trim()) r = r.ilike('name', like(q))
  return r
}

export default function FilingRecord({ projectId, projectName, area = 'documents' }) {
  const [open, setOpen] = useState(false)
  const [rows, setRows] = useState(null)
  const [more, setMore] = useState(false)
  const [show, setShow] = useState('all')
  const [q, setQ] = useState('')
  const [from, setFrom] = useState({})        // file id → the email it came in
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async (after = null) => {
    let r = build(projectId, area, show, q).limit(PAGE + 1)
    if (after) r = r.lt('id', after)
    const { data, error: e } = await r
    if (e) { setError('The filing record isn’t available right now.'); setRows(v => v || []); return }
    setError('')
    const page = (data || []).slice(0, PAGE)
    setMore((data || []).length > PAGE)
    setRows(v => after ? [...(v || []), ...page] : page)
    const ids = page.filter(x => x.item === 'file' && x.item_id && x.event !== 'deleted').map(x => x.item_id)
    if (ids.length) {
      const { data: src } = await supabase.from('intake_items').select('file_name, fid:filed_to->>file_id').in('filed_to->>file_id', ids)
      if (src?.length) setFrom(f => ({ ...f, ...Object.fromEntries(src.map(s => [s.fid, sentBy(s.file_name)]).filter(([, v]) => v)) }))
    }
  }, [projectId, area, show, q])

  useEffect(() => { if (!open) return; const t = setTimeout(() => load(), q ? 250 : 0); return () => clearTimeout(t) }, [open, load, q])

  async function exportCsv() {
    setBusy(true)
    const all = []
    for (let last = null; all.length < 20000;) {
      let r = build(projectId, area, show, q).limit(1000)
      if (last) r = r.lt('id', last)
      const { data, error: e } = await r
      if (e) { setError('Couldn’t export — try again.'); break }
      all.push(...(data || []))
      if (!data || data.length < 1000) break
      last = data[data.length - 1].id
    }
    // Names that start like a formula are kept as text when the sheet is opened
    const cell = v => { const s = String(v ?? ''); return `"${(/^[=+\-@\t\r]/.test(s) ? "'" + s : s).replace(/"/g, '""')}"` }
    const csv = [['Record no.', 'Date and time', 'What happened', 'File or folder', 'Name', 'Name before', 'From', 'To', 'Done by'],
      ...all.map(r => [r.id, when(r.at), LABEL[r.event] || r.event, r.item, r.name, r.old_name, r.from_path, r.to_path, r.actor_name])].map(l => l.map(cell).join(',')).join('\r\n')
    const url = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url; a.download = `Filing record - ${String(projectName || 'project').trim()}.csv`; a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    setBusy(false)
  }

  return (
    <section className="card fr">
      <button type="button" className="fr-h" aria-expanded={open} onClick={() => setOpen(v => !v)}>
        <span><b>Filing record</b><small>Where every file has been, when, and who moved it</small></span>
        <span className="fr-x" aria-hidden="true">{open ? '–' : '+'}</span>
      </button>
      {open && (
        <div className="fr-b">
          <div className="fr-bar">
            <input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Find a file or folder by name" aria-label="Find a file or folder by name" />
            <select value={show} onChange={e => setShow(e.target.value)} aria-label="Show">{SHOW.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
            <button type="button" className="btn btn-sm" onClick={exportCsv} disabled={busy || !rows?.length}>{busy ? 'Exporting…' : 'Export to Excel'}</button>
          </div>
          {error && <div className="fr-none">{error}</div>}
          {!rows ? <div className="fr-none">Loading…</div> : !rows.length && !error ? <div className="fr-none">Nothing recorded{q ? ` for “${q}”` : ' here yet'}.</div> : (
            <ol className="fr-l">
              {rows.map(r => (
                <li key={r.id}>
                  <div className="fr-t"><span className={`pill ${TONE[r.event] || 'pill-gray'}`}>{LABEL[r.event] || r.event}</span><b>{r.item === 'folder' ? 'Folder: ' : ''}{r.name}</b></div>
                  {r.old_name && <div className="fr-p">Was called: {r.old_name}</div>}
                  {r.from_path && r.from_path !== r.to_path && <div className="fr-p">From: {r.from_path}</div>}
                  {r.to_path && <div className="fr-p">{r.from_path && r.from_path !== r.to_path ? 'To' : 'In'}: {r.to_path}</div>}
                  <div className="fr-w">{when(r.at)} · {r.actor_name}{from[r.item_id] && (r.event === 'added' || r.event === 'on file') ? ` · came in by ${from[r.item_id]}` : ''}</div>
                </li>
              ))}
            </ol>
          )}
          {more && <button type="button" className="btn btn-sm" onClick={() => load(rows[rows.length - 1].id)}>Show more</button>}
        </div>
      )}
    </section>
  )
}
