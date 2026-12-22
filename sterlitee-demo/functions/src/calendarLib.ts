// Pure planning for the Google Calendar sync: no I/O, so every rule here is unit-testable.
import { createHash } from 'node:crypto'
import { CUSTOM_ID } from './crm/listsLib'
import { FIRST_DATED_MS } from './crm/notifyLib'
import { DEFAULT_CRM_BASE_URL, DEFAULT_SCHEDULING, TIME_ZONE as SCHEDULING_TIME_ZONE, type SchedulingSettings } from './crm/schedulingLib'

export type CalDoc = 'tasks' | 'visits'
export type CalKind = 'call' | 'site_visit' | 'meeting' | 'task'
export type CalStatus = 'open' | 'done' | 'cancelled'
export type CalItem = {
  ref: string
  doc: CalDoc
  rowId: string
  kind: CalKind
  title: string
  leadId: string
  leadName: string
  project: string
  exec: string
  start: string
  end: string
  notes: string
  status: CalStatus
  calSync: string
}
export type CalLink = { calendarId: string; eventId: string; hash: string; etag: string; error?: string }
export type CalEvent = {
  summary: string
  description: string
  location?: string
  start: { dateTime: string; timeZone: string } | { date: string }
  end: { dateTime: string; timeZone: string } | { date: string }
  reminders: { useDefault: false; overrides: { method: 'popup'; minutes: number }[] }
  extendedProperties: { private: { crmApp: string; crmRef: string } }
}
export type PulledEvent = { status?: string; etag?: string; start?: { dateTime?: string; date?: string }; end?: { dateTime?: string; date?: string } }
export type SyncAction =
  | { type: 'insert'; item: CalItem; calendarId: string; eventId: string; hash: string }
  | { type: 'update'; item: CalItem; calendarId: string; eventId: string; hash: string }
  | { type: 'delete'; ref: string; calendarId: string; eventId: string }
  | { type: 'move'; item: CalItem; from: { calendarId: string; eventId: string }; calendarId: string; eventId: string; hash: string }
  | { type: 'error'; ref: string; message: string }

export const CRM_APP = 'sterlitee'
export const CRM_BASE_URL = DEFAULT_CRM_BASE_URL
export const TIME_ZONE = SCHEDULING_TIME_ZONE
const IST_OFFSET = '+05:30'
const DAY_MS = 24 * 60 * 60 * 1000
const MINUTE_MS = 60 * 1000
const STALE_AFTER_MS = DAY_MS
const OWNER_EMAIL = 'info@sterlitee.com'

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
const sha1 = (value: string) => createHash('sha1').update(value).digest('hex')
const nameKey = (name: unknown) => text(name).toLowerCase()

export const eventIdFor = (ref: string) => 'crm' + sha1(ref)

const KINDS: CalKind[] = ['call', 'meeting', 'task']
const VISIT_DONE = ['Completed', 'No-show']

// Admin-defined visit statuses: open and done map directly; a cancelled status removes the event only when it says so, otherwise it is kept like a no-show.
export type VisitStates = Record<string, { state: 'open' | 'done' | 'cancelled'; removeEvent: boolean }>

function statusOf(doc: CalDoc, raw: unknown, visitStates?: VisitStates): CalStatus {
  const status = text(raw)
  if (doc === 'visits' && visitStates?.[status]) {
    const { state, removeEvent } = visitStates[status]
    return state === 'open' ? 'open' : state === 'cancelled' && removeEvent ? 'cancelled' : 'done'
  }
  if (status === 'Cancelled') return 'cancelled'
  if (doc === 'tasks') return status === 'Done' ? 'done' : 'open'
  return VISIT_DONE.includes(status) ? 'done' : 'open'
}

const addedRows = (stored: unknown): Record<string, unknown>[] => {
  const doc = (stored as { doc?: { added?: unknown; removed?: unknown } } | null)?.doc
  const removed = new Set(Array.isArray(doc?.removed) ? doc.removed.filter((id): id is string => typeof id === 'string') : [])
  return Array.isArray(doc?.added) ? doc.added.filter((row): row is Record<string, unknown> => isRecord(row) && typeof row.id === 'string' && !removed.has(row.id)) : []
}

// Rows are the stored overlay documents ({doc: {added, removed}}); rows without a usable start are not schedulable.
export function normaliseItems(stored: { tasks?: unknown; visits?: unknown }, visitStates?: VisitStates): CalItem[] {
  const items: CalItem[] = []
  for (const row of addedRows(stored.tasks)) {
    if (row.archived === true) continue
    // A task type the admin added syncs as an ordinary task.
    const kind = KINDS.find(candidate => candidate === row.kind) ?? (CUSTOM_ID.test(text(row.kind)) ? 'task' : undefined)
    const start = text(row.start)
    // An undated task, a stored 1970 date included, has no event; one already made is removed.
    if (!kind || !start || !((instantOf(start)?.getTime() ?? Date.parse(start)) >= FIRST_DATED_MS)) continue
    items.push({ ref: `tasks:${row.id}`, doc: 'tasks', rowId: String(row.id), kind, title: text(row.title), leadId: text(row.leadId), leadName: text(row.lead), project: text(row.project), exec: text(row.exec), start, end: text(row.end), notes: text(row.notes), status: statusOf('tasks', row.status), calSync: text(row.calSync) })
  }
  for (const row of addedRows(stored.visits)) {
    const start = text(row.when)
    if (!start || Number.isNaN(instantOf(start)?.getTime() ?? Date.parse(start))) continue
    items.push({ ref: `visits:${row.id}`, doc: 'visits', rowId: String(row.id), kind: 'site_visit', title: '', leadId: text(row.leadId), leadName: text(row.lead), project: text(row.project), exec: text(row.exec), start, end: text(row.end), notes: text(row.feedback), status: statusOf('visits', row.status, visitStates), calSync: text(row.calSync) })
  }
  return items
}

// name (lower-cased) -> email for active staff; a name shared by two people is null so nobody gets the wrong calendar.
// includeInvited also keeps not-yet-signed-in ('Invited') staff, for lead ownership.
export function staffEmails(stored: unknown, options: { includeInvited?: boolean } = {}): Record<string, string | null> {
  const data = (stored as { doc?: { users?: unknown; overrides?: unknown; removed?: unknown } } | null)?.doc
  const removed = new Set(Array.isArray(data?.removed) ? data.removed.filter((email): email is string => typeof email === 'string').map(email => email.trim().toLowerCase()) : [])
  const overrides = isRecord(data?.overrides) ? data.overrides : {}
  const people: { name: string; email: string; status: string }[] = []
  const statusFor = (email: string, stated: unknown) => {
    const override = overrides[email]
    return text(isRecord(override) ? override.status : '') || text(stated)
  }
  if (!removed.has(OWNER_EMAIL)) people.push({ name: 'Admin', email: OWNER_EMAIL, status: statusFor(OWNER_EMAIL, 'Active') })
  for (const user of Array.isArray(data?.users) ? data.users : []) {
    if (!isRecord(user)) continue
    const email = text(user.email).toLowerCase()
    if (!email || removed.has(email) || !text(user.name)) continue
    people.push({ name: text(user.name), email, status: statusFor(email, user.status) })
  }
  const result: Record<string, string | null> = {}
  for (const person of people) {
    if (person.status !== 'Active' && !(options.includeInvited && person.status === 'Invited')) continue
    const key = nameKey(person.name)
    result[key] = key in result && result[key] !== person.email ? null : person.email
  }
  return result
}

// Date-only text is an all-day value (null here); a date-time without an offset is read as India time.
function instantOf(value: string): Date | null {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const zoned = /(Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : value + IST_OFFSET
  const date = new Date(zoned)
  return Number.isNaN(date.getTime()) ? null : date
}

const nextDay = (date: string) => new Date(Date.parse(date + 'T00:00:00Z') + DAY_MS).toISOString().slice(0, 10)

function timesOf(item: CalItem, scheduling: SchedulingSettings): { start: CalEvent['start']; end: CalEvent['end'] } {
  const start = instantOf(item.start)
  if (!start) return { start: { date: item.start.slice(0, 10) }, end: { date: nextDay(item.start.slice(0, 10)) } }
  const given = item.end ? instantOf(item.end) : null
  const end = given && given > start ? given : new Date(start.getTime() + scheduling.kinds[item.kind].fallbackMinutes * MINUTE_MS)
  return { start: { dateTime: start.toISOString(), timeZone: TIME_ZONE }, end: { dateTime: end.toISOString(), timeZone: TIME_ZONE } }
}

function summaryOf(item: CalItem, scheduling: SchedulingSettings): string {
  const label = scheduling.kinds[item.kind].label
  return item.kind === 'task' ? `${label}: ${item.title || item.leadName}` : `${label}: ${item.leadName || item.title}`
}

// Settings that change what is pushed (reminders, fallback length, link base) join the hash only when they differ from the defaults, so existing events are not re-sent.
function settingsTag(kind: CalKind, scheduling: SchedulingSettings): unknown[] {
  const current = scheduling.kinds[kind]
  const base = DEFAULT_SCHEDULING.kinds[kind]
  const same = current.fallbackMinutes === base.fallbackMinutes && current.reminders.join() === base.reminders.join() && scheduling.crmBaseUrl === DEFAULT_SCHEDULING.crmBaseUrl
  return same ? [] : [current.fallbackMinutes, current.reminders, scheduling.crmBaseUrl]
}

// Phone is excluded: a lead's phone changing alone never triggers a push.
export const syncHash = (item: CalItem, scheduling: SchedulingSettings = DEFAULT_SCHEDULING) =>
  sha1(JSON.stringify([summaryOf(item, scheduling), item.start, item.end, item.exec.toLowerCase(), item.project, item.notes, item.leadId, item.kind, ...settingsTag(item.kind, scheduling)]))

export function toEvent(item: CalItem, phone: string, scheduling: SchedulingSettings = DEFAULT_SCHEDULING): CalEvent {
  const lines = [item.leadName && `Lead: ${item.leadName}`, phone && `Phone: ${phone}`, item.notes && `Notes: ${item.notes}`, item.leadId && `CRM: ${scheduling.crmBaseUrl}/#/leads/${item.leadId}`].filter(Boolean)
  const minutes = scheduling.kinds[item.kind].reminders
  return {
    summary: summaryOf(item, scheduling),
    description: lines.join('\n'),
    ...(item.kind === 'site_visit' && item.project ? { location: item.project } : {}),
    ...timesOf(item, scheduling),
    reminders: { useDefault: false, overrides: minutes.map(value => ({ method: 'popup' as const, minutes: value })) },
    extendedProperties: { private: { crmApp: CRM_APP, crmRef: item.ref } },
  }
}

export function planSync(items: CalItem[], links: Record<string, CalLink>, staff: Record<string, string | null>, now: number, scheduling: SchedulingSettings = DEFAULT_SCHEDULING): SyncAction[] {
  const actions: SyncAction[] = []
  const refs = new Set(items.map(item => item.ref))
  for (const [ref, link] of Object.entries(links)) if (!refs.has(ref)) actions.push({ type: 'delete', ref, calendarId: link.calendarId, eventId: link.eventId })

  for (const item of items) {
    const link = links[item.ref]
    if (item.status === 'cancelled') {
      if (link) actions.push({ type: 'delete', ref: item.ref, calendarId: link.calendarId, eventId: link.eventId })
      continue
    }
    const email = staff[nameKey(item.exec)]
    const hash = syncHash(item, scheduling)
    if (!link) {
      if (item.status === 'done') continue
      const started = instantOf(item.start)?.getTime() ?? Date.parse(item.start)
      if (now - started > STALE_AFTER_MS) continue
      if (!email) actions.push({ type: 'error', ref: item.ref, message: noCalendar(item.exec, email) })
      else actions.push({ type: 'insert', item, calendarId: email, eventId: eventIdFor(item.ref), hash })
      continue
    }
    if (!email) {
      if (item.calSync !== 'error') actions.push({ type: 'error', ref: item.ref, message: noCalendar(item.exec, email) })
    } else if (email !== link.calendarId) {
      actions.push({ type: 'move', item, from: { calendarId: link.calendarId, eventId: link.eventId }, calendarId: email, eventId: eventIdFor(item.ref), hash })
    } else if (hash !== link.hash) {
      actions.push({ type: 'update', item, calendarId: email, eventId: link.eventId, hash })
    }
  }
  return actions
}

const noCalendar = (exec: string, email: string | null | undefined) => (email === null ? `More than one active user is named ${exec}` : `No active staff account for ${exec || 'an empty assignee'}`)

const isoFrom = (when: { dateTime?: string; date?: string } | undefined): string => {
  if (!when) return ''
  if (when.dateTime) return Number.isNaN(Date.parse(when.dateTime)) ? '' : new Date(when.dateTime).toISOString()
  return when.date ?? ''
}
const sameMoment = (a: string, b: string) => {
  if (!a || !b) return a === b
  const left = instantOf(a)
  const right = instantOf(b)
  return left && right ? left.getTime() === right.getTime() : a.slice(0, 10) === b.slice(0, 10)
}

// What a calendar edit changes on the CRM row: a cancellation, or a new start/end. null when the row already agrees.
export function applyPulled(row: Record<string, unknown>, event: PulledEvent): Record<string, string> | null {
  const isTask = 'start' in row
  if (event.status === 'cancelled') return row.status === 'Cancelled' ? null : { status: 'Cancelled' }
  const start = isoFrom(event.start)
  if (!start) return null
  const startKey = isTask ? 'start' : 'when'
  const patch: Record<string, string> = {}
  if (!sameMoment(text(row[startKey]), start)) patch[startKey] = start
  const end = isoFrom(event.end)
  // A row without an end uses the default length, so only a moved start (or an end the row already had) is written back.
  if (end && (patch[startKey] || text(row.end)) && !sameMoment(text(row.end), end)) patch.end = end
  return Object.keys(patch).length ? patch : null
}

// Sets fields on rows of an overlay document; reports whether anything actually changed so unchanged blobs are never rewritten.
export function patchRows(stored: unknown, patches: Record<string, Record<string, string>>): { doc: Record<string, unknown>; changed: boolean } {
  const doc = isRecord((stored as { doc?: unknown } | null)?.doc) ? ((stored as { doc: Record<string, unknown> }).doc) : {}
  const added = Array.isArray(doc.added) ? (doc.added as Record<string, unknown>[]) : []
  let changed = false
  const next = added.map(row => {
    const patch = isRecord(row) && typeof row.id === 'string' ? patches[row.id] : undefined
    if (!patch || Object.entries(patch).every(([key, value]) => row[key] === value)) return row
    changed = true
    return { ...row, ...patch }
  })
  return { doc: { ...doc, added: next }, changed }
}
