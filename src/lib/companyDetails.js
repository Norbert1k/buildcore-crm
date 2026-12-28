// What we need on file before ordering from a company. Shown for companies the
// CRM added by itself from a quote; it goes away as soon as everything is in.
// Kept in step with companyMissing() in supabase/functions/watchdog/index.ts
const blank = v => !String(v ?? '').trim() || /^to confirm$/i.test(String(v).trim())
export const addedByAgent = c => /^Added by the CRM from the quote/.test(c?.notes || '')
export function missingDetails(c, kind, docs) {
  if (!c) return []
  const out = []
  if (blank(c.contact_name)) out.push('contact name')
  if (blank(c.email)) out.push('email')
  if (blank(c.phone)) out.push('phone')
  if (blank(c.address) || blank(c.postcode)) out.push('address and postcode')
  if (kind === 'subcontractor') {
    if (blank(c.vat_number)) out.push('VAT number')
    if (blank(c.cis_number)) out.push('CIS / UTR number')
    if (docs) {
      const live = t => docs.some(d => d.document_type === t && (!d.expiry_date || d.expiry_date >= new Date().toISOString().slice(0, 10)))
      if (!live('public_liability')) out.push('public liability insurance')
      if (!live('employers_liability')) out.push('employers’ liability insurance')
    }
  } else if (blank(c.payment_terms)) out.push('payment terms')
  return out
}
