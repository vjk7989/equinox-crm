// Construction progress rules (R10): settings, schedule forecast and delay. Pure, so the pages share it.
import { keepItems, type Item } from '../legal/legalLib'

export type Checklist = Item & { points: Item[] }
export type ConSettings = {
  viewRoles: string[]; manageRoles: string[]
  activities: Item[]; trades: Item[]; snagTypes: Item[]; weather: Item[]; checklists: Checklist[]
  // Days after its date a daily report can still be added or corrected.
  correctDays: number
  // An activity forecast this many days past its planned finish is alerted; 0 is off.
  alertDays: number
  // Days an unsent entry is kept on a phone.
  draftDays: number
}
export type Activity = {
  id: string; name: string; plannedStart: string; plannedEnd: string; actualStart: string; actualEnd: string
  progress: number; dependsOn: string[]; contractorId: string; cancelled: boolean
}
export type Forecast = { start: string; end: string; delayDays: number }
export type Labour = { contractorId: string; tradeId: string; count: number }
export type Photo = { path: string; takenAt: string | null; lat: number | null; lng: number | null; by: string; at: string }

export const MAX_ACTIVITIES = 200
const items = (...labels: string[]): Item[] => labels.map(label => ({ id: label.toLowerCase().replace(/[^a-z0-9]+/g, '-'), label, active: true }))
export const DEFAULT_CON_SETTINGS: ConSettings = {
  viewRoles: [], manageRoles: [],
  activities: items('Foundation', 'Plinth', 'Structure', 'Blockwork', 'Plaster', 'Flooring', 'Plumbing', 'Electrical', 'Painting', 'Handover finishing'),
  trades: items('Mason', 'Helper', 'Carpenter', 'Bar bender', 'Electrician', 'Plumber', 'Painter'),
  snagTypes: items('Civil', 'Plumbing', 'Electrical', 'Finishing', 'Other'),
  weather: items('Clear', 'Cloudy', 'Rain', 'Heavy rain'),
  checklists: [{ id: 'general', label: 'General quality check', active: true, points: items('Matches the drawing', 'Level and plumb', 'No cracks or damp', 'Site left clean') }],
  correctDays: 2, alertDays: 3, draftDays: 7,
}

type Row = Record<string, unknown>
const rows = (value: unknown): Row[] => (Array.isArray(value) ? value.filter(row => row && typeof row === 'object') as Row[] : [])
const clean = (value: unknown, max = 100) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const itemList = (value: unknown, fallback: Item[]): Item[] => (Array.isArray(value)
  ? rows(value).map(row => ({ id: clean(row.id, 40), label: clean(row.label), active: row.active !== false })).filter(row => row.id && !row.id.includes('/') && row.label).slice(0, 100)
  : fallback)
const roleList = (value: unknown) => (Array.isArray(value) ? [...new Set(value.map(role => clean(role, 60)).filter(Boolean))] : [])
const days = (value: unknown, fallback: number) => (Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 365 ? value as number : fallback)

export function sanitizeConSettings(raw: unknown): ConSettings {
  const stored = (raw ?? {}) as Row
  const base = DEFAULT_CON_SETTINGS
  return {
    viewRoles: roleList(stored.viewRoles), manageRoles: roleList(stored.manageRoles),
    activities: itemList(stored.activities, base.activities), trades: itemList(stored.trades, base.trades),
    snagTypes: itemList(stored.snagTypes, base.snagTypes), weather: itemList(stored.weather, base.weather),
    checklists: Array.isArray(stored.checklists)
      ? itemList(stored.checklists, []).map(list => ({ ...list, points: itemList(rows(stored.checklists).find(row => row.id === list.id)?.points, []) }))
      : base.checklists,
    correctDays: days(stored.correctDays, base.correctDays), alertDays: days(stored.alertDays, base.alertDays),
    draftDays: days(stored.draftDays, base.draftDays) || base.draftDays,
  }
}
// A removed item stays, switched off, so records that use it can still name it.
export const keepSettings = (next: ConSettings, previous: ConSettings): ConSettings => ({
  ...next,
  activities: keepItems(next.activities, previous.activities), trades: keepItems(next.trades, previous.trades),
  snagTypes: keepItems(next.snagTypes, previous.snagTypes), weather: keepItems(next.weather, previous.weather),
  checklists: keepItems(next.checklists, previous.checklists).map(list => {
    const old = previous.checklists.find(row => row.id === list.id)
    return { ...list, points: keepItems((list as Checklist).points ?? old?.points ?? [], old?.points ?? []) }
  }),
})

export const mayView = (person: { isAdmin: boolean; role: string }, settings: ConSettings) =>
  person.isAdmin || settings.viewRoles.includes(person.role) || settings.manageRoles.includes(person.role)
export const mayManageSite = (person: { isAdmin: boolean; role: string }, settings: ConSettings) => person.isAdmin || settings.manageRoles.includes(person.role)

const DAY = 86_400_000
const at = (date: string) => Date.parse(`${date}T00:00:00Z`)
export const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(at(value)) && new Date(at(value)).toISOString().slice(0, 10) === value
export const addDays = (date: string, count: number) => new Date(at(date) + count * DAY).toISOString().slice(0, 10)
export const daysFrom = (from: string, to: string) => Math.round((at(to) - at(from)) / DAY)
const later = (...dates: string[]) => dates.reduce((a, b) => (b > a ? b : a), '')

export function hasCycle(activities: { id: string; dependsOn: string[] }[]): boolean {
  const byId = new Map(activities.map(row => [row.id, row]))
  const state = new Map<string, 'open' | 'done'>()
  const visit = (id: string): boolean => {
    if (state.get(id) === 'done') return false
    if (state.get(id) === 'open') return true
    state.set(id, 'open')
    const found = (byId.get(id)?.dependsOn ?? []).some(visit)
    state.set(id, 'done')
    return found
  }
  return activities.some(row => visit(row.id))
}

// Finished work keeps its actual dates. Started work needs the unfinished share of its planned length from today.
// Work not started waits for today, its planned start and everything it depends on.
export function forecast(activities: Activity[], today: string): Record<string, Forecast> {
  const byId = new Map(activities.filter(row => !row.cancelled).map(row => [row.id, row]))
  const out: Record<string, Forecast> = {}
  const visit = (row: Activity, seen: Set<string>): Forecast => {
    if (out[row.id]) return out[row.id]
    seen.add(row.id)
    const before = row.dependsOn.flatMap(id => { const other = byId.get(id); return other && !seen.has(id) ? [visit(other, seen).end] : [] })
    const length = daysFrom(row.plannedStart, row.plannedEnd) + 1
    let start = row.actualStart || later(row.plannedStart, today, ...before.map(end => addDays(end, 1)))
    let end: string
    if (row.actualEnd) { end = row.actualEnd; start = start || row.actualEnd }
    else if (row.actualStart) end = addDays(today, Math.max(Math.ceil(length * (100 - row.progress) / 100), 1) - 1)
    else end = addDays(start, length - 1)
    seen.delete(row.id)
    return (out[row.id] = { start, end, delayDays: daysFrom(row.plannedEnd, end) })
  }
  for (const row of byId.values()) visit(row, new Set())
  return out
}

export function summarise(activities: Activity[], today: string) {
  const live = activities.filter(row => !row.cancelled)
  const ahead = forecast(activities, today)
  const weight = (row: Activity) => daysFrom(row.plannedStart, row.plannedEnd) + 1
  const total = live.reduce((sum, row) => sum + weight(row), 0)
  const plannedEnd = later(...live.map(row => row.plannedEnd))
  const forecastEnd = later(...live.map(row => ahead[row.id].end))
  return {
    progress: total ? Math.round(live.reduce((sum, row) => sum + weight(row) * row.progress, 0) / total) : 0,
    plannedEnd, forecastEnd, delayDays: plannedEnd ? daysFrom(plannedEnd, forecastEnd) : 0, activities: ahead,
  }
}

export const lateActivities = (activities: Activity[], today: string, alertDays: number): Activity[] => {
  if (!alertDays) return []
  const ahead = forecast(activities, today)
  return activities.filter(row => !row.cancelled && !row.actualEnd && ahead[row.id].delayDays >= alertDays)
}

// A report can be written for today and up to correctDays back. Admins may correct older ones.
export const reportOpen = (date: string, today: string, correctDays: number, isAdmin: boolean) =>
  isDate(date) && date <= today && (isAdmin || daysFrom(date, today) <= correctDays)
