import type { EmployeeStatus, TaxRegime } from '../../functions/src/hr/types'
import type { SalaryStructure } from '../../functions/src/hr/payrollLib'
import type { HrSettings } from './settings'

export const EMPLOYEE_STATUSES: EmployeeStatus[] = ['pre-joining', 'probation', 'confirmed', 'notice', 'exited']

export type EmployeeForm = {
  name: string
  email: string
  crmName: string
  entity: string
  department: string
  designation: string
  managerEmpId: string
  joinDate: string
  status: EmployeeStatus
  probationEnd: string
  shiftId: string // blank inherits the role default
  probationDays: string // blank inherits the global setting
  noticeDays: string
  regime: TaxRegime
}

export const blankEmployee = (settings: HrSettings, joinDate = ''): EmployeeForm => ({
  name: '', email: '', crmName: '', entity: settings.entities[0]?.id ?? '', department: '', designation: '', managerEmpId: '', joinDate, status: 'probation',
  probationEnd: '', shiftId: '', probationDays: '', noticeDays: '', regime: 'new',
})

export const PAN_PATTERN = /^[A-Z]{5}\d{4}[A-Z]$/
export const IFSC_PATTERN = /^[A-Z]{4}0[A-Z0-9]{6}$/
export const AADHAAR_PATTERN = /^\d{12}$/
export const isEmail = (value: string) => value.length <= 120 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
// Date.parse rolls 2026-02-30 over to March, so the parts are compared after parsing.
export const isIsoDate = (value: string): boolean => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return false
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

export type PrivateForm = { pan: string; aadhaar: string; uan: string; esiNo: string; bankHolder: string; bankName: string; account: string; ifsc: string; phone: string; address: string; dob: string; emergencyContact: string }

// Optional fields may be blank; a filled one must be well formed.
export function validatePrivate(form: PrivateForm): Record<string, string> {
  const errors: Record<string, string> = {}
  if (form.pan && !PAN_PATTERN.test(form.pan.toUpperCase())) errors.pan = 'PAN looks like ABCDE1234F'
  if (form.aadhaar && !AADHAAR_PATTERN.test(form.aadhaar.replace(/\s/g, ''))) errors.aadhaar = 'Aadhaar is 12 digits'
  if (form.ifsc && !IFSC_PATTERN.test(form.ifsc.toUpperCase())) errors.ifsc = 'IFSC looks like HDFC0001234'
  if (form.account && !/^\d{6,20}$/.test(form.account.replace(/\s/g, ''))) errors.account = 'Account number is 6 to 20 digits'
  if (form.uan && !/^\d{12}$/.test(form.uan)) errors.uan = 'UAN is 12 digits'
  if (form.dob && !isIsoDate(form.dob)) errors.dob = 'Enter a valid date'
  return errors
}

type Known = { id: string; email?: string; managerEmpId?: string }

// Walks up from the chosen manager; reaching the employee again would make a reporting loop.
export function createsLoop(empId: string, managerEmpId: string, employees: Known[]): boolean {
  const byId = new Map(employees.map(item => [item.id, item]))
  const seen = new Set<string>()
  for (let current = managerEmpId; current; current = byId.get(current)?.managerEmpId ?? '') {
    if (current === empId || seen.has(current)) return true
    seen.add(current)
  }
  return false
}

export function validateEmployee(form: EmployeeForm, empId: string, employees: Known[], crmNames: string[]): Record<string, string> {
  const errors: Record<string, string> = {}
  const email = form.email.trim().toLowerCase()
  if (!form.name.trim()) errors.name = 'Name is required'
  if (!form.joinDate || !isIsoDate(form.joinDate)) errors.joinDate = 'Join date is required'
  if (email && !isEmail(email)) errors.email = 'Enter a valid email'
  else if (email && employees.some(item => item.id !== empId && (item.email ?? '').toLowerCase() === email)) errors.email = 'Another employee already uses this email'
  if (form.crmName && !crmNames.includes(form.crmName)) errors.crmName = 'No CRM user has this name'
  if (form.managerEmpId && form.managerEmpId === empId) errors.managerEmpId = 'An employee cannot report to themselves'
  else if (form.managerEmpId && createsLoop(empId, form.managerEmpId, employees)) errors.managerEmpId = 'This would create a reporting loop'
  if (form.probationEnd && !isIsoDate(form.probationEnd)) errors.probationEnd = 'Enter a valid date'
  for (const key of ['probationDays', 'noticeDays'] as const) {
    if (form[key] !== '' && !(Number.isInteger(Number(form[key])) && Number(form[key]) >= 0 && Number(form[key]) <= 730)) errors[key] = 'Whole days, 0 to 730 (blank inherits)'
  }
  return errors
}

export const addDays = (date: string, days: number): string => new Date(Date.parse(date + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10)

// Optional overrides are stored only when set so the global setting stays the single source otherwise.
export function toEmployeeDoc(form: EmployeeForm, managerEmail: string): Record<string, unknown> {
  const email = form.email.trim().toLowerCase()
  return {
    name: form.name.trim(), ...(email ? { email } : {}), ...(form.crmName ? { crmName: form.crmName } : {}), ...(form.entity ? { entity: form.entity } : {}),
    ...(form.department ? { department: form.department } : {}), ...(form.designation ? { designation: form.designation } : {}),
    ...(form.managerEmpId ? { managerEmpId: form.managerEmpId, managerEmail: managerEmail.toLowerCase() } : { managerEmpId: '', managerEmail: '' }),
    joinDate: form.joinDate, status: form.status, ...(form.probationEnd ? { probationEnd: form.probationEnd } : {}), ...(form.shiftId ? { shiftId: form.shiftId } : { shiftId: '' }),
    ...(form.probationDays !== '' ? { probationDays: Number(form.probationDays) } : {}), ...(form.noticeDays !== '' ? { noticeDays: Number(form.noticeDays) } : {}), regime: form.regime,
  }
}

// Gross is monthly. Defaults: Basic is a share of gross, HRA a share of basic, the rest special allowance.
export function defaultStructure(gross: number, settings: HrSettings): SalaryStructure {
  const basic = Math.round((gross * settings.salaryDefaults.basicPercent) / 100)
  const hra = Math.round((basic * settings.salaryDefaults.hraPercentOfBasic) / 100)
  const special = Math.max(0, gross - basic - hra)
  return { basic, hra, allowances: special ? [{ name: 'Special allowance', amount: special }] : [], epf: true, esi: gross <= settings.statutory.esi.grossLimit, pt: true, tds: true }
}

export const structureGross = (structure: SalaryStructure): number => structure.basic + structure.hra + structure.allowances.reduce((sum, item) => sum + item.amount, 0)

export const newEmployeeId = (now = Date.now()) => 'EMP-' + now.toString(36).toUpperCase()

export type DocExpiry = 'none' | 'expired' | 'soon' | 'ok'
export function expiryState(expiry: string | undefined, today: string, soonDays = 30): DocExpiry {
  if (!expiry) return 'none'
  if (expiry < today) return 'expired'
  return expiry <= addDays(today, soonDays) ? 'soon' : 'ok'
}
