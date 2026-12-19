// supabase/functions/crm-email-link/index.ts
//
// CRM sign-in and password-reset emails, sent from noreply@cltd.co.uk via Resend.
// Called from the CRM sign-in page (no session needed):
//   POST { kind: "signin" | "reset" | "welcome", email }   (welcome = new account: a sign-in link with a welcome note)
// Only CRM staff (a profiles row) get an email; the reply is the same either way,
// so the page never reveals whether an address has an account.
//
// The email's button opens crm.cltd.co.uk/login?signin=…  (or ?reset_token=…),
// a page with a "Continue" button that completes the sign-in. Opening the page
// does nothing by itself — so Microsoft 365 / Outlook link scanners, which open
// links in incoming mail, can't use up the one-time link before the person does.
//
// Limits: 1 email a minute and 5 an hour per address, 200 an hour overall.
// Needs: RESEND_API_KEY (already set for the insurance and invite emails),
// and the crm_email_links table (supabase-sql/053_crm_email_links.sql).
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4"

const CRM_URL = "https://crm.cltd.co.uk"
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
}
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } })
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } })
const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY")
const esc = (s: string) => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!))

function emailHtml(kind: string, name: string, url: string) {
  const signin = kind !== "reset"
  const title = kind === "welcome" ? "Welcome to BuildCore" : signin ? "Sign in to BuildCore" : "Reset your BuildCore password"
  const line = kind === "welcome"
    ? "you've been added to the City Construction CRM. Press the button to sign in — no password needed. Next time, use “Email me a sign-in link” at crm.cltd.co.uk."
    : signin ? "press the button to sign in to the City Construction CRM. You won't need your password."
    : "press the button to choose a new password for the City Construction CRM."
  const btn = signin ? "Sign in to BuildCore" : "Choose a new password"
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>${title}</title></head>
<body style="margin:0;padding:0;background:#f5f4f0;font-family:Calibri,'Segoe UI',Arial,sans-serif;color:#19201a;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f4f0;padding:32px 12px;"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:12px;overflow:hidden;">
<tr><td style="background:#428B40;padding:22px 28px;color:#ffffff;font-size:20px;font-weight:bold;letter-spacing:.3px;">City Construction · BuildCore</td></tr>
<tr><td style="padding:28px;">
<p style="margin:0 0 6px;font-size:22px;font-weight:bold;">${title}</p>
<p style="margin:0 0 18px;font-size:16px;line-height:1.5;color:#4d564e;">Hi ${esc(name)}, ${line}</p>
<table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="border-radius:8px;background:#428B40;">
<a href="${url}" style="display:inline-block;padding:13px 26px;font-size:16px;font-weight:bold;color:#ffffff;text-decoration:none;">${btn}</a></td></tr></table>
<p style="margin:20px 0 0;font-size:14px;line-height:1.5;color:#6b736c;">The link works once and expires in 1 hour. If you didn't ask for this, ignore this email — nothing changes on your account.</p>
<p style="margin:14px 0 0;font-size:12px;line-height:1.5;color:#8a918b;word-break:break-all;">Button not working? Paste this into your browser:<br>${url}</p>
</td></tr>
<tr><td style="padding:16px 28px;background:#f8f8f6;font-size:12px;color:#8a918b;">City Construction Group Ltd · One Canada Square, Canary Wharf, London E14 5AA · cltd.co.uk</td></tr>
</table></td></tr></table></body></html>`
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS })
  if (req.method !== "POST") return json({ error: "POST only" }, 405)
  let body: any = {}
  try { body = await req.json() } catch { /* empty */ }
  const kind = ["reset", "signin", "welcome"].includes(body.kind) ? body.kind : ""
  const email = String(body.email || "").trim().toLowerCase()
  if (!kind) return json({ error: "Unknown request" }, 400)
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) return json({ error: "Enter a valid email address" }, 400)
  if (!RESEND_API_KEY) return json({ error: "Email isn't set up" }, 500)

  // Limits (counted for every address asked about, so they don't reveal which have accounts)
  const now = Date.now()
  const { data: recent } = await sb.from("crm_email_links").select("created_at").eq("email", email)
    .gte("created_at", new Date(now - 3600_000).toISOString()).order("created_at", { ascending: false }).limit(10)
  if ((recent || []).length && now - new Date(recent![0].created_at).getTime() < 60_000) return json({ error: "An email was just sent — wait a minute before asking for another." }, 429)
  if ((recent || []).length >= 5) return json({ error: "Too many emails requested for this address — try again in an hour." }, 429)
  const { count: lastHour } = await sb.from("crm_email_links").select("id", { count: "exact", head: true }).gte("created_at", new Date(now - 3600_000).toISOString())
  if ((lastHour || 0) >= 200) return json({ error: "Too many emails requested — try again shortly." }, 429)
  const { data: row } = await sb.from("crm_email_links").insert({ email, kind }).select("id").single()

  // CRM staff only
  const { data: prof } = await sb.from("profiles").select("id, full_name, email").ilike("email", email.replace(/[\\%_]/g, "\\$&")).limit(1).maybeSingle()
  if (!prof) return json({ ok: true })

  const { data: link, error: linkErr } = await sb.auth.admin.generateLink({ type: kind === "reset" ? "recovery" : "magiclink", email })
  const token = link?.properties?.hashed_token
  if (linkErr || !token) { console.error("[crm-email-link] link", linkErr?.message); return json({ error: "Couldn't create the link — try again" }, 500) }
  const url = `${CRM_URL}/login?${kind === "reset" ? "reset_token" : "signin"}=${encodeURIComponent(token)}&e=${encodeURIComponent(email)}`
  const name = String(prof.full_name || email.split("@")[0]).split(" ")[0]

  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: "City Construction <noreply@cltd.co.uk>", to: [email],
      subject: kind === "welcome" ? "You've been added to BuildCore" : kind === "signin" ? "Your BuildCore sign-in link" : "Reset your BuildCore password",
      html: emailHtml(kind, name, url),
    }),
  })
  if (!r.ok) { console.error("[crm-email-link] resend", r.status, (await r.text()).slice(0, 300)); return json({ error: "Couldn't send the email — try again" }, 502) }
  if (row?.id) await sb.from("crm_email_links").update({ sent: true }).eq("id", row.id)
  return json({ ok: true })
})
