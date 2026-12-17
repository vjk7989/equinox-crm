import { createSpec, isRecord } from '../crm/spec'
import type { ChainStepSpec, CompOffSettings, HrSettings as EngineSettings, IncentiveSettings, LeaveType as EngineLeaveType, RegularizeSettings, RequestType, Shift } from '../../functions/src/hr/types'
import { DEFAULT_CHAINS, DEFAULT_COMPOFF, DEFAULT_INCENTIVES, DEFAULT_REGULARIZE, sanitizeChains, sanitizeCompOff, sanitizeIncentives, sanitizeRegularize } from '../../functions/src/hr/policyDefaults'
import { DEFAULT_STATUTORY as ENGINE_STATUTORY, type PtSlab, type StatutoryConfig, type TaxSlab } from '../../functions/src/hr/statutoryLib'

// Non-personal HR configuration shared with every listed user; salaries and IDs live in restricted collections.
export type Entity = { id: string; name: string; address: string; phone?: string; website?: string; rera?: string }
export type ExitClearance = { id: string; label: string }
export type Department = { id: string; name: string; headEmail: string }
export type ChainStep = ChainStepSpec
// Order the editor lists request types in.
export const CHAIN_TYPES: RequestType[] = ['leave', 'advance', 'reimbursement', 'resignation', 'probation', 'regularize', 'compoff', 'revision', 'requisition', 'incentive']
export type ApprovalChains = Record<RequestType, ChainStepSpec[]>
export type Visibility = { celebrationsRoles: string[]; hrTilesRoles: string[]; payrollViewerRoles: string[] }
export type InterviewPolicy = { addToCalendar: boolean; showPosition: boolean }
export type Holiday = { date: string; name: string }
export type LetterTemplate = { id: string; name: string; body: string }
export type AppraisalCycle = { id: string; name: string; from: string; to: string }
export type Statutory = StatutoryConfig & { verified: boolean; verifiedBy: string; verifiedAt: number }
// During probation only leave types marked here can be used (sick leave by default).
export type LeaveType = EngineLeaveType & { probationAllowed: boolean }
export type HrSettings = Omit<EngineSettings, 'leaveTypes'> & {
  leaveTypes: LeaveType[]
  entities: Entity[]
  departments: Department[]
  designations: string[]
  holidays: Holiday[]
  candidateStages: string[]
  onboardingChecklist: string[]
  exitClearances: ExitClearance[]
  compOff: CompOffSettings
  regularize: RegularizeSettings
  incentives: IncentiveSettings
  approvalChains: ApprovalChains
  visibility: Visibility
  interviews: InterviewPolicy
  probationReminderDays: number
  salaryDefaults: { basicPercent: number; hraPercentOfBasic: number }
  payrollDay: number
  payslipEmailDay: number
  statutory: Statutory
  letterTemplates: LetterTemplate[]
  senderEmail: string
  appraisalCycles: AppraisalCycle[]
}

export const MAX_LETTER_BODY = 5000
const MAX_LIST = 200
const MAX_TEMPLATES = 20

export const DEFAULT_STATUTORY: Statutory = { ...ENGINE_STATUTORY, verified: false, verifiedBy: '', verifiedAt: 0 }

// Letterhead from the company website. The registered address is not published there, so the address stays editable.
export const DEFAULT_ENTITY: Entity = {
  id: 'company', name: 'Sterlitee Developers', address: 'Neotown, Electronic City, Bengaluru', phone: '+91 90080 32626', website: 'sterliteeregalpark.in', rera: 'PRM/KA/RERA/1251/308/PR/180925/008098',
}

export const DEFAULT_EXIT_CLEARANCES: ExitClearance[] = [{ id: 'manager', label: 'Reporting manager' }, { id: 'accounts', label: 'Accounts' }, { id: 'hr', label: 'HR' }]

export const DEFAULT_HR_SETTINGS: HrSettings = {
  entities: [DEFAULT_ENTITY],
  departments: [],
  designations: [],
  shifts: [{ id: 'general', name: 'General (Mon-Sat)', start: '09:30', end: '18:30', graceMinutes: 15, halfDayMinutes: 240, fullDayMinutes: 480, weeklyOffs: [0], latesPerHalfDay: 3 }],
  defaultShiftId: 'general',
  roleShiftDefaults: {},
  leaveTypes: [
    { id: 'casual', name: 'Casual leave', perYear: 12, accrual: 'monthly', carryForwardCap: 0, paid: true, probationAllowed: false },
    { id: 'sick', name: 'Sick leave', perYear: 12, accrual: 'monthly', carryForwardCap: 0, paid: true, probationAllowed: true },
    { id: 'earned', name: 'Earned leave', perYear: 15, accrual: 'monthly', carryForwardCap: 30, paid: true, encashable: true, probationAllowed: false },
  ],
  holidays: [],
  candidateStages: ['Applied', 'Screening', 'Interview', 'Offered', 'Joined', 'Rejected'],
  onboardingChecklist: ['Collect ID and address proofs', 'Bank account details', 'Sign offer and policies', 'Create email account', 'Issue assets'],
  exitClearances: DEFAULT_EXIT_CLEARANCES,
  compOff: DEFAULT_COMPOFF,
  regularize: DEFAULT_REGULARIZE,
  incentives: DEFAULT_INCENTIVES,
  approvalChains: DEFAULT_CHAINS,
  visibility: { celebrationsRoles: ['admin', 'hr'], hrTilesRoles: ['admin', 'hr'], payrollViewerRoles: [] },
  interviews: { addToCalendar: true, showPosition: true },
  probationDays: 180,
  probationReminderDays: 15,
  noticeDays: 30,
  probationNoticeDays: 15,
  salaryDefaults: { basicPercent: 50, hraPercentOfBasic: 40 },
  payrollDay: 28,
  payslipEmailDay: 1,
  statutory: DEFAULT_STATUTORY,
  letterTemplates: [],
  senderEmail: 'info@sterlitee.com',
  appraisalCycles: [],
}

const clip = (value: unknown, max: number): string => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const num = (value: unknown, fallback: number, min = 0, max = 1e9): number => (typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : fallback)
const int = (value: unknown, fallback: number, min: number, max: number): number => Math.round(num(value, fallback, min, max))
const isDate = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
const isTime = (value: unknown): value is string => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value)

function list<TItem>(raw: unknown, max: number, clean: (item: Record<string, unknown>) => TItem | null): TItem[] {
  if (!Array.isArray(raw)) return []
  const items: TItem[] = []
  for (const entry of raw) {
    if (items.length >= max) break
    const item = isRecord(entry) ? clean(entry) : null
    if (item) items.push(item)
  }
  return items
}

const uniqueBy = <TItem,>(items: TItem[], key: (item: TItem) => string): TItem[] => {
  const seen = new Set<string>()
  return items.filter(item => !seen.has(key(item)) && seen.add(key(item)))
}
const strings = (raw: unknown, max: number, length: number): string[] =>
  [...new Set((Array.isArray(raw) ? raw : []).map(item => clip(item, length)).filter(Boolean))].slice(0, max)

const cleanTaxSlabs = (raw: unknown, fallback: TaxSlab[]): TaxSlab[] => {
  const slabs = list<TaxSlab>(raw, 12, item => (typeof item.from === 'number' && item.from >= 0 && typeof item.rate === 'number' && item.rate >= 0 && item.rate < 1
    ? { from: item.from, ...(typeof item.to === 'number' && item.to > item.from ? { to: item.to } : {}), rate: item.rate } : null)).sort((a, b) => a.from - b.from)
  // Bands must start at 0 and end open-ended, otherwise some income would silently go untaxed.
  return slabs.length && slabs[0].from === 0 && slabs[slabs.length - 1].to === undefined ? slabs : fallback
}

function cleanStatutory(raw: unknown): Statutory {
  const base = DEFAULT_STATUTORY
  if (!isRecord(raw)) return base
  const epf = isRecord(raw.epf) ? raw.epf : {}
  const esi = isRecord(raw.esi) ? raw.esi : {}
  const tds = isRecord(raw.tds) ? raw.tds : {}
  const rate = (value: unknown, fallback: number) => num(value, fallback, 0, 1)
  const ptSlabs = list<PtSlab>(raw.ptSlabs, 12, item => (typeof item.from === 'number' && item.from >= 0 && typeof item.amount === 'number' && item.amount >= 0
    ? { from: item.from, ...(typeof item.to === 'number' && item.to > item.from ? { to: item.to } : {}), amount: item.amount, ...(typeof item.febAmount === 'number' && item.febAmount >= 0 ? { febAmount: item.febAmount } : {}) } : null)).sort((a, b) => a.from - b.from)
  return {
    epf: { rate: rate(epf.rate, base.epf.rate), wageCap: num(epf.wageCap, base.epf.wageCap), epsRate: rate(epf.epsRate, base.epf.epsRate), epsWageCap: num(epf.epsWageCap, base.epf.epsWageCap) },
    esi: { employeeRate: rate(esi.employeeRate, base.esi.employeeRate), employerRate: rate(esi.employerRate, base.esi.employerRate), grossLimit: num(esi.grossLimit, base.esi.grossLimit) },
    ptSlabs: ptSlabs.length ? ptSlabs : base.ptSlabs,
    tds: {
      newSlabs: cleanTaxSlabs(tds.newSlabs, base.tds.newSlabs), oldSlabs: cleanTaxSlabs(tds.oldSlabs, base.tds.oldSlabs),
      stdDeductionNew: num(tds.stdDeductionNew, base.tds.stdDeductionNew), stdDeductionOld: num(tds.stdDeductionOld, base.tds.stdDeductionOld),
      rebateLimitNew: num(tds.rebateLimitNew, base.tds.rebateLimitNew), rebateMaxNew: num(tds.rebateMaxNew, base.tds.rebateMaxNew),
      rebateLimitOld: num(tds.rebateLimitOld, base.tds.rebateLimitOld), rebateMaxOld: num(tds.rebateMaxOld, base.tds.rebateMaxOld), cess: rate(tds.cess, base.tds.cess),
    },
    verified: raw.verified === true,
    verifiedBy: clip(raw.verifiedBy, 120),
    verifiedAt: num(raw.verifiedAt, 0, 0, 1e14),
  }
}

const flag = (value: unknown, fallback: boolean) => (typeof value === 'boolean' ? value : fallback)
const roleList = (raw: unknown, fallback: string[]): string[] => (Array.isArray(raw) ? [...new Set(raw.map(item => clip(item, 60)).filter(Boolean))].slice(0, 30) : fallback)

// Drops mappings to shifts that no longer exist so an edit cannot leave a role pointing nowhere.
function cleanRoleShifts(raw: unknown, shifts: Shift[]): Record<string, string> {
  if (!isRecord(raw)) return {}
  const ids = new Set(shifts.map(shift => shift.id))
  const entries = Object.entries(raw).filter((entry): entry is [string, string] => entry[0].length <= 60 && typeof entry[1] === 'string' && ids.has(entry[1]))
  return Object.fromEntries(entries.slice(0, MAX_LIST))
}

export function sanitizeHrSettings(raw: unknown): HrSettings {
  if (!isRecord(raw)) return DEFAULT_HR_SETTINGS
  const defaults = DEFAULT_HR_SETTINGS
  const parsedShifts = uniqueBy(list<Shift>(raw.shifts, 20, item => {
    const id = clip(item.id, 40)
    if (!id || !isTime(item.start) || !isTime(item.end)) return null
    const weeklyOffs = Array.isArray(item.weeklyOffs) ? [...new Set(item.weeklyOffs.filter((day): day is number => Number.isInteger(day) && day >= 0 && day <= 6))] : []
    return {
      id, name: clip(item.name, 60) || id, start: item.start, end: item.end, graceMinutes: int(item.graceMinutes, 15, 0, 240), halfDayMinutes: int(item.halfDayMinutes, 240, 0, 1440),
      fullDayMinutes: int(item.fullDayMinutes, 480, 0, 1440), weeklyOffs, latesPerHalfDay: int(item.latesPerHalfDay, 3, 0, 31),
    }
  }), shift => shift.id)
  const shifts = parsedShifts.length ? parsedShifts : defaults.shifts
  const leaveTypes = uniqueBy(list<LeaveType>(raw.leaveTypes, 20, item => {
    const id = clip(item.id, 40), name = clip(item.name, 60)
    if (!id || !name) return null
    return {
      id, name, perYear: num(item.perYear, 0, 0, 366), accrual: item.accrual === 'yearly' ? 'yearly' : 'monthly', carryForwardCap: num(item.carryForwardCap, 0, 0, 366),
      paid: item.paid !== false, ...(item.encashable === true ? { encashable: true } : {}),
      probationAllowed: typeof item.probationAllowed === 'boolean' ? item.probationAllowed : id === 'sick',
    }
  }), type => type.id)
  const stages = strings(raw.candidateStages, 15, 40)
  const entities = uniqueBy(list<Entity>(raw.entities, 10, item => {
    const id = clip(item.id, 40), name = clip(item.name, 120)
    if (!id || !name) return null
    const optional = (key: 'phone' | 'website' | 'rera', max: number) => (clip(item[key], max) ? { [key]: clip(item[key], max) } : {})
    return { id, name, address: clip(item.address, 300), ...optional('phone', 30), ...optional('website', 80), ...optional('rera', 60) }
  }), entity => entity.id)
  const clearances = uniqueBy(list<ExitClearance>(raw.exitClearances, 10, item => (clip(item.id, 40) && clip(item.label, 60) ? { id: clip(item.id, 40), label: clip(item.label, 60) } : null)), item => item.id)
  const salary = isRecord(raw.salaryDefaults) ? raw.salaryDefaults : {}
  const record = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {})
  const visibility = record(raw.visibility), interviews = record(raw.interviews)
  return {
    entities: entities.length ? entities : defaults.entities,
    exitClearances: clearances.length ? clearances : defaults.exitClearances,
    compOff: sanitizeCompOff(raw.compOff),
    regularize: sanitizeRegularize(raw.regularize),
    incentives: sanitizeIncentives(raw.incentives),
    approvalChains: sanitizeChains(raw.approvalChains),
    visibility: {
      celebrationsRoles: roleList(visibility.celebrationsRoles, defaults.visibility.celebrationsRoles), hrTilesRoles: roleList(visibility.hrTilesRoles, defaults.visibility.hrTilesRoles),
      payrollViewerRoles: roleList(visibility.payrollViewerRoles, []),
    },
    interviews: { addToCalendar: flag(interviews.addToCalendar, true), showPosition: flag(interviews.showPosition, true) },
    departments: uniqueBy(list<Department>(raw.departments, MAX_LIST, item => (clip(item.id, 40) && clip(item.name, 80) ? { id: clip(item.id, 40), name: clip(item.name, 80), headEmail: clip(item.headEmail, 120).toLowerCase() } : null)), department => department.id),
    designations: strings(raw.designations, MAX_LIST, 80),
    shifts,
    defaultShiftId: shifts.some(shift => shift.id === raw.defaultShiftId) ? (raw.defaultShiftId as string) : shifts[0].id,
    roleShiftDefaults: cleanRoleShifts(raw.roleShiftDefaults, shifts),
    leaveTypes: leaveTypes.length ? leaveTypes : defaults.leaveTypes,
    holidays: uniqueBy(list<Holiday>(raw.holidays, 100, item => (isDate(item.date) && clip(item.name, 80) ? { date: item.date, name: clip(item.name, 80) } : null)), holiday => holiday.date).sort((a, b) => a.date.localeCompare(b.date)),
    candidateStages: stages.length ? stages : defaults.candidateStages,
    onboardingChecklist: strings(raw.onboardingChecklist, 40, 120),
    probationDays: int(raw.probationDays, defaults.probationDays, 0, 730),
    probationReminderDays: int(raw.probationReminderDays, defaults.probationReminderDays, 0, 90),
    noticeDays: int(raw.noticeDays, defaults.noticeDays, 0, 365),
    probationNoticeDays: int(raw.probationNoticeDays, defaults.probationNoticeDays, 0, 365),
    salaryDefaults: { basicPercent: num(salary.basicPercent, defaults.salaryDefaults.basicPercent, 1, 100), hraPercentOfBasic: num(salary.hraPercentOfBasic, defaults.salaryDefaults.hraPercentOfBasic, 0, 100) },
    payrollDay: int(raw.payrollDay, defaults.payrollDay, 1, 28),
    payslipEmailDay: int(raw.payslipEmailDay, defaults.payslipEmailDay, 1, 28),
    statutory: cleanStatutory(raw.statutory),
    letterTemplates: uniqueBy(list<LetterTemplate>(raw.letterTemplates, MAX_TEMPLATES, item => {
      const id = clip(item.id, 40), name = clip(item.name, 80)
      return id && name && typeof item.body === 'string' ? { id, name, body: item.body.slice(0, MAX_LETTER_BODY) } : null
    }), template => template.id),
    senderEmail: clip(raw.senderEmail, 120).toLowerCase() || defaults.senderEmail,
    appraisalCycles: uniqueBy(list<AppraisalCycle>(raw.appraisalCycles, 20, item => (clip(item.id, 40) && clip(item.name, 80) && isDate(item.from) && isDate(item.to) ? { id: clip(item.id, 40), name: clip(item.name, 80), from: item.from, to: item.to } : null)), cycle => cycle.id),
  }
}

export const HR_SETTINGS_SPEC = createSpec<HrSettings>({
  storageKey: 'sterlitee.hr_settings',
  empty: DEFAULT_HR_SETTINGS,
  fromRemote: sanitizeHrSettings,
  toRemote: settings => ({ version: 1, updatedAt: Date.now(), ...settings }),
})
