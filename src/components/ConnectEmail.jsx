import { useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'

// Lets a member of staff connect their own Outlook to the CRM, read only.
// They sign in at Microsoft themselves: the CRM never sees a password.
async function call(body) {
  const { data, error } = await supabase.functions.invoke('mailbox', { body })
  if (error) { let m = error.message; try { m = (await error.context?.json())?.error || m } catch { /* keep */ } throw new Error(m) }
  if (data?.error) throw new Error(data.error)
  return data
}

export default function ConnectEmail() {
  const [box, setBox] = useState(undefined)
  const [step, setStep] = useState(null)
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  const timer = useRef(null)
  const load = () => supabase.rpc('my_mailbox').then(({ data }) => setBox(data || null))
  useEffect(() => { load(); return () => clearInterval(timer.current) }, [])

  async function start() {
    setBusy(true); setMsg('')
    try {
      setStep(await call({ action: 'connect' }))
      clearInterval(timer.current)
      timer.current = setInterval(async () => {
        try {
          const r = await call({ action: 'check' })
          if (r.connected && !r.waiting) { clearInterval(timer.current); setStep(null); setMsg('Connected.'); load() }
          else if (r.expired) { clearInterval(timer.current); setStep(null); setMsg('The code ran out. Press Connect to get a new one.') }
        } catch (e) { clearInterval(timer.current); setStep(null); setMsg(e.message) }
      }, 6000)
    } catch (e) { setMsg(e.message) }
    setBusy(false)
  }
  async function stop() {
    if (!confirm('Stop the CRM reading your email?')) return
    setBusy(true); try { await call({ action: 'disconnect' }); setMsg('Disconnected.'); load() } catch (e) { setMsg(e.message) } setBusy(false)
  }

  if (!box) return null      // only for people whose mailbox Norbert has agreed to connect
  return (
    <div className="card card-pad">
      <div style={{ fontWeight: 600, marginBottom: 4 }}>My email</div>
      <p style={{ fontSize: 13.5, color: 'var(--text2)', margin: '0 0 12px' }}>
        Connect your Outlook so orders, certificates, drawings and other job papers you receive reach the CRM by themselves. The CRM only reads it: it never sends, moves or deletes anything. Emails marked private, and HR or medical ones, are left out.
      </p>
      {step ? (
        <div>
          <p style={{ margin: '0 0 8px', fontSize: 14 }}>1. Copy this code: <b style={{ fontSize: 20, letterSpacing: 2, userSelect: 'all' }}>{step.code}</b></p>
          <p style={{ margin: '0 0 8px', fontSize: 14 }}>2. <a href={step.link} target="_blank" rel="noreferrer">Open Microsoft’s sign-in page</a>, enter the code and sign in as yourself.</p>
          <p style={{ margin: 0, fontSize: 13, color: 'var(--text3)' }} role="status">Waiting for you to finish. The code lasts {step.minutes} minutes.</p>
        </div>
      ) : box?.connected
        ? <button className="btn btn-sm" onClick={stop} disabled={busy}>Disconnect {box.address}</button>
        : <button className="btn btn-primary btn-sm" onClick={start} disabled={busy}>{busy ? 'Starting…' : 'Connect my email'}</button>}
      {msg && <p style={{ margin: '10px 0 0', fontSize: 13.5 }} role="status">{msg}</p>}
    </div>
  )
}
