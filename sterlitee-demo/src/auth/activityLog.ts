import { addDoc, collection, getDocs, limit, orderBy, query, where, type QueryConstraint } from 'firebase/firestore'
import { auth, db } from '../firebase'
import { withTimeout } from './sharedStore'

export type LogEvent = 'login' | 'logout' | 'settings_saved' | 'export' | 'record_deleted' | 'record_archived' | 'record_restored' |'bulk_update' | 'pii_view'
export type LogEntry = { id: string; at: string; event: string; email: string; name: string; role: string; detail: string }
type LogInput = { email: string; name?: string; role?: string; detail?: string }
type Payload = { event: LogEvent; email: string; name: string; role: string; detail: string; at?: string }
export type FetchLogResult = { ok: true; rows: LogEntry[] } | { ok: false }

const QUEUE_KEY = 'sterlitee.activityQueue'
const TIMEOUT_MS = 8000
const MAX_QUEUED = 50
const LIMITS = { name: 60, role: 60, detail: 200 }
let flushing = false

const clip = (value: string | undefined, max: number) => (value ?? '').trim().slice(0, max)

async function post(payload: Payload): Promise<boolean> {
  try {
    await withTimeout(addDoc(collection(db, 'activity_log'), { ...payload, at: payload.at ?? new Date().toISOString() }))
    return true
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
    const payload: Payload = { at: new Date().toISOString(), event, email: input.email.trim().toLowerCase(), name: clip(input.name, LIMITS.name), role: clip(input.role, LIMITS.role), detail: clip(input.detail, LIMITS.detail) }
    void post(payload).then(ok => {
      if (!ok) writeQueue([...readQueue(), payload])
    }).catch(() => undefined)
  } catch {
    return
  }
}

export function logAudit(event: Exclude<LogEvent, 'login' | 'logout'>, detail?: string): void {
  const email = auth.currentUser?.email
  if (email) logEvent(event, { email, name: auth.currentUser?.displayName ?? '', detail })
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
    const constraints: QueryConstraint[] = []
    if (options.event) constraints.push(where('event', '==', options.event))
    const email = options.email?.trim().toLowerCase()
    if (email) constraints.push(where('email', '==', email))
    if (options.before) constraints.push(where('at', '<', options.before))
    if (options.since) constraints.push(where('at', '>=', options.since))
    const snapshot = await withTimeout(getDocs(query(collection(db, 'activity_log'), ...constraints, orderBy('at', 'desc'), limit(options.limit))))
    const rows = snapshot.docs
      .filter(row => typeof row.data().at === 'string')
      .map((row): LogEntry => {
        const data = row.data()
        return { id: row.id, at: data.at, event: String(data.event ?? ''), email: String(data.email ?? ''), name: String(data.name ?? ''), role: String(data.role ?? ''), detail: String(data.detail ?? '') }
      })
    return { ok: true, rows }
  } catch {
    return { ok: false }
  }
}
