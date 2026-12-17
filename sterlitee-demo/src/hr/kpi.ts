export type KpiPeriodKind = 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'launch'
export type DateRange = { start: string; end: string } // inclusive 'YYYY-MM-DD'

const DAY = 86400000
const pad = (n: number) => String(n).padStart(2, '0')
const parts = (date: string) => date.split('-').map(Number) as [number, number, number]
const toDate = (t: number) => { const d = new Date(t); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` }
const utc = (date: string) => { const [y, m, d] = parts(date); return Date.UTC(y, m - 1, d) }
export const istDate = (iso: string): string => (iso.length <= 10 ? iso : new Date(Date.parse(iso) + 330 * 60000).toISOString().slice(0, 10))

// Weeks start on Monday; quarters follow the Indian financial year (Apr-Jun, Jul-Sep, Oct-Dec, Jan-Mar). 'launch' is the custom range.
export function periodRange(kind: KpiPeriodKind, anchor: string, custom?: DateRange): DateRange {
  if (kind === 'launch') return custom ?? { start: anchor, end: anchor }
  const [y, m] = parts(anchor)
  if (kind === 'daily') return { start: anchor, end: anchor }
  if (kind === 'weekly') {
    const back = (new Date(utc(anchor)).getUTCDay() + 6) % 7
    const start = utc(anchor) - back * DAY
    return { start: toDate(start), end: toDate(start + 6 * DAY) }
  }
  if (kind === 'monthly') return { start: `${y}-${pad(m)}-01`, end: toDate(Date.UTC(y, m, 0)) }
  const quarterStartMonth = m >= 4 ? 4 + Math.floor((m - 4) / 3) * 3 : 1
  const startYear = y
  const endMonthIndex = quarterStartMonth + 2 // 1-based end month
  return { start: `${startYear}-${pad(quarterStartMonth)}-01`, end: toDate(Date.UTC(startYear, endMonthIndex, 0)) }
}

const within = (date: string, range: DateRange) => date >= range.start && date <= range.end

export type KpiData = {
  crmName: string
  email: string
  range: DateRange
  activities: { lead_id: string; at: string; author_email: string }[]
  visits: { exec: string; when: string; status: string }[]
  deals: { id: string; exec: string; created: string }[]
  payments: { booking: string; status: string; paid: number; paidOn?: string }[]
}
export type KpiActuals = { leadsHandled: number; siteVisits: number; bookings: number; collections: number }

// Leads handled = distinct leads with the person's activity; collections are credited to the exec of the deal the payment belongs to.
export function computeMetrics({ crmName, email, range, activities, visits, deals, payments }: KpiData): KpiActuals {
  const mail = email.trim().toLowerCase()
  const leadsHandled = new Set(activities.filter(a => a.author_email.trim().toLowerCase() === mail && within(istDate(a.at), range)).map(a => a.lead_id)).size
  const siteVisits = visits.filter(v => v.exec === crmName && v.status === 'Completed' && within(istDate(v.when), range)).length
  const bookings = deals.filter(d => d.exec === crmName && within(istDate(d.created), range)).length
  const execOfDeal = new Map(deals.map(d => [d.id, d.exec]))
  const collections = payments.filter(p => p.status === 'Paid' && p.paidOn && within(istDate(p.paidOn), range) && execOfDeal.get(p.booking.split(' · ')[0]) === crmName).reduce((sum, p) => sum + p.paid, 0)
  return { leadsHandled, siteVisits, bookings, collections }
}

export type KpiDef = { key: string; label: string; weight: number; source: 'auto' | 'manual' }
export const kpiLabel = (def: KpiDef) => (def.source === 'manual' ? `${def.label} (manual)` : def.label)

// Each KPI counts up to 100% of its target; KPIs without a target are left out of the weighting.
export function weightedScore(defs: KpiDef[], targets: Record<string, number>, actuals: Record<string, number>): number {
  const live = defs.filter(def => (targets[def.key] ?? 0) > 0 && def.weight > 0)
  const total = live.reduce((sum, def) => sum + def.weight, 0)
  if (!total) return 0
  return Math.round(live.reduce((sum, def) => sum + def.weight * Math.min(1, Math.max(0, (actuals[def.key] ?? 0) / targets[def.key])), 0) / total * 100)
}

// Splits a department target across people by weight (equal when none given), handing out the rounding remainder so the parts add up.
export function rollDown(target: number, ids: string[], weights: Record<string, number> = {}): Record<string, number> {
  if (!ids.length) return {}
  let w = ids.map(id => Math.max(0, weights[id] ?? 1))
  if (w.reduce((a, b) => a + b, 0) === 0) w = ids.map(() => 1)
  const sum = w.reduce((a, b) => a + b, 0)
  const shares = w.map(x => (x / sum) * target)
  const parts = shares.map(Math.floor)
  let left = Math.round(target) - parts.reduce((a, b) => a + b, 0)
  ;[...shares.keys()].sort((a, b) => (shares[b] - parts[b]) - (shares[a] - parts[a])).forEach(i => { if (left > 0) { parts[i] += 1; left -= 1 } })
  return Object.fromEntries(ids.map((id, i) => [id, parts[i]]))
}

// Behind plan when the actual is under the target scaled by how much of the period has passed (today counts as elapsed).
export function behindPlan(actual: number, target: number, range: DateRange, today: string): boolean {
  const total = (utc(range.end) - utc(range.start)) / DAY + 1
  const elapsed = Math.min(total, Math.max(0, (utc(today) - utc(range.start)) / DAY + 1))
  return actual < target * (elapsed / total)
}
