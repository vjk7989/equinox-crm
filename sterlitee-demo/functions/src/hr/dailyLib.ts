// Pure date rules for the nightly HR job, kept apart from Firestore so they can be tested.
import type { Employee } from './types'

const DAY_MS = 24 * 60 * 60 * 1000
const days = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS)

export const DOCUMENT_EXPIRY_NOTICE_DAYS = 30

// Whole days from today to the date; negative once it has passed.
export const daysUntil = (today: string, date: string): number => days(today, date)

// Documents that expire exactly the notice period from today, so each one is announced once.
export function expiringDocuments(documents: unknown, today: string, ahead = DOCUMENT_EXPIRY_NOTICE_DAYS): { type: string; expiry: string }[] {
  if (!Array.isArray(documents)) return []
  return documents
    .filter((item): item is { type?: unknown; expiry: string } => typeof item === 'object' && item !== null && typeof (item as { expiry?: unknown }).expiry === 'string' && /^\d{4}-\d{2}-\d{2}$/.test((item as { expiry: string }).expiry))
    .filter(item => daysUntil(today, item.expiry) === ahead)
    .map(item => ({ type: typeof item.type === 'string' ? item.type : 'Document', expiry: item.expiry }))
}

// A probation review opens once per probation end date, from `reminderDays` before it.
export function probationReviewDue(employee: Pick<Employee, 'status' | 'probationEnd'> & { probationRequestFor?: string }, today: string, reminderDays: number): boolean {
  if (employee.status !== 'probation' || !employee.probationEnd) return false
  if (employee.probationRequestFor === employee.probationEnd) return false
  return daysUntil(today, employee.probationEnd) <= reminderDays
}

// Payslips of month M are emailed from the chosen day of the following month.
export function payslipEmailDue(month: string, today: string, emailDay: number): boolean {
  const [year, index] = month.split('-').map(Number)
  const next = index === 12 ? `${year + 1}-01` : `${year}-${String(index + 1).padStart(2, '0')}`
  return today >= `${next}-${String(Math.min(Math.max(Math.round(emailDay) || 1, 1), 28)).padStart(2, '0')}`
}

export const shouldOffboard = (employee: Pick<Employee, 'status' | 'lastWorkingDay'>, today: string): boolean =>
  employee.status !== 'exited' && !!employee.lastWorkingDay && employee.lastWorkingDay <= today && (employee.status === 'notice' || employee.status === 'probation' || employee.status === 'confirmed')

// CRM role per email from the access document (stored users with overrides applied); the owner is always admin.
export function roleIdsByEmail(stored: unknown): Record<string, string> {
  const doc = (stored as { doc?: { users?: unknown; overrides?: unknown } } | null)?.doc
  const overrides = typeof doc?.overrides === 'object' && doc.overrides !== null ? (doc.overrides as Record<string, { roleId?: unknown }>) : {}
  const result: Record<string, string> = { 'info@sterlitee.com': 'admin' }
  for (const user of Array.isArray(doc?.users) ? doc.users : []) {
    const email = typeof user?.email === 'string' ? user.email.trim().toLowerCase() : ''
    if (!email) continue
    const override = overrides[email]?.roleId
    const roleId = typeof override === 'string' && override ? override : typeof user.roleId === 'string' ? user.roleId : ''
    if (roleId) result[email] = roleId
  }
  return result
}

export type Celebration = { name: string; kind: 'birthday' | 'anniversary'; mmdd: string; years?: number }

const isLeap = (year: number) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
const pad = (value: number) => String(value).padStart(2, '0')
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/

// The day an annual date falls in `year`; 29 February is kept on 28 February in years without one.
function occurrence(month: number, day: number, year: number): string {
  return `${year}-${pad(month)}-${pad(month === 2 && day === 29 && !isLeap(year) ? 28 : day)}`
}

// Birthdays (day and month only, never the year) and work anniversaries (at least one full year) in the next `days` days from `today`,
// soonest first. People who have left are left out. Contact details are never included.
export function upcomingCelebrations(employees: Pick<Employee, 'id' | 'name' | 'status' | 'joinDate'>[], dobByEmpId: Record<string, unknown>, today: string, days = 14): Celebration[] {
  const items: (Celebration & { on: string })[] = []
  const [todayYear] = today.split('-').map(Number)
  const dates = Array.from({ length: days }, (_, offset) => new Date(Date.parse(`${today}T00:00:00Z`) + offset * DAY_MS).toISOString().slice(0, 10))
  const consider = (kind: Celebration['kind'], source: string, name: string, joinYear?: number) => {
    const match = DATE_PATTERN.exec(source)
    if (!match) return
    for (const year of [todayYear, todayYear + 1]) {
      const on = occurrence(Number(match[2]), Number(match[3]), year)
      if (!dates.includes(on)) continue
      const years = kind === 'anniversary' ? year - (joinYear ?? year) : undefined
      if (years !== undefined && years < 1) continue
      items.push({ name, kind, mmdd: on.slice(5), ...(years !== undefined ? { years } : {}), on })
    }
  }
  for (const employee of employees) {
    if (employee.status === 'exited') continue
    consider('birthday', typeof dobByEmpId[employee.id] === 'string' ? (dobByEmpId[employee.id] as string) : '', employee.name)
    consider('anniversary', employee.joinDate ?? '', employee.name, Number((employee.joinDate ?? '').slice(0, 4)))
  }
  return items.sort((a, b) => a.on.localeCompare(b.on) || a.name.localeCompare(b.name)).map(({ on: _on, ...item }) => item)
}
