// Shared shapes for the pure HR engines. Dates are 'YYYY-MM-DD' (IST calendar dates), months 'YYYY-MM', instants epoch milliseconds.

export type EmployeeStatus = 'pre-joining' | 'probation' | 'confirmed' | 'notice' | 'exited'
export type TaxRegime = 'new' | 'old'

export interface Employee {
  id: string
  name: string
  email?: string
  crmName?: string
  entity?: string
  department?: string
  designation?: string
  managerEmpId?: string
  managerEmail?: string
  joinDate: string
  status: EmployeeStatus
  probationEnd?: string
  lastWorkingDay?: string
  shiftId?: string
  regime?: TaxRegime
  probationDays?: number // per-employee override of the global default
  noticeDays?: number
}

export type RequestType = 'leave' | 'advance' | 'reimbursement' | 'revision' | 'requisition' | 'resignation' | 'probation'
export type StepApprover = { kind: 'person'; email: string } | { kind: 'role'; role: 'hr' | 'admin' }
export type StepStatus = 'pending' | 'approved' | 'rejected'
export type ApprovalStep = { approver: StepApprover; status: StepStatus; actedBy?: string; actedAt?: number; note?: string }
export type RequestStatus = 'pending' | 'approved' | 'rejected'

export interface HrRequest {
  id: string
  type: RequestType
  employeeEmail: string
  status: RequestStatus
  steps: ApprovalStep[]
  // Email of the current pending person step, so "waiting for me" is one array-contains query. Role steps leave it empty.
  approverEmails: string[]
  payload: Record<string, unknown>
}

export interface Shift {
  id: string
  name: string
  start: string // 'HH:MM' IST; an end earlier than the start means the shift crosses midnight
  end: string
  graceMinutes: number
  halfDayMinutes: number // worked minutes below this count as absent
  fullDayMinutes: number // worked minutes from this count as a full day
  weeklyOffs: number[] // 0 Sunday .. 6 Saturday
  latesPerHalfDay?: number // every N late marks cost half a day; 0 or missing turns it off
}

export type AttendanceStatus = 'present' | 'late' | 'half-day' | 'absent' | 'leave' | 'half-leave' | 'holiday' | 'weekly-off'

export interface AttendanceDay {
  date: string
  status: AttendanceStatus
  in?: number
  out?: number
  minutes: number
  late: boolean
  paid: number // paid fraction of the day, 0 to 1
  source: 'auto' | 'hr'
  locked?: boolean
  correction?: { by: string; at: number; reason: string }
}

export interface LeaveType {
  id: string
  name: string
  perYear: number
  accrual: 'monthly' | 'yearly'
  carryForwardCap: number
  paid: boolean
  encashable?: boolean
  probationAllowed?: boolean // usable while the employee is on probation
}

export interface HrSettings {
  shifts: Shift[]
  defaultShiftId: string
  roleShiftDefaults: Record<string, string> // CRM roleId -> shiftId
  leaveTypes: LeaveType[]
  probationDays: number
  noticeDays: number
  probationNoticeDays: number
}
