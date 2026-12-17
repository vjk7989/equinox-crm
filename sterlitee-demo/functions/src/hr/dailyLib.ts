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
