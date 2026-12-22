// Daily work report rules. Pure. Dates are India calendar days (YYYY-MM-DD).
import { managerFrom } from '../crm/teamScopeLib'
import { DEFAULT_TASK_SETTINGS } from './taskSettingsLib'

type Row = Record<string, unknown>

export const MAX_TEXT = 4000
export const MAX_RANGE_DAYS = 31
// Earlier versions kept on a report. 4,000 characters a part can be 3 bytes each, and a document holds 1 MB.
export const MAX_REVISIONS = 30
const DAY_MS = 86_400_000

const clean = (value: unknown) => (typeof value === 'string' ? value.trim().toLowerCase() : '')

export const isDay = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const at = Date.parse(value)
  return !Number.isNaN(at) && new Date(at).toISOString().slice(0, 10) === value
}
// Days from `from` to `to`, both counted.
export const daySpan = (from: string, to: string): number => (Date.parse(to) - Date.parse(from)) / DAY_MS + 1
// A report is written for its own day, or later within the admin's number of days.
export const mayFile = (date: string, today: string, daysBack = DEFAULT_TASK_SETTINGS.reportDaysBack): boolean => date <= today && daySpan(date, today) <= daysBack + 1

export const textOf = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')

// The people who report to `manager`, by the same rule as team-only access.
export function reportsOf(employees: Row[], manager: string): Set<string> {
  const byEmail = new Map<string, Row[]>()
  for (const row of employees) {
    const email = clean(row.email)
    if (email) byEmail.set(email, [...(byEmail.get(email) ?? []), row])
  }
  const boss = clean(manager)
  const out = new Set<string>()
  for (const [email, rows] of byEmail) {
    if (managerFrom(rows) === boss) out.add(email)
  }
  return out
}
