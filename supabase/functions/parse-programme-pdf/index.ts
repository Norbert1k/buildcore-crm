// supabase/functions/parse-programme-pdf/index.ts
//
// Receives: { storage_path: string } — path to a PDF in the project-docs bucket.
// Returns:  { ok, tasks, confidence, notes, raw_response, parse_error?, model?, usage? }
//
// Tasks shape: [{ name, start_date, end_date, parent_name?, is_milestone, color? }]
//
// Reliability improvements over previous version:
//   - max_tokens raised from 8000 → 16000 (Sonnet 4.5 supports up to 64k output;
//     8000 was truncating large programmes mid-JSON, causing parse_error)
//   - Efficient base64 encoding (avoids spread-of-large-array crash on 50+ page PDFs)
//   - 30 MB file size limit (Anthropic's PDF input cap is ~32 MB; reject early)
//   - 110-second fetch timeout to Claude (Edge Functions have 150s ceiling — fail
//     cleanly inside that window with a useful message)
//   - Updated anthropic-version header
//   - Step-by-step logging so any future failure shows in Supabase function logs.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2"

const ANTHROPIC_API_KEY = Deno.env.get("ANTHROPIC_API_KEY")
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")

const MAX_PDF_BYTES = 30 * 1024 * 1024  // 30 MB — Anthropic's PDF cap is ~32 MB; leave headroom
const CLAUDE_FETCH_TIMEOUT_MS = 110_000  // 110s — Edge Function ceiling is 150s

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
}

const SYSTEM_PROMPT = `You are an expert construction project programme analyst. You will receive a PDF that contains a Gantt chart / project programme (typically exported from Asta Powerproject, Microsoft Project, Primavera, or similar).

Your job: extract every visible task as structured JSON.

For each task, identify:
- name: the task name as written
- start_date: in ISO format YYYY-MM-DD
- end_date: in ISO format YYYY-MM-DD (the day the task finishes, inclusive)
- parent_name: the name of the parent task/group if this task is indented under another, otherwise null
- is_milestone: true if it's a milestone (zero-duration, usually shown as a diamond), false for normal tasks
- color: hex color of the bar if visible, e.g. "#448a40", or null if standard

CRITICAL RULES:
1. Output ONLY valid JSON, nothing else. No markdown, no \`\`\`json fences, no commentary.
2. Use the date axis at the top of the chart to determine bar start/end dates accurately.
3. If a date is ambiguous, use your best estimate based on the bar's visual position.
4. Preserve the order tasks appear in the chart.
5. Group/summary tasks (with sub-tasks indented under them) must also be included with their full span.
6. If you cannot determine dates reliably, set them to null and the user will fix manually.
7. Skip empty rows or page-break artifacts.

Output format:
{
  "tasks": [
    { "name": "...", "start_date": "YYYY-MM-DD", "end_date": "YYYY-MM-DD", "parent_name": null | "Parent Name", "is_milestone": false, "color": null }
  ],
  "confidence": "high" | "medium" | "low",
  "notes": "Optional brief note about anything ambiguous"
}`

// Convert a Uint8Array to base64 efficiently — avoids the spread-with-32K-args
// approach which spikes memory and gets slow on big PDFs. Uses 8KB chunks.
function bytesToBase64(bytes: Uint8Array): string {
  let binary = ""
  const chunkSize = 8192
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(i + chunkSize, bytes.length))
    // String.fromCharCode.apply is faster and lower-memory than spread for arrays this size
    binary += String.fromCharCode.apply(null, Array.from(sub) as number[])
  }
  return btoa(binary)
}

// Helper: build a JSON error response with explicit step + detail.
function errResp(step: string, detail: string, status = 500) {
  console.log(`[parse-pdf] FAIL @ ${step}: ${detail}`)
  return new Response(JSON.stringify({ ok: false, error: detail, step }), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  })
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS })

  if (req.method !== "POST") {
    return errResp("method", "Method not allowed", 405)
  }

  console.log(`[parse-pdf] START method=${req.method}`)

  try {
    // ── Step 1: Verify env ────────────────────────────────────────────────
    if (!ANTHROPIC_API_KEY) return errResp("env", "ANTHROPIC_API_KEY secret not set", 500)
    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
      return errResp("env", "Missing Supabase env vars", 500)
    }
    console.log("[parse-pdf] step 1 env: OK")

    // ── Step 2: Parse body ─────────────────────────────────────────────────
    let body: { storage_path?: string }
    try {
      body = await req.json()
    } catch (e) {
      return errResp("body_parse", `Invalid JSON body: ${e instanceof Error ? e.message : "unknown"}`, 400)
    }
    const storagePath = body?.storage_path
    if (!storagePath) return errResp("body_missing_path", "storage_path is required", 400)
    console.log(`[parse-pdf] step 2 body: storage_path=${storagePath}`)

    // ── Step 3: Download PDF from storage ──────────────────────────────────
    const supa = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
    // CRM staff only: this reads files with full access, so check who is asking first
    const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "")
    const { data: who } = token ? await supa.auth.getUser(token) : { data: { user: null } }
    const { data: staff } = who?.user ? await supa.from("profiles").select("id").eq("id", who.user.id).maybeSingle() : { data: null }
    if (!staff) return errResp("staff_only", "CRM staff only", 403)
    const { data: blob, error: dlErr } = await supa.storage.from("project-docs").download(storagePath)
    if (dlErr || !blob) {
      return errResp("download", `Storage download failed: ${dlErr?.message || "no data"}`, 404)
    }
    console.log(`[parse-pdf] step 3 download: ${blob.size} bytes`)

    // ── Step 4: Validate file size ─────────────────────────────────────────
    if (blob.size > MAX_PDF_BYTES) {
      return errResp(
        "file_too_large",
        `PDF is ${(blob.size / 1024 / 1024).toFixed(1)} MB — exceeds the ${MAX_PDF_BYTES / 1024 / 1024} MB limit. ` +
        `Try splitting the programme or exporting at lower DPI.`,
        413,
      )
    }
    if (blob.size < 100) {
      return errResp("file_too_small", `PDF is only ${blob.size} bytes — looks empty or corrupted`, 400)
    }
    console.log("[parse-pdf] step 4 size: OK")

    // ── Step 5: Convert to base64 ──────────────────────────────────────────
    const arrayBuf = await blob.arrayBuffer()
    const bytes = new Uint8Array(arrayBuf)
    let base64Pdf: string
    try {
      base64Pdf = bytesToBase64(bytes)
    } catch (e) {
      return errResp("base64", `PDF base64 encoding failed: ${e instanceof Error ? e.message : "unknown"}`, 500)
    }
    console.log(`[parse-pdf] step 5 base64: encoded ${base64Pdf.length} chars`)

    // ── Step 6: Call Claude with explicit timeout ──────────────────────────
    console.log("[parse-pdf] step 6 claude: calling API...")
    const ctrl = new AbortController()
    const timeout = setTimeout(() => ctrl.abort(), CLAUDE_FETCH_TIMEOUT_MS)

    let claudeResp: Response
    try {
      claudeResp = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        signal: ctrl.signal,
        headers: {
          "Content-Type": "application/json",
          "x-api-key": ANTHROPIC_API_KEY,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: (Deno.env.get("CLAUDE_MODEL") || "claude-sonnet-5-5"),
          max_tokens: 16000,  // doubled from 8000 — was truncating large programmes
          system: SYSTEM_PROMPT,
          messages: [{
            role: "user",
            content: [
              { type: "document", source: { type: "base64", media_type: "application/pdf", data: base64Pdf } },
              { type: "text", text: "Extract all tasks from this project programme PDF. Output strict JSON only." },
            ],
          }],
        }),
      })
    } catch (e) {
      const isAbort = (e as Error).name === "AbortError"
      if (isAbort) {
        return errResp(
          "claude_timeout",
          `Claude API took longer than ${CLAUDE_FETCH_TIMEOUT_MS / 1000}s. Try a smaller PDF or split into pages.`,
          504,
        )
      }
      return errResp("claude_fetch", `Claude API fetch failed: ${(e as Error).message}`, 502)
    } finally {
      clearTimeout(timeout)
    }

    if (!claudeResp.ok) {
      const errText = await claudeResp.text()
      return errResp("claude_status", `Claude API ${claudeResp.status}: ${errText.slice(0, 500)}`, 502)
    }
    console.log("[parse-pdf] step 6 claude: response OK")

    // ── Step 7: Parse Claude's response ────────────────────────────────────
    const data = await claudeResp.json()
    const rawText: string = data?.content?.[0]?.text || ""
    const stopReason: string | undefined = data?.stop_reason

    if (!rawText) {
      return errResp("claude_empty", "Claude returned no text content", 502)
    }
    console.log(`[parse-pdf] step 7 raw: ${rawText.length} chars, stop_reason=${stopReason}`)

    // If Claude hit max_tokens, the JSON is truncated — flag clearly so we
    // don't pretend the result is complete.
    const truncated = stopReason === "max_tokens"

    let parsed: any = null
    let parseError: string | null = null
    try {
      const cleaned = rawText.trim().replace(/^```json\n?/, "").replace(/\n?```$/, "")
      parsed = JSON.parse(cleaned)
    } catch (e) {
      parseError = (e as Error).message
      if (truncated) {
        parseError = `Output was truncated at max_tokens (${data?.usage?.output_tokens || "unknown"} tokens). Programme is too large for a single pass — try splitting the PDF. Underlying parse error: ${parseError}`
      }
    }

    const taskCount = parsed?.tasks?.length || 0
    console.log(`[parse-pdf] step 7 parse: ok=${!parseError} tasks=${taskCount} truncated=${truncated}`)

    console.log(`[parse-pdf] DONE tasks=${taskCount}`)
    return new Response(JSON.stringify({
      ok: !parseError,
      tasks: parsed?.tasks || [],
      confidence: parsed?.confidence || "unknown",
      notes: parsed?.notes || null,
      raw_response: rawText,
      parse_error: parseError,
      truncated,
      model: data?.model,
      usage: data?.usage,
    }), { headers: { ...CORS, "Content-Type": "application/json" } })

  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error"
    const stack = err instanceof Error ? err.stack : undefined
    console.log(`[parse-pdf] UNEXPECTED ERROR: ${message}`)
    if (stack) console.log(`[parse-pdf] STACK: ${stack}`)
    return new Response(JSON.stringify({
      ok: false,
      error: message,
      step: "unexpected",
    }), { status: 500, headers: { ...CORS, "Content-Type": "application/json" } })
  }
})
