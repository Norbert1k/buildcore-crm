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
