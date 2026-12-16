import { createClient } from '@supabase/supabase-js'

// Public values — the URL and anon key are sent to every browser that opens the CRM,
// so they are safe in code. Data is protected by Supabase RLS, not by hiding these.
// Vercel's VITE_ variables still win where they are set (Production).
const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || 'https://tjelbvoeciklpfvapxvn.supabase.co'
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InRqZWxidm9lY2lrbHBmdmFweHZuIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzUzMjg2OTcsImV4cCI6MjA5MDkwNDY5N30.icQDAlq76Rv36OMyqCVXa3mrpD5rLj8pHSeKtVvOvzY'

// Arriving from a "reset your password" email: noted before the client reads (and clears)
// the link's tokens, so the login page knows to ask for a new password
const landing = typeof window !== 'undefined' ? window.location : null
const hashParams = new URLSearchParams(landing ? landing.hash.replace(/^#/, '') : '')
export const recoveryLanding = !!landing && (hashParams.get('type') === 'recovery' || new URLSearchParams(landing.search).has('reset'))
export const recoveryLinkError = hashParams.get('error_code') === 'otp_expired' || (recoveryLanding && hashParams.get('error'))
  ? 'This reset link has expired or has already been used. Request a new one below.' : ''
// Still to choose the new password (cleared by the login page once saved or cancelled)
export const recovery = { pending: recoveryLanding && !recoveryLinkError }

export const supabase = createClient(supabaseUrl, supabaseAnonKey)

// Where reset emails send people back to (the CRM's own login page)
export const resetRedirect = () => `${window.location.origin}/login?reset=1`

// A sign-in / reset link from our own email (crm-email-link): ?signin=… or ?reset_token=…
const q = new URLSearchParams(landing ? landing.search : '')
export const emailLink = q.get('signin') ? { kind: 'signin', token: q.get('signin'), email: q.get('e') || '' }
  : q.get('reset_token') ? { kind: 'reset', token: q.get('reset_token'), email: q.get('e') || '' } : null

// Ask for a sign-in or reset email. Falls back to Supabase's own reset email if ours can't be reached.
export async function requestEmailLink(kind, email) {
  const { data, error } = await supabase.functions.invoke('crm-email-link', { body: { kind, email } })
  if (!error) return { error: null }
  let msg = ''
  try { msg = (await error.context?.json?.())?.error || '' } catch { /* not JSON */ }
  if (error.context?.status === 429 || error.context?.status === 400) return { error: msg || 'Please try again in a minute.' }
  if (kind === 'reset') {
    const { error: e2 } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: resetRedirect() })
    return { error: e2 ? (/rate|security purposes|too many/i.test(e2.message) ? 'Too many emails requested — wait a few minutes and try again.' : e2.message) : null }
  }
  return { error: msg || "Couldn't send the email — try again, or sign in with your password." }
}
