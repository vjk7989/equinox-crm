import { FORECAST_MONTHS, resolveStatus, type LeadStatus } from './leadStatuses'
import { isArchived, isNeglected } from './leadViews'

type Row = Record<string, any>

export type ForecastMonth = { key: string; label: string; expected: number; leads: number }
export type Forecast = { months: ForecastMonth[]; total: number; openLeads: number; staleLeads: number; configured: boolean }

const MAX_SCORE_FACTOR = 3
const IST_OFFSET_MS = 330 * 60_000

// YYYY-MM keys of the IST month holding `now` and the following ones.
export function forecastMonthKeys(now: number, count = FORECAST_MONTHS): string[] {
  const ist = new Date(now + IST_OFFSET_MS)
  return Array.from({ length: count }, (_, offset) => {
    const month = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth() + offset, 1))
    return month.toISOString().slice(0, 7)
  })
}

// Expected bookings per month = sum of (status chance x score factor) over open leads, in the month their status books in.
// scoreFactor is the hook for lead scoring: a multiplier per lead, 1 until scoring feeds it.
// Score factor per lead from the admin's band multipliers; a lead with no band counts as 1.
export const bandScoreFactor = (factors: Record<string, number>) => (lead: Row): number => {
  const value = factors[String(lead.scoreBand)]
  return typeof value === 'number' ? value : 1
}

export function buildForecast(input: { leads: Row[]; statuses: LeadStatus[]; now: number; scoreFactor?: (lead: Row) => number; neglectedDays?: number }): Forecast {
  const { leads, statuses, now, scoreFactor = () => 1, neglectedDays } = input
  const keys = forecastMonthKeys(now)
  const months: ForecastMonth[] = keys.map(key => ({ key, label: new Date(key + '-01T00:00:00Z').toLocaleString('en', { month: 'short', year: 'numeric', timeZone: 'UTC' }), expected: 0, leads: 0 }))
  let openLeads = 0
  let staleLeads = 0
  for (const lead of leads) {
    if (isArchived(lead)) continue
    const status = resolveStatus(lead.status, statuses).status
    if (!status || status.isFinal) continue
    // Open leads nobody has contacted for the admin's neglected days are not expected to book, so they add nothing.
    if (neglectedDays !== undefined && isNeglected(lead, neglectedDays, now)) { staleLeads++; continue }
    openLeads++
    const raw = Number(status.probability)
    const chance = Number.isFinite(raw) ? Math.min(100, Math.max(0, raw)) / 100 : 0
    const month = months[status.bookInMonths ?? 1]
    if (!month || chance <= 0) continue
    const given = scoreFactor(lead)
    const factor = Number.isFinite(given) ? Math.min(MAX_SCORE_FACTOR, Math.max(0, given)) : 0
    month.expected += chance * factor
    month.leads++
  }
  for (const month of months) month.expected = Math.round(month.expected * 10) / 10
  const total = Math.round(months.reduce((sum, month) => sum + month.expected, 0) * 10) / 10
  return { months, total, openLeads, staleLeads, configured: statuses.some(status => !status.isFinal && (status.probability ?? 0) > 0) }
}
