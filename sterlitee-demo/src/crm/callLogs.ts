import { collection, getDocs, limit, orderBy, query, where, type DocumentData } from 'firebase/firestore'
import { db } from '../firebase'
import type { Role } from '../auth/roles'
import type { CsvColumn } from './csvExport'
import { formatCallDuration } from './mcube'

export const PAGE_SIZE = 50
export const EXEC_FETCH_LIMIT = 500
export type CallStatus = 'Answered' | 'Missed' | 'Busy' | 'No answer' | 'Cancelled' | 'In progress' | 'Calling…' | 'Failed' | 'Not answered'
export const STATUS_FILTERS: CallStatus[] = ['Answered', 'Missed', 'Busy', 'No answer', 'Cancelled']
export type CallLog = {
  id: string; at: string; direction: 'inbound' | 'outbound'; status: CallStatus; customerNumber: string; leadId: string; leadName: string
  agent: string; agentEmail: string; durationSec: number; recordingUrl: string; disconnectedBy: string
}
export type RangeKey = 'today' | '7d' | '30d' | 'custom'
export type CallFilters = { range: RangeKey; from: string; to: string; direction: '' | 'inbound' | 'outbound'; status: '' | CallStatus; agent: string; search: string }
export const DEFAULT_FILTERS: CallFilters = { range: '7d', from: '', to: '', direction: '', status: '', agent: '', search: '' }

const DAY_MS = 86_400_000
const str = (value: unknown) => (typeof value === 'string' ? value : '')

// Admins and managers read every call; executives only their own, matching the Firestore rule.
export const seesAllCalls = (role: Role): boolean => role.id === 'admin' || role.id === 'manager'

export function callStatus(data: DocumentData): CallStatus {
  const dial = str(data.dialstatus).toLowerCase().replace(/\s+/g, '')
  const status = str(data.status).toLowerCase()
  if (status === 'in-progress') return 'In progress'
  if (dial.startsWith('answer') || status === 'completed') return 'Answered'
  if (status === 'initiated' || status === 'ringing') return 'Calling…'
  if (status === 'failed') return 'Failed'
  if (status === 'missed') return 'Missed'
  if (dial === 'cancel') return 'Cancelled'
  if (dial === 'busy' || dial === 'executivebusy') return 'Busy'
  if (dial === 'noanswer' || status === 'no-answer') return 'No answer'
  return 'Not answered'
}

export function normalizeCall(id: string, data: DocumentData): CallLog | null {
  // The pre-call record is folded into the MCube one once events arrive; showing both would double every call.
  if (str(data.mergedInto)) return null
  const at = str(data.startedAt) || str(data.createdAt)
  const seconds = Number(data.durationSec)
  const recording = str(data.recordingUrl)
  return {
    id, at, direction: str(data.direction).toLowerCase() === 'inbound' ? 'inbound' : 'outbound', status: callStatus(data),
    customerNumber: str(data.customerNumber), leadId: str(data.leadId), leadName: str(data.lead),
    agent: str(data.exec) || str(data.agentName), agentEmail: str(data.execEmail).toLowerCase(),
    durationSec: Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds) : 0,
    recordingUrl: /^https?:\/\//i.test(recording) ? recording : '', disconnectedBy: str(data.disconnectedBy),
  }
}

export const isMissedInbound = (call: CallLog) => call.direction === 'inbound' && call.status === 'Missed'

const istDate = (date: Date) => date.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
const istStart = (day: string) => new Date(`${day}T00:00:00+05:30`).getTime()

// [from, to) in epoch ms; null means unbounded on that side.
export function rangeBounds(filters: CallFilters, now = new Date()): { from: number | null; to: number | null } {
  if (filters.range === 'custom') {
    const from = /^\d{4}-\d{2}-\d{2}$/.test(filters.from) ? istStart(filters.from) : null
    const to = /^\d{4}-\d{2}-\d{2}$/.test(filters.to) ? istStart(filters.to) + DAY_MS : null
    return { from, to }
  }
  const days = filters.range === 'today' ? 1 : filters.range === '7d' ? 7 : 30
  return { from: istStart(istDate(now)) - (days - 1) * DAY_MS, to: null }
}

export function filterCalls(calls: CallLog[], filters: CallFilters, now = new Date()): CallLog[] {
  const { from, to } = rangeBounds(filters, now)
  const needle = filters.search.trim().toLowerCase()
  const digits = needle.replace(/\D/g, '')
  return calls
    .filter(call => {
      const time = Date.parse(call.at)
      if (from !== null && !(time >= from)) return false
      if (to !== null && !(time < to)) return false
      if (filters.direction && call.direction !== filters.direction) return false
      if (filters.status && call.status !== filters.status) return false
      if (filters.agent && call.agentEmail !== filters.agent) return false
      if (!needle) return true
      return call.leadName.toLowerCase().includes(needle) || call.agent.toLowerCase().includes(needle) || (digits !== '' && call.customerNumber.includes(digits))
    })
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
}

export const agentOptions = (calls: CallLog[]): { email: string; name: string }[] => {
  const seen = new Map<string, string>()
  for (const call of calls) if (call.agentEmail && !seen.has(call.agentEmail)) seen.set(call.agentEmail, call.agent || call.agentEmail)
  return [...seen].map(([email, name]) => ({ email, name })).sort((a, b) => a.name.localeCompare(b.name))
}

export const fmtCallTime = (iso: string): string => {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true })
}

export const callDuration = (call: CallLog): string => (call.status === 'Answered' || call.durationSec > 0 ? formatCallDuration(call.durationSec) : '—')
export const customerLabel = (call: CallLog): string => call.leadName || call.customerNumber || 'Unknown'
export const STATUS_COLOR: Record<CallStatus, string> = { Answered: 'green', Missed: 'red', Busy: 'orange', 'No answer': 'yellow', Cancelled: 'gray', 'In progress': 'blue', 'Calling…': 'blue', Failed: 'red', 'Not answered': 'gray' }

export type FetchArgs = { role: Role; email: string; filters: CallFilters; pages: number }

// Admins: date-bounded, newest first, grows by a page per "Load more". Executives: their own calls (equality filter only, so no composite index is needed) and everything else is filtered on the client.
export async function fetchCalls({ role, email, filters, pages }: FetchArgs): Promise<{ calls: CallLog[]; more: boolean }> {
  const calls = collection(db, 'crm_calls')
  let request
  let max: number
  if (seesAllCalls(role)) {
    const { from, to } = rangeBounds(filters)
    max = pages * PAGE_SIZE
    request = query(calls, ...(from !== null ? [where('createdAt', '>=', new Date(from).toISOString())] : []), ...(to !== null ? [where('createdAt', '<', new Date(to).toISOString())] : []), orderBy('createdAt', 'desc'), limit(max))
  } else {
    max = EXEC_FETCH_LIMIT
    request = query(calls, where('execEmail', '==', email.trim().toLowerCase()), limit(max))
  }
  const snap = await getDocs(request)
  const rows = snap.docs.map(item => normalizeCall(item.id, item.data())).filter((item): item is CallLog => item !== null)
  return { calls: rows, more: snap.size >= max && seesAllCalls(role) }
}

export const callColumns = (includeRecordings: boolean): CsvColumn<CallLog>[] => [
  { header: 'Date and time (IST)', value: call => fmtCallTime(call.at) },
  { header: 'Direction', value: call => (call.direction === 'inbound' ? 'Inbound' : 'Outbound') },
  { header: 'Customer', value: call => call.leadName },
  { header: 'Number', value: call => call.customerNumber },
  { header: 'Agent', value: call => call.agent },
  { header: 'Status', value: call => call.status },
  { header: 'Duration', value: call => callDuration(call) },
  { header: 'Disconnected by', value: call => call.disconnectedBy },
  { header: 'Lead ID', value: call => call.leadId },
  ...(includeRecordings ? [{ header: 'Recording URL', value: (call: CallLog) => call.recordingUrl }] : []),
]
