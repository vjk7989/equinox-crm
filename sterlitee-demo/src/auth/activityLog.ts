import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from '../config'

export type LogEvent = 'login' | 'logout' | 'switch_role' | 'login_failed' | 'forced_logout' | 'reset_data'
export type LogEntry = { id: number; at: string; event: string; email: string; name: string; role: string; detail: string }
type LogInput = { email: string; name?: string; role?: string; detail?: string }
type Payload = { event: LogEvent; email: string; name: string; role: string; detail: string; at?: string }
export type FetchLogResult = { ok: true; rows: LogEntry[] } | { ok: false }

const LOG_URL = `${SUPABASE_URL}/rest/v1/activity_log`
const QUEUE_KEY = 'sterlitee.activityQueue'
const TIMEOUT_MS = 8000
const MAX_QUEUED = 50
const LIMITS = { email: 100, name: 60, role: 60, detail: 200 }
let flushing = false

const clip = (value: string | undefined, max: number) => (value ?? '').trim().slice(0, max)

async function timedFetch(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    return await fetch(url, { ...init, cache: 'no-store', signal: controller.signal, headers: { apikey: SUPABASE_PUBLISHABLE_KEY, 'Content-Type': 'application/json', ...init.headers } })
  } finally {
    clearTimeout(timer)
  }
}

async function post(payload: Payload): Promise<boolean> {
  try {
    const response = await timedFetch(LOG_URL, { method: 'POST', body: JSON.stringify(payload), headers: { Prefer: 'return=minimal' } })
    return response.ok
  } catch {
    return false
  }
}

function readQueue(): Payload[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(QUEUE_KEY) ?? '[]')
    return Array.isArray(value) ? (value as Payload[]).slice(-MAX_QUEUED) : []
  } catch {
    return []
  }
}

function writeQueue(items: Payload[]) {
  try {
    if (items.length) localStorage.setItem(QUEUE_KEY, JSON.stringify(items.slice(-MAX_QUEUED)))
    else localStorage.removeItem(QUEUE_KEY)
  } catch {
    return
  }
}

export function logEvent(event: LogEvent, input: LogInput): void {
  try {
    const payload: Payload = { event, email: clip(input.email.toLowerCase(), LIMITS.email), name: clip(input.name, LIMITS.name), role: clip(input.role, LIMITS.role), detail: clip(input.detail, LIMITS.detail) }
    void post(payload).then(ok => {
      if (!ok) writeQueue([...readQueue(), { ...payload, at: new Date().toISOString() }])
    }).catch(() => undefined)
  } catch {
    return
  }
}

export async function flushQueuedEvents(): Promise<void> {
  if (flushing) return
  const queued = readQueue()
  if (!queued.length) return
  flushing = true
  writeQueue([])
  const failed: Payload[] = []
  for (const payload of queued) {
    if (failed.length || !(await post(payload))) failed.push(payload)
  }
  if (failed.length) writeQueue([...failed, ...readQueue()])
  flushing = false
}

export async function fetchLog(options: { limit: number; event?: string; email?: string; before?: string; since?: string }): Promise<FetchLogResult> {
  try {
    const params = [`select=*`, `order=at.desc`, `limit=${options.limit}`]
    if (options.event) params.push(`event=eq.${encodeURIComponent(options.event)}`)
    if (options.email) params.push(`email=eq.${encodeURIComponent(options.email)}`)
    if (options.before) params.push(`at=lt.${encodeURIComponent(options.before)}`)
    if (options.since) params.push(`at=gte.${encodeURIComponent(options.since)}`)
    const response = await timedFetch(`${LOG_URL}?${params.join('&')}`, { method: 'GET', headers: { Accept: 'application/json' } })
    if (!response.ok) return { ok: false }
    const rows: unknown = await response.json()
    if (!Array.isArray(rows)) return { ok: false }
    return { ok: true, rows: rows.filter((row): row is LogEntry => typeof row === 'object' && row !== null && typeof (row as LogEntry).at === 'string').map(row => ({ id: Number(row.id), at: row.at, event: String(row.event ?? ''), email: String(row.email ?? ''), name: String(row.name ?? ''), role: String(row.role ?? ''), detail: String(row.detail ?? '') })) }
  } catch {
    return { ok: false }
  }
}
