// ─────────────────────────────────────────────────────────────────────────────
// Folder order — numbering, reordering, inserting, moving and merging the
// custom folders inside a job's Documents.
//
// Folders are ordered by the number at the front of their name ("13. …").
// Any change re-flows the numbers of the affected folder lists so they always
// read as one clean sequence:
//   • a fixed template list (00. Project Information's 01–12) never moves;
//     custom folders under it continue after it (13, 14, …)
//   • elsewhere the sequence keeps its own start (a list starting at 00 stays
//     at 00), or starts at 01
//   • the style is kept ("01. " / "1 - " …)
// Only folder names (labels) change. Folder keys, files and links don't, so
// nothing is lost or re-uploaded.
// ─────────────────────────────────────────────────────────────────────────────

export const NUM_RE = /^\s*(\d+)(\s*[.)-]\s*|\s+)/

export const bareLabel = (label) => String(label || '').replace(NUM_RE, '').trim()
export const numOf = (label) => { const m = String(label || '').match(NUM_RE); return m ? parseInt(m[1], 10) : null }

const naturalCmp = (a, b) => String(a || '').localeCompare(String(b || ''), undefined, { numeric: true, sensitivity: 'base' })

// The numbering style most of the list already uses, else "01. "
export function styleOf(labels) {
  const styles = new Map()
  for (const l of labels) {
    const m = String(l || '').match(NUM_RE)
    if (!m) continue
    const k = `${m[1].length > 1 && m[1].startsWith('0') ? m[1].length : 1}|${m[2]}`
    styles.set(k, (styles.get(k) || 0) + 1)
  }
  const [w, sep] = ([...styles.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '2|. ').split('|')
  return { width: Number(w), sep }
}
export const formatLabel = (n, name, style) => `${String(n).padStart(style.width, '0')}${style.sep}${name}`

// The highest number used by the fixed template folders of a parent (0 if none)
export function fixedMaxFor(parentKey, templateFolders) {
  const t = (templateFolders || []).find(f => f.key === parentKey)
  if (!t?.subfolders?.length) return 0
  return Math.max(0, ...t.subfolders.map(s => numOf(s.label) || 0))
}

// New labels for an ordered list of custom folders. Returns only the ones that change.
//   ordered: [{ key, label }] in the order they should end up
export function planRenumber(ordered, fixedMax = 0) {
  const labels = ordered.map(f => f.label)
  const style = styleOf(labels)
  const nums = labels.map(numOf).filter(n => n != null)
  const start = fixedMax > 0 ? fixedMax + 1 : (nums.length ? Math.min(...nums, 1) : 1)
  const out = []
  ordered.forEach((f, i) => {
    const next = formatLabel(start + i, bareLabel(f.label), style)
    if (next !== f.label) out.push({ key: f.key, label: next })
  })
  return out
}

// The list in its current order (by number, then name)
export const sortFolders = (rows) => [...rows].sort((a, b) => naturalCmp(a.label, b.label))

// Is `key` the folder `ancestorKey` or inside it?
export function isInside(key, ancestorKey, rows) {
  const parentOf = new Map(rows.map(r => [r.folder_key, r.parent_key]))
  for (let k = key, n = 0; k && n < 50; k = parentOf.get(k), n++) if (k === ancestorKey) return true
  return false
}

// ── Database helpers ────────────────────────────────────────────────────────
async function childrenOf(supabase, projectId, parentKey) {
  const { data, error } = await supabase.from('project_doc_folders').select('folder_key, parent_key, label')
    .eq('project_id', projectId).eq('parent_key', parentKey)
  if (error) throw new Error(error.message)
  return sortFolders(data || [])
}

async function writeLabels(supabase, projectId, updates) {
  for (const u of updates) {
    const { error } = await supabase.from('project_doc_folders').update({ label: u.label })
      .eq('project_id', projectId).eq('folder_key', u.key)
    if (error) throw new Error(error.message)
  }
}

// Re-number a parent's custom folders. `order` (folder keys) puts them in that
// order; without it they keep their current order.
export async function reflow(supabase, projectId, parentKey, templateFolders, order = null) {
  const kids = await childrenOf(supabase, projectId, parentKey)
  let ordered = kids.map(k => ({ key: k.folder_key, label: k.label }))
  if (order) {
    const byKey = new Map(ordered.map(f => [f.key, f]))
    ordered = [...order.filter(k => byKey.has(k)).map(k => byKey.get(k)), ...ordered.filter(f => !order.includes(f.key))]
  }
  await writeLabels(supabase, projectId, planRenumber(ordered, fixedMaxFor(parentKey, templateFolders)))
}

// The section (top folder) a folder lives in
export async function sectionOf(supabase, projectId, key, templateFolders) {
  const tops = new Set(templateFolders.map(t => t.key))
  const { data } = await supabase.from('project_doc_folders').select('folder_key, parent_key').eq('project_id', projectId)
  const parentOf = new Map((data || []).map(r => [r.folder_key, r.parent_key]))
  for (const t of templateFolders) for (const s of t.subfolders || []) if (!parentOf.has(s.key)) parentOf.set(s.key, t.key)
  let k = key
  for (let n = 0; n < 50; n++) {
    if (tops.has(k)) return k
    const p = parentOf.get(k)
    if (!p) return k            // a custom top-level folder
    k = p
  }
  return null
}

// Move folder `key` into `newParent`, at position `index` of that list (end if null).
// Both the old and the new list are re-numbered.
export async function moveFolder(supabase, projectId, key, newParent, index, templateFolders) {
  const { data: all } = await supabase.from('project_doc_folders').select('folder_key, parent_key, label').eq('project_id', projectId)
  const me = (all || []).find(r => r.folder_key === key)
  if (!me) throw new Error('Folder not found')
  if (key === newParent || isInside(newParent, key, all || [])) throw new Error("A folder can't go inside itself")
  const [secA, secB] = await Promise.all([sectionOf(supabase, projectId, me.parent_key, templateFolders), sectionOf(supabase, projectId, newParent, templateFolders)])
  if (secA !== secB) throw new Error('Folders can only be moved within the same section')
  const oldParent = me.parent_key
  if (oldParent !== newParent) {
    const { error } = await supabase.from('project_doc_folders').update({ parent_key: newParent }).eq('project_id', projectId).eq('folder_key', key)
    if (error) throw new Error(error.message)
  }
  const kids = (await childrenOf(supabase, projectId, newParent)).map(k => k.folder_key).filter(k => k !== key)
  const at = index == null ? kids.length : Math.max(0, Math.min(index, kids.length))
  kids.splice(at, 0, key)
  await reflow(supabase, projectId, newParent, templateFolders, kids)
  if (oldParent !== newParent) await reflow(supabase, projectId, oldParent, templateFolders)
}

// A new folder at position `index` of a parent's list; the ones after it move down
export async function insertFolder(supabase, projectId, parentKey, name, index, templateFolders, extra = {}) {
  const key = `${parentKey}-sub-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  const { error } = await supabase.from('project_doc_folders').insert({ project_id: projectId, parent_key: parentKey, folder_key: key, label: String(name).trim(), ...extra })
  if (error) throw new Error(error.message)
  const kids = (await childrenOf(supabase, projectId, parentKey)).map(k => k.folder_key).filter(k => k !== key)
  const at = index == null ? kids.length : Math.max(0, Math.min(index, kids.length))
  kids.splice(at, 0, key)
  await reflow(supabase, projectId, parentKey, templateFolders, kids)
  return key
}

// Merge folder `key` into `targetKey`: its files and sub-folders move into the
// target, then the empty folder is removed and both lists re-numbered.
// Same-named sub-folders are combined too. Files are never deleted.
export async function mergeFolder(supabase, projectId, key, targetKey, templateFolders) {
  if (key === targetKey) throw new Error('Pick a different folder')
  const { data: all } = await supabase.from('project_doc_folders').select('folder_key, parent_key, label').eq('project_id', projectId)
  const me = (all || []).find(r => r.folder_key === key)
  if (!me) throw new Error('Folder not found')
  if (isInside(targetKey, key, all || [])) throw new Error("A folder can't be merged into its own sub-folder")
  const [secA, secB] = await Promise.all([sectionOf(supabase, projectId, key, templateFolders), sectionOf(supabase, projectId, targetKey, templateFolders)])
  if (secA !== secB) throw new Error('Folders can only be merged within the same section')

  const { error: fErr } = await supabase.from('project_doc_files').update({ subfolder_key: targetKey }).eq('project_id', projectId).eq('subfolder_key', key)
  if (fErr) throw new Error(fErr.message)
  const targetKids = (all || []).filter(r => r.parent_key === targetKey)
  for (const child of (all || []).filter(r => r.parent_key === key)) {
    const twin = targetKids.find(t => bareLabel(t.label).toLowerCase() === bareLabel(child.label).toLowerCase())
    if (twin) await mergeFolder(supabase, projectId, child.folder_key, twin.folder_key, templateFolders)
    else {
      const { error } = await supabase.from('project_doc_folders').update({ parent_key: targetKey }).eq('project_id', projectId).eq('folder_key', child.folder_key)
      if (error) throw new Error(error.message)
    }
  }
  // Only removed once nothing is left in it
  const [{ count: leftFiles }, { count: leftKids }] = await Promise.all([
    supabase.from('project_doc_files').select('id', { count: 'exact', head: true }).eq('project_id', projectId).eq('subfolder_key', key),
    supabase.from('project_doc_folders').select('folder_key', { count: 'exact', head: true }).eq('project_id', projectId).eq('parent_key', key),
  ])
  if (!leftFiles && !leftKids) await supabase.from('project_doc_folders').delete().eq('project_id', projectId).eq('folder_key', key)
  await reflow(supabase, projectId, targetKey, templateFolders)
  await reflow(supabase, projectId, me.parent_key, templateFolders)
}
