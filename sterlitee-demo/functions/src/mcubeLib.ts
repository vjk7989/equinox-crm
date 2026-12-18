import { normalisePhone } from './googleAdsLib'

export const MCUBE_URL = 'https://api.mcube.com/Restmcube-api/outbound-calls'
export const EVENT_URL = 'https://asia-south1-regal-park-crm.cloudfunctions.net/mcubeEvent'
const TIMEOUT_MS = 10_000

export type Telephony = {
  enabled: boolean
  agents: Record<string, string>
  inbound: { createLeads: boolean; source: string; project: string; status: string }
  missedCallTask: { enabled: boolean; dueInHours: number }
  recordingsVisibleTo: 'team' | 'managers'
}

export const DEFAULT_TELEPHONY: Telephony = {
  enabled: false, agents: {},
  inbound: { createLeads: true, source: 'IVR', project: 'Sterlitee Regal Park', status: 'pre-fresh' },
  missedCallTask: { enabled: true, dueInHours: 1 }, recordingsVisibleTo: 'team',
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown, fallback: string, max = 80): string => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : fallback)
const str = (value: unknown): string => (typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '')

// Last 10 digits after dropping country/trunk prefixes; '' unless the result is a full 10-digit number.
export const tenDigits = (raw: unknown): string => {
  const digits = normalisePhone(str(raw), '91', 10)
  return digits.length === 10 ? digits : ''
}

// Anything missing or malformed falls back to the defaults, so a damaged setting never stops calls or leads.
export function sanitizeTelephony(raw: unknown): Telephony {
  const rec = isRecord(raw) ? raw : {}
  const agents: Record<string, string> = {}
  if (isRecord(rec.agents)) {
    for (const [email, number] of Object.entries(rec.agents).slice(0, 200)) {
      const key = email.trim().toLowerCase().slice(0, 100)
      const phone = tenDigits(number)
      if (key && phone) agents[key] = phone
    }
  }
  const inbound = isRecord(rec.inbound) ? rec.inbound : {}
  const missed = isRecord(rec.missedCallTask) ? rec.missedCallTask : {}
  const hours = typeof missed.dueInHours === 'number' && Number.isFinite(missed.dueInHours) ? Math.min(720, Math.max(1, Math.round(missed.dueInHours))) : DEFAULT_TELEPHONY.missedCallTask.dueInHours
  return {
    enabled: rec.enabled === true,
    agents,
    inbound: {
      createLeads: inbound.createLeads !== false,
      source: text(inbound.source, DEFAULT_TELEPHONY.inbound.source, 40),
      project: text(inbound.project, DEFAULT_TELEPHONY.inbound.project),
      status: text(inbound.status, DEFAULT_TELEPHONY.inbound.status, 60),
    },
    missedCallTask: { enabled: missed.enabled !== false, dueInHours: hours },
    recordingsVisibleTo: rec.recordingsVisibleTo === 'managers' ? 'managers' : 'team',
  }
}

export type McubeEvent = {
  callid: string; starttime: string; endtime: string; empPhone: string; did: string; customer: string; dialstatus: string
  filename: string; direction: 'inbound' | 'outbound'; disconnectedby: string; answeredtime: string; groupname: string; agentname: string; refid: string
}

// JSON and form bodies both arrive as flat string maps; a raw string body (wrong content type) is tried as JSON then as a form.
export function coerceBody(body: unknown, rawBody?: Buffer | string): Record<string, unknown> {
  if (isRecord(body) && Object.keys(body).length) return body
  const raw = typeof body === 'string' && body ? body : rawBody ? rawBody.toString() : ''
  if (!raw.trim()) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (isRecord(parsed)) return parsed
  } catch { /* not JSON, so treat it as a form */ }
  return Object.fromEntries(new URLSearchParams(raw))
}

const cap = (value: unknown, max = 200): string => str(value).slice(0, max)

export function parseEvent(body: Record<string, unknown>): McubeEvent {
  return {
    callid: cap(body.callid), starttime: cap(body.starttime), endtime: cap(body.endtime), empPhone: cap(body.emp_phone), did: cap(body.clicktocalldid), customer: cap(body.callto),
    dialstatus: cap(body.dialstatus), filename: cap(body.filename, 1000), direction: str(body.direction).toLowerCase() === 'outbound' ? 'outbound' : 'inbound',
    disconnectedby: cap(body.disconnectedby), answeredtime: cap(body.answeredtime), groupname: cap(body.groupname), agentname: cap(body.agentname), refid: cap(body.refid),
  }
}

// MCube times are IST wall-clock "YYYY-MM-DD HH:MM:SS".
export function istToIso(value: string): string {
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})$/.exec(value.trim())
  const ms = match ? Date.parse(`${match[1]}T${match[2]}+05:30`) : NaN
  return Number.isFinite(ms) ? new Date(ms).toISOString() : ''
}

// Talk time for an answered call; an unanswered call has none (its ring time is ringSec).
export function durationSec(answeredtime: string, starttime: string, endtime: string, answered = true): number {
  if (!answered) return 0
  const hms = /^(\d{1,3}):(\d{2}):(\d{2})$/.exec(answeredtime.trim())
  if (hms) return Number(hms[1]) * 3600 + Number(hms[2]) * 60 + Number(hms[3])
  return elapsedSec(starttime, endtime)
}

export function elapsedSec(starttime: string, endtime: string): number {
  const start = Date.parse(istToIso(starttime))
  const end = Date.parse(istToIso(endtime))
  return Number.isFinite(start) && Number.isFinite(end) && end >= start ? Math.round((end - start) / 1000) : 0
}

export const isAnswered = (dialstatus: string): boolean => /^answer(ed)?$/i.test(dialstatus.trim())

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>

// The token must never reach a log, a stored error or a client message, so every failure text is scrubbed.
export const scrubSecret = (message: string, token: string): string => {
  let out = message
  for (const form of [token, encodeURIComponent(token)]) if (form) out = out.split(form).join('***')
  return out
}

export async function placeMcubeCall(token: string, payload: { exenumber: string; custnumber: string; refurl: string; refid: string }, fetchImpl: FetchLike = (url, init) => fetch(url, init)): Promise<{ callid: string }> {
  try {
    const response = await fetchImpl(MCUBE_URL, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ HTTP_AUTHORIZATION: token, ...payload }), signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const json: unknown = await response.json().catch(() => null)
    const body = (isRecord(json) ? json : {}) as { status?: unknown; msg?: unknown; callid?: unknown }
    if (body.status !== 'succ') throw new Error(typeof body.msg === 'string' && body.msg ? body.msg : `MCube error (HTTP ${response.status})`)
    return { callid: str(body.callid) }
  } catch (error) {
    throw new Error(scrubSecret(error instanceof Error ? error.message : String(error), token).slice(0, 300))
  }
}

export async function loadTelephony(db: import('firebase-admin/firestore').Firestore): Promise<Telephony> {
  const doc = (await db.doc('shared_documents/crm_settings').get()).data()?.doc as { telephony?: unknown } | undefined
  return sanitizeTelephony(doc?.telephony)
}
