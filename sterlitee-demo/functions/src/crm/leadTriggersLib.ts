import { editableDefs, type FieldDef } from './customFieldsLib'
import { DEFAULT_FOLLOW_UP_WINDOW, type FollowUpWindow } from './schedulingLib'

// Pure rules for the lead and visit triggers; no Firestore here so replay behaviour is easy to test.
export type FollowUp = { kind: 'call' | 'task'; dueInHours: number }
export type StatusRule = { id: string; isFinal: boolean; dealDriven?: boolean; followUp?: FollowUp }
export type Row = Record<string, unknown>

export const FRESH_VISIT_DONE = 'sm-fresh-visit-done'
export const REVISIT_DONE = 'sm-revisit-done'
export const CANCELLED_VISIT_STATUS = 'Cancelled'
// A visit never pulls a lead out of these, whatever the settings say (negotiation and later are driven by deals).
const BEYOND_VISITS = ['sm-negotiation', 'sm-sold', 'sm-lost']
const TASK_MINUTES = 30

const isRecord = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value)

// Mirrors the client sanitiser in src/crm/leadStatuses.ts: kind call|task, whole hours 1..720.
export function parseStatusRules(stored: unknown): StatusRule[] {
  const statuses = (stored as { doc?: { statuses?: unknown } } | null | undefined)?.doc?.statuses
  if (!Array.isArray(statuses)) return []
  const rules: StatusRule[] = []
  for (const item of statuses) {
    if (!isRecord(item) || typeof item.id !== 'string') continue
    const rule: StatusRule = { id: item.id, isFinal: item.isFinal === true, ...(item.dealDriven === true ? { dealDriven: true } : {}) }
    const followUp = item.followUp
    if (isRecord(followUp) && (followUp.kind === 'call' || followUp.kind === 'task')) {
      const hours = Math.round(Number(followUp.dueInHours))
      if (hours >= 1 && hours <= 720) rule.followUp = { kind: followUp.kind, dueInHours: hours }
    }
    rules.push(rule)
  }
  return rules
}

export const hourStamp = (date: Date): string => date.toISOString().slice(0, 13).replace(/\D/g, '')

const IST_MINUTES = 330
const DAY_MS = 86_400_000

const hashOf = (text: string): number => {
  let hash = 2166136261
  for (let index = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 16777619)
  return hash >>> 0
}

// Shifts `due` by a lead-id based number of slots inside the IST window; before the window goes to its start, after it to the next day's.
// Deterministic, so a trigger replay gives the same time.
export function staggerDue(due: Date, leadId: string, window: FollowUpWindow = DEFAULT_FOLLOW_UP_WINDOW): Date {
  const startMs = window.startHour * 60 * 60_000
  const endMs = window.endHour * 60 * 60_000
  const slots = Math.max(1, Math.floor((endMs - startMs) / (window.slotMinutes * 60_000)))
  const offset = (hashOf(leadId) % slots) * window.slotMinutes * 60_000
  const local = due.getTime() + IST_MINUTES * 60_000
  const dayStart = Math.floor(local / DAY_MS) * DAY_MS
  const clock = local - dayStart
  let target: number
  if (clock < startMs) target = dayStart + startMs + offset
  else if (clock >= endMs) target = dayStart + DAY_MS + startMs + offset
  else {
    target = local + offset
    // Past the window's end: continue from the next day's start by the overflow.
    if (target - dayStart >= endMs) target = dayStart + DAY_MS + startMs + (target - dayStart - endMs)
  }
  // Sunday is not a working day (m13 uses Mon-Sat): move to Monday's window start plus the slot offset.
  const targetDay = Math.floor(target / DAY_MS) * DAY_MS
  if (new Date(targetDay).getUTCDay() === 0) target = targetDay + DAY_MS + startMs + offset
  return new Date(target - IST_MINUTES * 60_000)
}

export type LeadPlan = { task: { id: string; data: Row } | null; cancelOpenWork: boolean }

// before/after are the lead document data (null when absent); `at` is the change time so a replay gives identical ids.
export function planLeadChange(before: Row | null, after: Row | null, leadId: string, rules: StatusRule[], at: Date, window: FollowUpWindow = DEFAULT_FOLLOW_UP_WINDOW): LeadPlan {
  const none: LeadPlan = { task: null, cancelOpenWork: false }
  if (!after || typeof after.status !== 'string' || before?.status === after.status) return none
  const rule = rules.find(item => item.id === after.status)
  if (!rule) return none
  if (rule.isFinal) return { task: null, cancelOpenWork: true }
  if (!rule.followUp) return none
  const due = staggerDue(new Date(at.getTime() + rule.followUp.dueInHours * 3_600_000), leadId, window)
  const name = typeof after.name === 'string' ? after.name : ''
  return {
    cancelOpenWork: false,
    task: {
      id: `fu-${leadId}-${rule.id}-${hourStamp(at)}`,
      data: {
        title: `${rule.followUp.kind === 'call' ? 'Call' : 'Follow up'}: ${name}`.trim(), kind: rule.followUp.kind, leadId, lead: name,
        exec: typeof after.exec === 'string' ? after.exec : '', execEmail: typeof after.execEmail === 'string' ? after.execEmail.trim().toLowerCase() : '',
        project: typeof after.project === 'string' ? after.project : '',
        start: due.toISOString(), end: new Date(due.getTime() + TASK_MINUTES * 60_000).toISOString(), status: 'Open', notes: 'Auto follow-up from status change',
      },
    },
  }
}

export type VisitStates = Record<string, 'open' | 'done' | 'cancelled'>

export const isOpenTask = (row: Row) => row.status === 'Open' || row.status === undefined

// The visit just became done: returns the lead status to set, or null when nothing should change.
export function planVisitDone(before: Row | null, after: Row | null, states: VisitStates, otherDoneVisits: number, leadStatus: unknown, rules: StatusRule[]): string | null {
  // Visits created by the history backfill (legacy) record the past; they must not move the lead.
  if (!after || after.legacy === true || states[String(after.status)] !== 'done') return null
  if (before && states[String(before.status)] === 'done') return null
  const target = otherDoneVisits === 0 ? FRESH_VISIT_DONE : REVISIT_DONE
  const current = rules.find(rule => rule.id === leadStatus)
  if (leadStatus === target || current?.isFinal || current?.dealDriven || BEYOND_VISITS.includes(String(leadStatus))) return null
  if (leadStatus === REVISIT_DONE && target === FRESH_VISIT_DONE) return null
  return target
}

// --- Attribution stamp, dated change history, last contact (OA1.7) ---
// Admin setting history.trackedFields; `custom.<id>` entries track custom fields.
export const DEFAULT_TRACKED_FIELDS = ['budgetRange', 'config', 'project', 'city', 'fundingSource', 'purchaseTimeline', 'decisionMakers', 'exec', 'source']
export type HistorySettings = { trackedFields: string[] }
export const DEFAULT_HISTORY: HistorySettings = { trackedFields: DEFAULT_TRACKED_FIELDS }
const TRACKED_FIELD = /^[A-Za-z][\w]{0,39}(\.[A-Za-z][A-Za-z0-9]{0,39})?$/

// Absent or damaged input gives the defaults; an array (even empty) is the admin's own list.
export function sanitizeHistory(raw: unknown): HistorySettings {
  const list = isRecord(raw) ? raw.trackedFields : undefined
  if (!Array.isArray(list)) return { trackedFields: [...DEFAULT_TRACKED_FIELDS] }
  return { trackedFields: [...new Set(list.filter((item): item is string => typeof item === 'string' && TRACKED_FIELD.test(item.trim())).map(item => item.trim()))].slice(0, 60) }
}

const readField = (row: Row, field: string): unknown => {
  const [head, tail] = field.split('.')
  if (!tail) return row[head] !== undefined || !isRecord(row.custom) ? row[head] : (row.custom as Row)[head] // plain names also match custom fields
  return isRecord(row[head]) ? (row[head] as Row)[tail] : undefined
}
const nonEmpty = (value: unknown) => value !== undefined && value !== null && value !== '' && !(Array.isArray(value) && value.length === 0)

// A lead's first entry as an ISO instant. The earlier of the two: many older leads were stamped with firstSourceAt long after they were created.
export function enteredAt(lead: Record<string, unknown>): string {
  const created = lead.created as { toDate?: () => Date } | string | null | undefined
  const stamps = [lead.firstSourceAt, typeof created === 'string' ? created : created?.toDate?.().toISOString()]
  return stamps.filter((value): value is string => typeof value === 'string' && value !== '').sort()[0] ?? ''
}

// The first source is stamped once, from whatever source the lead arrived with; nothing is returned once it is set (no write loop).
export function planFirstSource(after: Row | null, at: Date): Row | null {
  if (!after || nonEmpty(after.firstSource) || typeof after.source !== 'string' || !after.source.trim()) return null
  // Dated from the lead's creation: the write that stamps an old lead can come years later. `at` if that is unusable.
  const created = after.created as { toDate?: () => Date } | string | null | undefined
  const entered = typeof created === 'string' ? Date.parse(created) : created?.toDate?.().getTime() ?? NaN
  return { firstSource: after.source.trim(), firstSourceAt: (entered <= at.getTime() ? new Date(entered) : at).toISOString() }
}

export type FieldChange = { field: string; from: unknown; to: unknown; by: string; at: string }

export function planFieldChanges(before: Row | null, after: Row | null, tracked: string[], by: string, at: Date): FieldChange[] {
  if (!before || !after || isErase(before, after)) return []
  const changes: FieldChange[] = []
  for (const field of tracked) {
    const from = readField(before, field)
    const to = readField(after, field)
    if (JSON.stringify(nonEmpty(from) ? from : null) === JSON.stringify(nonEmpty(to) ? to : null)) continue
    changes.push({ field, from: nonEmpty(from) ? from : null, to: nonEmpty(to) ? to : null, by, at: at.toISOString() })
  }
  return changes
}

const show = (value: unknown) => (nonEmpty(value) ? (Array.isArray(value) ? value.join(', ') : String(value)) : 'empty')
export const changeBody = (change: FieldChange) => `${change.field} changed: ${show(change.from)} -> ${show(change.to)}`

// Intake notes written by the integrations are not a conversation with the customer.
const BOT_AUTHORS = ['website', 'meta', 'googleads', 'mcube', 'calendar']
const CONTACT_KINDS = ['call', 'note', 'meeting']
const instant = (value: unknown): number => (typeof value === 'string' && value ? Date.parse(value) : NaN)

export function isContactActivity(activity: Row): boolean {
  if (!CONTACT_KINDS.includes(String(activity.kind)) || Number.isNaN(instant(activity.at))) return false
  const author = typeof activity.author_email === 'string' ? activity.author_email.split('@')[0] : ''
  return !(activity.kind === 'note' && BOT_AUTHORS.includes(author))
}

// The ISO UTC time to store as lastContactAt, or null when the lead already has a later one (replays and late events change nothing).
export function planLastContact(activity: Row, current: unknown): string | null {
  if (!isContactActivity(activity)) return null
  const at = instant(activity.at)
  const stored = instant(current)
  return !Number.isNaN(stored) && stored >= at ? null : new Date(at).toISOString()
}

// --- Per-field edit roles on lead custom values (rules cannot check them) ---
// Written with the revert so the follow-up event is recognised and never reverted again.
export const REVERT_MARK = 'system:revert'
// --- Erasing personal details (privacy/erase.ts) ---
// An erase stamps both on the lead: nothing is restored or written into history for it. Rules must keep eraseMark from browsers.
export const ERASE_MARK = 'system:erase'
export const isErase = (before: Row | null, after: Row | null): boolean => after?.updatedBy === ERASE_MARK && !!after.eraseMark && after.eraseMark !== before?.eraseMark
export type CustomRevert = { key: string; value: unknown; label: string } // value undefined = remove the key again

// Compares before/after `custom`. Every changed key the editor may not edit (restricted role, inactive or unknown field) is to be restored.
// role: the editor's role, '' when unknown (then only fields without edit restrictions are allowed).
export function planCustomRevert(before: Row | null, after: Row | null, defs: FieldDef[], role: string): CustomRevert[] {
  if (!before || !after || after.updatedBy === REVERT_MARK || isErase(before, after)) return []
  const old = isRecord(before.custom) ? before.custom : {}
  const next = isRecord(after.custom) ? after.custom : {}
  const allowedIds = new Set(editableDefs(defs, 'leads', role).map(def => def.id))
  const reverts: CustomRevert[] = []
  for (const key of new Set([...Object.keys(old), ...Object.keys(next)])) {
    if (JSON.stringify(old[key] ?? null) === JSON.stringify(next[key] ?? null) || allowedIds.has(key)) continue
    reverts.push({ key, value: old[key], label: defs.find(def => def.entity === 'leads' && def.id === key)?.label ?? key })
  }
  return reverts
}

export const revertBody = (revert: CustomRevert, role: string) => `Reverted change to ${revert.label} - not permitted for ${role || 'this user'}`
