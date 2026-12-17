// Firestore readers shared by the HR callables and schedulers. The settings document is read defensively: its shape is client-written.
import type { Firestore } from 'firebase-admin/firestore'
import { sanitizeChains, sanitizeCompOff, sanitizeIncentives, sanitizeRegularize } from './policyDefaults'
import type { ApprovalChains, CompOffSettings, Employee, HrSettings, IncentiveSettings, LeaveType, RegularizeSettings, Shift } from './types'

export type Department = { id: string; name: string; headEmail: string }
export type Holiday = { date: string; name: string }
export type LetterTemplate = { id: string; name: string; body: string }
export type Entity = { id: string; name: string; address: string }
export type ServerSettings = HrSettings & {
  departments: Department[]
  holidays: Holiday[]
  entities: Entity[]
  letterTemplates: LetterTemplate[]
  senderEmail: string
  payslipEmailDay: number
  probationReminderDays: number
  statutory: unknown
  compOff: CompOffSettings
  regularize: RegularizeSettings
  incentives: IncentiveSettings
  approvalChains: ApprovalChains
}

const DAY_MS = 24 * 60 * 60 * 1000
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const rows = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter(isRecord) : [])
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
const count = (value: unknown, fallback: number) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback)

export const istDate = (ms: number): string => new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10)
export const addDays = (date: string, days: number): string => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10)
// Strict calendar date: the round trip rejects impossible days such as 2026-02-30 that Date.parse would roll over.
export function isDateText(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

const DEFAULT_SHIFT: Shift = { id: 'general', name: 'General', start: '09:30', end: '18:30', graceMinutes: 15, halfDayMinutes: 240, fullDayMinutes: 480, weeklyOffs: [0], latesPerHalfDay: 3 }
const DEFAULT_LEAVE: LeaveType[] = [
  { id: 'casual', name: 'Casual leave', perYear: 12, accrual: 'monthly', carryForwardCap: 0, paid: true },
  { id: 'sick', name: 'Sick leave', perYear: 12, accrual: 'monthly', carryForwardCap: 0, paid: true },
  { id: 'earned', name: 'Earned leave', perYear: 15, accrual: 'monthly', carryForwardCap: 30, paid: true, encashable: true },
]

export function settingsFrom(stored: unknown): ServerSettings {
  const raw = (isRecord(stored) && isRecord(stored.doc) ? stored.doc : {}) as Record<string, unknown>
  const shifts = rows(raw.shifts).filter(shift => text(shift.id)) as unknown as Shift[]
  const leaveTypes = rows(raw.leaveTypes).filter(type => text(type.id)) as unknown as LeaveType[]
  return {
    shifts: shifts.length ? shifts : [DEFAULT_SHIFT],
    defaultShiftId: text(raw.defaultShiftId) || (shifts[0]?.id ?? DEFAULT_SHIFT.id),
    roleShiftDefaults: isRecord(raw.roleShiftDefaults) ? (raw.roleShiftDefaults as Record<string, string>) : {},
    leaveTypes: leaveTypes.length ? leaveTypes : DEFAULT_LEAVE,
    probationDays: count(raw.probationDays, 180),
    noticeDays: count(raw.noticeDays, 30),
    probationNoticeDays: count(raw.probationNoticeDays, 15),
    probationReminderDays: count(raw.probationReminderDays, 15),
    payslipEmailDay: count(raw.payslipEmailDay, 1),
    departments: rows(raw.departments).map(item => ({ id: text(item.id), name: text(item.name), headEmail: text(item.headEmail).toLowerCase() })).filter(item => item.id),
    holidays: rows(raw.holidays).filter(item => isDateText(item.date)).map(item => ({ date: item.date as string, name: text(item.name) })),
    entities: rows(raw.entities).map(item => ({ id: text(item.id), name: text(item.name), address: text(item.address) })).filter(item => item.id),
    letterTemplates: rows(raw.letterTemplates).map(item => ({ id: text(item.id), name: text(item.name), body: typeof item.body === 'string' ? item.body : '' })).filter(item => item.id),
    senderEmail: text(raw.senderEmail).toLowerCase() || 'info@sterlitee.com',
    statutory: raw.statutory,
    compOff: sanitizeCompOff(raw.compOff),
    regularize: sanitizeRegularize(raw.regularize),
    incentives: sanitizeIncentives(raw.incentives),
    approvalChains: sanitizeChains(raw.approvalChains),
  }
}

export async function loadSettings(db: Firestore): Promise<ServerSettings> {
  return settingsFrom((await db.doc('shared_documents/hr_settings').get()).data())
}

export const toEmployee = (id: string, data: Record<string, unknown>): Employee => ({ ...(data as unknown as Employee), id })

export async function loadEmployees(db: Firestore): Promise<Record<string, Employee>> {
  const snapshot = await db.collection('hr_employees').get()
  return Object.fromEntries(snapshot.docs.map(item => [item.id, toEmployee(item.id, item.data())]))
}

export async function employeeByEmail(db: Firestore, email: string): Promise<Employee | null> {
  const snapshot = await db.collection('hr_employees').where('email', '==', email.toLowerCase()).limit(1).get()
  const found = snapshot.docs[0]
  return found ? toEmployee(found.id, found.data()) : null
}
