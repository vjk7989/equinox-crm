import '../options'
// Approval workflow callables. Clients never write hr_requests: every step goes through these functions.
import { FieldValue, getFirestore, type Firestore, type Transaction } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { approverEmailsOf, approverRolesOf, buildChain, decide } from './approvalsLib'
import { requireActor, type Actor } from './auth'
import { roleIdsByEmail } from './dailyLib'
import { deriveDay, istInstant, weekdayOf } from './attendanceLib'
import { allowedDuringProbation, checkLeaveRequest, countLeaveDays, leaveAvailable, withCompOff } from './leaveLib'
import type { SalaryStructure } from './payrollLib'
import { addDays, employeeByEmail, isDateText, istDate, loadEmployees, loadSettings, toEmployee, type ServerSettings } from './store'
import { effectiveNoticeDays, effectiveShift } from './settingsLib'
import { REQUEST_TYPES, type ApprovalChains, type ApprovalStep, type Employee, type HrRequest, type RequestType } from './types'

const TYPES = REQUEST_TYPES
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000)
const MAX_TEXT = 500
const MAX_AMOUNT = 1e8

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown, max = MAX_TEXT) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const amount = (value: unknown, what: string): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > MAX_AMOUNT) throw new HttpsError('invalid-argument', `${what} must be a positive amount`)
  return Math.round(value * 100) / 100
}
const money = (value: unknown, what: string): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > MAX_AMOUNT) throw new HttpsError('invalid-argument', `${what} must be zero or more`)
  return Math.round(value)
}
const date = (value: unknown, what: string): string => {
  if (!isDateText(value)) throw new HttpsError('invalid-argument', `${what} must be a date`)
  return value
}

function structureFrom(value: unknown): SalaryStructure {
  if (!isRecord(value)) throw new HttpsError('invalid-argument', 'Salary structure is required')
  const allowances = Array.isArray(value.allowances) ? value.allowances.filter(isRecord).slice(0, 20).map(item => ({ name: text(item.name, 60), amount: money(item.amount, 'Allowance') })).filter(item => item.name) : []
  const basic = money(value.basic, 'Basic')
  if (basic <= 0) throw new HttpsError('invalid-argument', 'Basic must be above zero')
  return { basic, hra: money(value.hra ?? 0, 'HRA'), allowances, epf: value.epf === true, esi: value.esi === true, pt: value.pt === true, tds: value.tds === true, ...(typeof value.declarations === 'number' && value.declarations >= 0 ? { declarations: Math.round(value.declarations) } : {}) }
}

type Draft = { target: Employee | null; payload: Record<string, unknown> }

async function leavePayload(db: Firestore, employee: Employee, raw: Record<string, unknown>, settings: ServerSettings): Promise<Record<string, unknown>> {
  const leaveTypes = settings.compOff.enabled ? withCompOff(settings.leaveTypes) : settings.leaveTypes
  const type = leaveTypes.find(item => item.id === raw.leaveTypeId)
  if (!type) throw new HttpsError('invalid-argument', 'Unknown leave type')
  const from = date(raw.from, 'From date')
  const to = date(raw.to, 'To date')
  if (to < from) throw new HttpsError('invalid-argument', 'To date is before From date')
  const halfDay = raw.halfDay === true && from === to
  if (employee.status === 'probation' && !allowedDuringProbation(type.id, { leaveTypes })) {
    const names = leaveTypes.filter(item => allowedDuringProbation(item.id, { leaveTypes })).map(item => item.name)
    throw new HttpsError('failed-precondition', names.length ? `Only ${names.join(', ')} can be taken during probation` : 'No leave can be taken during probation')
  }
  const roleId = roleIdsByEmail((await db.doc('shared_documents/access').get()).data())[(employee.email ?? '').toLowerCase()]
  const weeklyOffs = effectiveShift(employee, roleId, settings)?.weeklyOffs ?? [0]
  const days = countLeaveDays(from, to, halfDay, weeklyOffs, settings.holidays.map(holiday => holiday.date))
  const requests = (await db.collection('hr_requests').where('employeeEmail', '==', employee.email ?? '').get()).docs.map(item => item.data())
  for (const other of requests.filter(item => item.type === 'leave' && item.status !== 'rejected')) {
    const range = other.payload as { from?: string; to?: string } | undefined
    if (range?.from && range.to && from <= range.to && to >= range.from) throw new HttpsError('failed-precondition', 'These dates overlap another leave request')
  }
  const available = leaveAvailable(type, employee, requests, to, { expiryDays: settings.compOff.expiryDays }).balance
  const check = checkLeaveRequest(type, available, days)
  if (!check.ok) throw new HttpsError('failed-precondition', check.error)
  return { leaveTypeId: type.id, from, to, halfDay, days, reason: text(raw.reason) }
}

// Fixing a missed punch: a past day within the allowed window, with the real in and out times.
async function regularizePayload(db: Firestore, employee: Employee, raw: Record<string, unknown>, settings: ServerSettings): Promise<Record<string, unknown>> {
  const day = date(raw.date, 'Date')
  const today = istDate(Date.now())
  if (day > today) throw new HttpsError('invalid-argument', 'Pick today or an earlier date')
  if (daysBetween(day, today) > settings.regularize.maxDaysBack) throw new HttpsError('failed-precondition', `Attendance can only be fixed up to ${settings.regularize.maxDaysBack} days back`)
  if (day < employee.joinDate) throw new HttpsError('invalid-argument', 'That date is before you joined')
  const from = text(raw.in, 5)
  const to = text(raw.out, 5)
  if (!TIME_PATTERN.test(from) || !TIME_PATTERN.test(to)) throw new HttpsError('invalid-argument', 'Enter the in and out times as HH:MM')
  if (to <= from) throw new HttpsError('invalid-argument', 'Out time must be after in time')
  const reason = text(raw.reason)
  if (!reason) throw new HttpsError('invalid-argument', 'Give a reason')
  const [attendance, requests] = await Promise.all([db.doc(`hr_attendance/${employee.id}_${day}`).get(), db.collection('hr_requests').where('employeeEmail', '==', employee.email ?? '').get()])
  if (attendance.data()?.locked === true) throw new HttpsError('failed-precondition', 'This day is locked by payroll')
  if (requests.docs.some(item => item.data().type === 'regularize' && item.data().status === 'pending' && item.data().payload?.date === day)) throw new HttpsError('failed-precondition', 'A fix for this date is already waiting for approval')
  return { date: day, in: from, out: to, reason }
}

// Comp-off: time off for working a weekly off or a holiday, claimed within the configured window.
async function compOffPayload(db: Firestore, employee: Employee, raw: Record<string, unknown>, settings: ServerSettings): Promise<Record<string, unknown>> {
  const day = date(raw.date, 'Date')
  const today = istDate(Date.now())
  const policy = settings.compOff
  if (day > today) throw new HttpsError('invalid-argument', 'Pick the day you worked, not a future date')
  if (policy.claimWindowDays > 0 && daysBetween(day, today) > policy.claimWindowDays) throw new HttpsError('failed-precondition', `Comp-off must be claimed within ${policy.claimWindowDays} days`)
  const halfDay = raw.halfDay === true
  if (halfDay && !policy.halfDayAllowed) throw new HttpsError('failed-precondition', 'Half-day comp-off is not allowed')
  const roleId = roleIdsByEmail((await db.doc('shared_documents/access').get()).data())[(employee.email ?? '').toLowerCase()]
  const weeklyOffs = effectiveShift(employee, roleId, settings)?.weeklyOffs ?? [0]
  if (!weeklyOffs.includes(weekdayOf(day)) && !settings.holidays.some(holiday => holiday.date === day)) throw new HttpsError('failed-precondition', 'Comp-off can only be claimed for work on a weekly off or a holiday')
  const requests = (await db.collection('hr_requests').where('employeeEmail', '==', employee.email ?? '').get()).docs.map(item => item.data())
  if (requests.some(item => item.type === 'compoff' && item.status !== 'rejected' && item.payload?.date === day)) throw new HttpsError('failed-precondition', 'You have already claimed comp-off for this date')
  return { date: day, halfDay, reason: text(raw.reason) }
}

async function buildDraft(db: Firestore, actor: Actor, type: RequestType, raw: Record<string, unknown>, settings: ServerSettings): Promise<Draft> {
  const own = await employeeByEmail(db, actor.email)
  const needOwn = () => {
    if (!own) throw new HttpsError('failed-precondition', 'No employee record for your account. Ask HR.')
    return own
  }
  if (type === 'leave') return { target: needOwn(), payload: { empId: needOwn().id, ...(await leavePayload(db, needOwn(), raw, settings)) } }
  if (type === 'regularize') return { target: needOwn(), payload: { empId: needOwn().id, ...(await regularizePayload(db, needOwn(), raw, settings)) } }
  if (type === 'compoff') return { target: needOwn(), payload: { empId: needOwn().id, ...(await compOffPayload(db, needOwn(), raw, settings)) } }
  if (type === 'advance') return { target: needOwn(), payload: { empId: needOwn().id, amount: amount(raw.amount, 'Amount'), instalments: Math.min(Math.max(Math.round(Number(raw.instalments) || 1), 1), 36), reason: text(raw.reason) } }
  if (type === 'reimbursement') return { target: needOwn(), payload: { empId: needOwn().id, amount: amount(raw.amount, 'Amount'), description: text(raw.description) || 'Reimbursement', ...(isDateText(raw.date) ? { date: raw.date } : {}) } }
  if (type === 'resignation') return { target: needOwn(), payload: { empId: needOwn().id, reason: text(raw.reason), ...(isDateText(raw.lastWorkingDay) ? { lastWorkingDay: raw.lastWorkingDay } : {}) } }
  if (type === 'requisition') {
    const title = text(raw.title, 120)
    if (!title) throw new HttpsError('invalid-argument', 'Title is required')
    const reports = actor.isHr ? [1] : (await db.collection('hr_employees').where('managerEmail', '==', actor.email).limit(1).get()).docs
    if (!reports.length) throw new HttpsError('permission-denied', 'Only HR or managers can open a requisition')
    return { target: own ?? ({ id: '', name: actor.email, email: actor.email, joinDate: '', status: 'confirmed' } as Employee), payload: { title, department: text(raw.department, 80), openings: Math.min(Math.max(Math.round(Number(raw.openings) || 1), 1), 100), reason: text(raw.reason) } }
  }
  if (type === 'incentive') {
    if (!actor.isHr) throw new HttpsError('permission-denied', 'Only HR or admin can enter an incentive')
    const recipient = await db.doc(`hr_employees/${text(raw.empId, 80)}`).get()
    if (!recipient.exists) throw new HttpsError('invalid-argument', 'Unknown employee')
    const month = text(raw.month, 7)
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new HttpsError('invalid-argument', 'Month must look like 2026-11')
    return { target: toEmployee(recipient.id, recipient.data() ?? {}), payload: { empId: recipient.id, month, amount: amount(raw.amount, 'Amount'), label: text(raw.label, 60) || settings.incentives.label, note: text(raw.note) } }
  }
  // probation and revision concern another employee: HR or that employee's manager submits.
  const target = (await db.doc(`hr_employees/${text(raw.empId, 80)}`).get())
  if (!target.exists) throw new HttpsError('invalid-argument', 'Unknown employee')
  const subject = toEmployee(target.id, target.data() ?? {})
  if (!actor.isHr && (subject.managerEmail ?? '').toLowerCase() !== actor.email) throw new HttpsError('permission-denied', 'Only HR or the manager can do this')
  if (type === 'probation') {
    const outcome = raw.outcome
    if (outcome !== 'confirm' && outcome !== 'extend' && outcome !== 'terminate') throw new HttpsError('invalid-argument', 'Outcome must be confirm, extend or terminate')
    const extendDays = outcome === 'extend' ? Math.min(Math.max(Math.round(Number(raw.extendDays) || 0), 1), 365) : 0
    const lastWorkingDay = outcome === 'terminate' ? date(raw.lastWorkingDay, 'Last working day') : ''
    return { target: subject, payload: { empId: subject.id, outcome, ...(extendDays ? { extendDays } : {}), ...(lastWorkingDay ? { lastWorkingDay } : {}), note: text(raw.note) } }
  }
  const designation = text(raw.designation, 80)
  const department = text(raw.department, 80)
  return { target: subject, payload: { empId: subject.id, effectiveDate: date(raw.effectiveDate, 'Effective date'), structure: structureFrom(raw.structure), reason: text(raw.reason), ...(designation ? { designation } : {}), ...(department ? { department } : {}) } }
}

export type NewRequest = { type: RequestType; submitterEmail: string; target: Employee | null; payload: Record<string, unknown>; submitterIsAdmin?: boolean }

// Chain steps held by the submitter themselves (a manager proposing a revision) are approved on submission.
export function newRequest(input: NewRequest, employeesById: Record<string, Employee>, now: number, chains?: ApprovalChains): Omit<HrRequest, 'id'> & { createdAt: number; updatedAt: number } {
  const steps: ApprovalStep[] = input.target ? buildChain(input.type, input.target, employeesById, chains) : []
  const submitter = input.submitterEmail.toLowerCase()
  for (const step of steps) {
    if (step.status === 'pending' && step.approver.kind === 'person' && step.approver.email === submitter && input.type !== 'leave') {
      step.status = 'approved'
      step.actedBy = submitter
      step.actedAt = now
      step.note = 'Proposed'
    } else if (step.status === 'pending' && step.approver.kind === 'role' && step.approver.role === 'admin' && input.submitterIsAdmin && input.type === 'incentive') {
      // An admin entering an incentive is the approver, so nobody else is needed to approve it.
      step.status = 'approved'
      step.actedBy = submitter
      step.actedAt = now
      step.note = 'Entered by admin'
    } else break
  }
  const status = steps.length && steps.every(step => step.status === 'approved') ? 'approved' : 'pending'
  return { type: input.type, employeeEmail: submitter, status, steps, approverEmails: status === 'pending' ? approverEmailsOf(steps) : [], approverRoles: status === 'pending' ? approverRolesOf(steps) : [], payload: input.payload, createdAt: now, updatedAt: now }
}

export const hrSubmit = onCall(async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const data = isRecord(request.data) ? request.data : {}
  const type = TYPES.find(item => item === data.type)
  if (!type) throw new HttpsError('invalid-argument', 'Unknown request type')
  const raw = isRecord(data.payload) ? data.payload : {}
  const settings = await loadSettings(db)
  if (type === 'compoff' && !settings.compOff.enabled) throw new HttpsError('failed-precondition', 'Comp-off claims are switched off')
  if (type === 'regularize' && !settings.regularize.enabled) throw new HttpsError('failed-precondition', 'Attendance fixes are switched off')
  if (type === 'incentive' && !settings.incentives.enabled) throw new HttpsError('failed-precondition', 'Incentives are switched off')
  const draft = await buildDraft(db, actor, type, raw, settings)
  const created = newRequest({ type, submitterEmail: actor.email, target: draft.target, payload: draft.payload, submitterIsAdmin: actor.isAdmin }, await loadEmployees(db), Date.now(), settings.approvalChains)
  const ref = db.collection('hr_requests').doc()
  await db.runTransaction(async tx => {
    const effects = created.status === 'approved' ? await prepareEffects(tx, db, { id: ref.id, ...created } as HrRequest, settings) : null
    tx.set(ref, { id: ref.id, ...created })
    effects?.(tx)
  })
  return { id: ref.id, status: created.status }
})

type Effects = (tx: Transaction) => void

// Reads happen first (transactions forbid reads after writes); the returned function performs the writes.
async function prepareEffects(tx: Transaction, db: Firestore, request: HrRequest, settings: ServerSettings): Promise<Effects | null> {
  const payload = request.payload
  const empId = text(payload.empId, 80)
  if (!empId || !['resignation', 'probation', 'revision', 'regularize'].includes(request.type)) return null
  const employeeRef = db.doc(`hr_employees/${empId}`)
  const employeeSnapshot = await tx.get(employeeRef)
  if (!employeeSnapshot.exists) return null
  const employee = toEmployee(empId, employeeSnapshot.data() ?? {})
  const today = istDate(Date.now())

  if (request.type === 'regularize') {
    const day = text(payload.date, 10)
    const attendanceRef = db.doc(`hr_attendance/${empId}_${day}`)
    const email = (employee.email ?? '').toLowerCase()
    const [existing, access, requests] = await Promise.all([tx.get(attendanceRef), tx.get(db.doc('shared_documents/access')), tx.get(db.collection('hr_requests').where('employeeEmail', '==', email))])
    // Payroll may have locked the day since the request was made; the approval is refused rather than rewriting a closed month.
    if (existing.exists && existing.data()?.locked === true) throw new HttpsError('failed-precondition', 'This day is locked by payroll')
    const shift = effectiveShift(employee, roleIdsByEmail(access.data())[email], settings)
    if (!shift) throw new HttpsError('failed-precondition', 'No shift is configured for this employee')
    const cover = requests.docs.map(item => item.data()).find(item => item.type === 'leave' && item.status === 'approved' && String(item.payload?.from) <= day && String(item.payload?.to) >= day)
    const leaveType = withCompOff(settings.leaveTypes).find(item => item.id === cover?.payload?.leaveTypeId)
    const derived = deriveDay({ date: day, shift, presence: { firstSeen: istInstant(day, text(payload.in, 5)), lastSeen: istInstant(day, text(payload.out, 5)) }, leave: cover ? { half: cover.payload?.halfDay === true, paid: leaveType?.paid !== false } : null, holiday: settings.holidays.some(holiday => holiday.date === day), existing: null })
    const approvedBy = [...request.steps].reverse().find(step => step.status === 'approved')?.actedBy ?? ''
    return write => write.set(attendanceRef, { ...derived, empId, date: day, email, managerEmail: (employee.managerEmail ?? '').toLowerCase(), source: 'hr', correction: { by: approvedBy, at: Date.now(), reason: text(payload.reason), requestId: request.id } })
  }

  if (request.type === 'resignation') {
    const assets = await tx.get(db.collection('hr_assets').where('email', '==', (employee.email ?? '').toLowerCase()).limit(100))
    const resignedOn = istDate((request as HrRequest & { createdAt?: number }).createdAt ?? Date.now())
    const requested = payload.lastWorkingDay
    const noticeDays = effectiveNoticeDays(employee, settings)
    const lastWorkingDay = isDateText(requested) && requested >= resignedOn ? requested : addDays(resignedOn, noticeDays)
    return write => {
      write.set(db.doc(`hr_exits/${empId}`), {
        empId, email: (employee.email ?? '').toLowerCase(), name: employee.name, managerEmail: (employee.managerEmail ?? '').toLowerCase(), department: employee.department ?? '', requestId: request.id,
        reason: text(payload.reason), resignedOn, noticeDays, lastWorkingDay, status: 'notice', clearances: {}, handover: [],
        assets: assets.docs.map(item => ({ id: item.id, name: String(item.data().name ?? ''), returned: false })), createdAt: Date.now(),
      })
      write.update(employeeRef, { status: 'notice', lastWorkingDay })
    }
  }
  if (request.type === 'probation') {
    const outcome = payload.outcome
    const terminating = outcome === 'terminate' && isDateText(payload.lastWorkingDay)
    // A terminated probationer gets the same exit record as a resignation, so clearances and F&F work; an existing record is kept.
    const exitRef = db.doc(`hr_exits/${empId}`)
    const exitExists = terminating ? (await tx.get(exitRef)).exists : false
    const assets = terminating && !exitExists ? await tx.get(db.collection('hr_assets').where('email', '==', (employee.email ?? '').toLowerCase()).limit(100)) : null
    return write => {
      if (outcome === 'confirm') write.update(employeeRef, { status: 'confirmed' })
      else if (outcome === 'extend') write.update(employeeRef, { probationEnd: addDays(employee.probationEnd || today, Number(payload.extendDays) || 0), status: 'probation' })
      else if (terminating) {
        const lastWorkingDay = String(payload.lastWorkingDay)
        write.update(employeeRef, { status: 'notice', lastWorkingDay })
        const base = { empId, email: (employee.email ?? '').toLowerCase(), name: employee.name, managerEmail: (employee.managerEmail ?? '').toLowerCase(), department: employee.department ?? '', requestId: request.id, reason: 'Probation terminated', lastWorkingDay, status: 'notice' }
        write.set(exitRef, exitExists ? base : { ...base, resignedOn: today, noticeDays: 0, clearances: {}, handover: [], assets: (assets?.docs ?? []).map(item => ({ id: item.id, name: String(item.data().name ?? ''), returned: false })), createdAt: Date.now() }, { merge: true })
      }
    }
  }
  const effectiveDate = text(payload.effectiveDate, 10)
  const designation = text(payload.designation, 80)
  const department = text(payload.department, 80)
  const entry = { effectiveDate, structure: payload.structure, requestId: request.id, approvedAt: Date.now(), reason: text(payload.reason), ...(designation ? { designation, previousDesignation: employee.designation ?? '' } : {}), ...(department ? { department, previousDepartment: employee.department ?? '' } : {}) }
  return write => {
    if (designation || department) write.update(employeeRef, { ...(designation ? { designation } : {}), ...(department ? { department } : {}) })
    const privateRef = db.doc(`hr_private/${empId}`)
    write.set(privateRef, { history: FieldValue.arrayUnion(entry), ...(effectiveDate <= today ? { salary: payload.structure } : {}) }, { merge: true })
  }
}

export const hrDecide = onCall(async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const data = isRecord(request.data) ? request.data : {}
  const id = text(data.id, 80)
  const decision = data.decision === 'approve' || data.decision === 'reject' ? data.decision : null
  if (!id || !decision) throw new HttpsError('invalid-argument', 'Request id and decision are required')
  const settings = await loadSettings(db)
  return db.runTransaction(async tx => {
    const ref = db.doc(`hr_requests/${id}`)
    const snapshot = await tx.get(ref)
    if (!snapshot.exists) throw new HttpsError('not-found', 'Request not found')
    const stored = snapshot.data() as HrRequest & { createdAt?: number }
    const result = decide({ ...stored, id }, actor.email, actor.isHr, decision, text(data.note), Date.now(), actor.isAdmin, actor.role)
    if (!result.ok) throw new HttpsError('failed-precondition', result.error)
    const effects = decision === 'approve' && result.request.status === 'approved' ? await prepareEffects(tx, db, { ...result.request, createdAt: stored.createdAt } as HrRequest, settings) : null
    tx.update(ref, { steps: result.request.steps, status: result.request.status, approverEmails: result.request.approverEmails, approverRoles: result.request.approverRoles ?? [], updatedAt: Date.now() })
    effects?.(tx)
    return { status: result.request.status }
  })
})

// Exit sign-offs: the reporting manager, Accounts and HR (ids 'manager', 'accounts', 'hr'); any other id is a department from settings, signed by its head.
export const hrClear = onCall(async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const data = isRecord(request.data) ? request.data : {}
  const empId = text(data.empId, 80)
  const wanted = text(data.dept, 80)
  if (!empId || !wanted) throw new HttpsError('invalid-argument', 'Employee and department are required')
  const ref = db.doc(`hr_exits/${empId}`)
  const exit = await ref.get()
  if (!exit.exists) throw new HttpsError('not-found', 'No exit in progress for this employee')
  const key = wanted.toLowerCase()
  let allowed = actor.isHr
  let id = key
  if (key === 'manager') allowed = allowed || String(exit.data()?.managerEmail ?? '').toLowerCase() === actor.email
  else if (key === 'accounts') allowed = allowed || actor.role === 'accounts'
  else if (key !== 'hr') {
    const settings = await loadSettings(db)
    const department = settings.departments.find(item => item.id === wanted || item.name.toLowerCase() === key)
    if (!department) throw new HttpsError('invalid-argument', 'Unknown department')
    id = department.id
    allowed = allowed || department.headEmail === actor.email
  }
  if (!allowed) throw new HttpsError('permission-denied', 'You cannot sign off this clearance')
  await ref.set({ clearances: { [id]: { by: actor.email, at: Date.now(), note: text(data.note) } } }, { merge: true })
  return { ok: true }
})
