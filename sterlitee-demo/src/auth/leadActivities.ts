import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from '../config'

export type ActivityKind = 'note' | 'call' | 'whatsapp' | 'email' | 'status' | 'recording' | 'meeting' | 'system'
export type ActivityMeta = Record<string, unknown>
export type LeadActivity = { id: string; lead_id: string; at: string; kind: ActivityKind; author_email: string; author_name: string; body: string; meta: ActivityMeta | null; edited_at: string | null }
export type ActivityInput = { leadId: string; kind: ActivityKind; body: string; authorEmail: string; authorName: string; meta?: ActivityMeta }
export type ActivityResult<TData> = { ok: true; data: TData } | { ok: false; error: string; unavailable: boolean }

export const MAX_ACTIVITY_BODY = 4000

const TABLE_URL = `${SUPABASE_URL}/rest/v1/lead_activities`
const TIMEOUT_MS = 8000
const KINDS: ActivityKind[] = ['note', 'call', 'whatsapp', 'email', 'status', 'recording', 'meeting', 'system']
const MAX_META_BYTES = 7500
const LIST_LIMIT = 300

const failure = (error: string, unavailable = false): { ok: false; error: string; unavailable: boolean } => ({ ok: false, error, unavailable })
const clip = (value: string, max: number) => value.trim().slice(0, max)

async function call(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    return await fetch(url, { ...init, cache: 'no-store', signal: controller.signal, headers: { apikey: SUPABASE_PUBLISHABLE_KEY, 'Content-Type': 'application/json', Accept: 'application/json', ...init.headers } })
  } finally {
    clearTimeout(timer)
  }
}

function httpFailure(response: Response): { ok: false; error: string; unavailable: boolean } {
  if (response.status === 404) return failure('Timeline is not available yet', true)
  if (response.status === 401 || response.status === 403) return failure('Not permitted')
  return failure(`Request failed (HTTP ${response.status})`)
}

const networkFailure = (error: unknown) => failure(error instanceof DOMException && error.name === 'AbortError' ? 'Request timed out' : 'Network error')

function parse(row: unknown): LeadActivity | null {
  if (typeof row !== 'object' || row === null) return null
  const item = row as Record<string, unknown>
  if (typeof item.id !== 'string' || typeof item.at !== 'string' || !KINDS.includes(item.kind as ActivityKind)) return null
  const meta = typeof item.meta === 'object' && item.meta !== null && !Array.isArray(item.meta) ? (item.meta as ActivityMeta) : null
  return { id: item.id, lead_id: String(item.lead_id ?? ''), at: item.at, kind: item.kind as ActivityKind, author_email: String(item.author_email ?? ''), author_name: String(item.author_name ?? ''), body: String(item.body ?? ''), meta, edited_at: typeof item.edited_at === 'string' ? item.edited_at : null }
}

export async function listActivities(leadId: string): Promise<ActivityResult<LeadActivity[]>> {
  try {
    const response = await call(`${TABLE_URL}?lead_id=eq.${encodeURIComponent(leadId)}&select=*&order=at.desc&limit=${LIST_LIMIT}`, { method: 'GET' })
    if (!response.ok) return httpFailure(response)
    const rows: unknown = await response.json()
    if (!Array.isArray(rows)) return failure('Unexpected response')
    return { ok: true, data: rows.map(parse).filter((row): row is LeadActivity => row !== null) }
  } catch (error) {
    return networkFailure(error)
  }
}

// The trigger log is not a table of its own: it is every automatic WhatsApp entry on any timeline.
export async function listAutomaticSends(limit: number): Promise<ActivityResult<LeadActivity[]>> {
  try {
    const response = await call(`${TABLE_URL}?kind=eq.whatsapp&meta->>automatic=eq.true&select=*&order=at.desc&limit=${limit}`, { method: 'GET' })
    if (!response.ok) return httpFailure(response)
    const rows: unknown = await response.json()
    if (!Array.isArray(rows)) return failure('Unexpected response')
    return { ok: true, data: rows.map(parse).filter((row): row is LeadActivity => row !== null) }
  } catch (error) {
    return networkFailure(error)
  }
}

export async function createActivity(input: ActivityInput): Promise<ActivityResult<LeadActivity>> {
  try {
    const meta = input.meta && JSON.stringify(input.meta).length <= MAX_META_BYTES ? input.meta : {}
    const payload = { lead_id: clip(input.leadId, 60), kind: input.kind, author_email: clip(input.authorEmail.toLowerCase(), 100), author_name: clip(input.authorName, 60), body: input.body.trim().slice(0, MAX_ACTIVITY_BODY), meta }
    const response = await call(TABLE_URL, { method: 'POST', body: JSON.stringify(payload), headers: { Prefer: 'return=representation' } })
    if (!response.ok) return httpFailure(response)
    const rows: unknown = await response.json()
    const created = Array.isArray(rows) ? parse(rows[0]) : null
    return created ? { ok: true, data: created } : failure('Unexpected response')
  } catch (error) {
    return networkFailure(error)
  }
}

export async function updateActivity(id: string, body: string): Promise<ActivityResult<LeadActivity>> {
  try {
    const response = await call(`${TABLE_URL}?id=eq.${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ body: body.trim().slice(0, MAX_ACTIVITY_BODY), edited_at: new Date().toISOString() }), headers: { Prefer: 'return=representation' } })
    if (!response.ok) return httpFailure(response)
    const rows: unknown = await response.json()
    const updated = Array.isArray(rows) ? parse(rows[0]) : null
    return updated ? { ok: true, data: updated } : failure('Not permitted')
  } catch (error) {
    return networkFailure(error)
  }
}

export async function removeActivity(id: string): Promise<ActivityResult<true>> {
  try {
    const response = await call(`${TABLE_URL}?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE', headers: { Prefer: 'return=representation' } })
    if (!response.ok) return httpFailure(response)
    const rows: unknown = await response.json()
    return Array.isArray(rows) && rows.length ? { ok: true, data: true } : failure('Not permitted')
  } catch (error) {
    return networkFailure(error)
  }
}
