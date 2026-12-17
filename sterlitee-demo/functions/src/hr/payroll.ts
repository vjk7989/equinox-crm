import '../options'
// Payroll run callables: compute (draft, repeatable) -> approve (locks, PDFs, visible to staff). All HR only.
import { FieldPath, getFirestore, type Firestore, type QueryDocumentSnapshot } from 'firebase-admin/firestore'
import { getStorage } from 'firebase-admin/storage'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { deriveDay, summariseMonth } from './attendanceLib'
import { requireActor, requireHr } from './auth'
import { settle, type FnfInput } from './fnfLib'
import { balance } from './leaveLib'
import { computePayslip, runTotals, type Advance, type Claim, type Line, type Payslip, type SalaryStructure, type Ytd } from './payrollLib'
import { renderPayslip, type PdfEntity } from './pdf'
import { effectiveShift } from './settingsLib'
import { addDays, istDate, isDateText, loadSettings, toEmployee, type ServerSettings } from './store'
import { esiPeriodStart, type StatutoryConfig } from './statutoryLib'
import type { AttendanceDay, Employee, Shift } from './types'

const BATCH = 400
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isMonth = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value)
const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)

export const monthDates = (month: string): string[] => {
  const [year, index] = month.split('-').map(Number)
  const last = new Date(Date.UTC(year, index, 0)).getUTCDate()
  return Array.from({ length: last }, (_, day) => `${month}-${String(day + 1).padStart(2, '0')}`)
}
// Indian financial year: April to March. Months left counts the current one.
export const monthsLeftInYear = (month: string): number => {
  const index = Number(month.slice(5, 7))
  return index >= 4 ? 16 - index : 4 - index
}
const yearStartOf = (month: string): string => {
  const [year, index] = month.split('-').map(Number)
  return `${index >= 4 ? year : year - 1}-04`
}

async function commitAll(db: Firestore, writes: ((batch: FirebaseFirestore.WriteBatch) => void)[]): Promise<void> {
  for (let start = 0; start < writes.length; start += BATCH) {
    const batch = db.batch()
    writes.slice(start, start + BATCH).forEach(write => write(batch))
    await batch.commit()
  }
}

// Salary as of the month: the latest revision effective by month end, else the stored current structure.
export function structureFor(privateData: Record<string, unknown> | undefined, month: string): SalaryStructure | null {
  const end = `${month}-31`
  const history = Array.isArray(privateData?.history) ? (privateData!.history as Record<string, unknown>[]).filter(item => isRecord(item) && typeof item.effectiveDate === 'string' && item.effectiveDate <= end && isRecord(item.structure)) : []
  history.sort((a, b) => String(a.effectiveDate).localeCompare(String(b.effectiveDate)))
  const picked = history.length ? history[history.length - 1].structure : privateData?.salary
  return isRecord(picked) && num(picked.basic) > 0 ? (picked as unknown as SalaryStructure) : null
}

function statutoryOf(settings: ServerSettings): StatutoryConfig & { verified?: boolean } {
  return (isRecord(settings.statutory) ? settings.statutory : {}) as StatutoryConfig & { verified?: boolean }
}

async function attendanceFor(db: Firestore, employee: Employee, shift: Shift, month: string, holidays: Set<string>, today: string): Promise<AttendanceDay[]> {
  const dates = monthDates(month)
  const snapshot = await db.collection('hr_attendance').where('empId', '==', employee.id).where('date', '>=', dates[0]).where('date', '<=', dates[dates.length - 1]).get()
  const stored = new Map(snapshot.docs.map(item => [String(item.data().date), item.data() as unknown as AttendanceDay]))
  return dates.map(date => {
    const found = stored.get(date)
    if (found) return found
    const derived = deriveDay({ date, shift, presence: null, leave: null, holiday: holidays.has(date), existing: null })
    // Days that have not happened yet are paid; a missing past day with no record is absent until HR enters it.
    return date > today && derived.status === 'absent' ? { ...derived, status: 'present', paid: 1 } : derived
  })
}

type Money = { id: string; ref: QueryDocumentSnapshot }

async function unpaidClaims(db: Firestore, email: string, month: string): Promise<(Claim & Money)[]> {
  const snapshot = await db.collection('hr_requests').where('employeeEmail', '==', email).get()
  return snapshot.docs
    .filter(item => item.data().type === 'reimbursement' && item.data().status === 'approved' && [undefined, month].includes(item.data().payload?.paidInRun))
    .map(item => ({ id: item.id, ref: item, description: String(item.data().payload?.description ?? ''), amount: num(item.data().payload?.amount) }))
}

// Approved incentives dated up to this month that no run has paid yet (or that this month's run already counts).
// The request's employeeEmail is whoever entered it (HR or admin), so the recipient is matched by payload.empId.
async function pendingIncentives(db: Firestore, empId: string, month: string, label: string): Promise<Line[]> {
  const snapshot = await db.collection('hr_requests').where('payload.empId', '==', empId).get()
  return snapshot.docs
    .filter(item => item.data().type === 'incentive' && item.data().status === 'approved' && String(item.data().payload?.month ?? '') <= month && [undefined, month].includes(item.data().payload?.paidInRun))
    .map(item => ({ name: String(item.data().payload?.label || label), amount: num(item.data().payload?.amount), ref: item.id }))
}

async function openAdvances(db: Firestore, email: string, month: string): Promise<(Advance & Money)[]> {
  const snapshot = await db.collection('hr_requests').where('employeeEmail', '==', email).get()
  return snapshot.docs
    .filter(item => item.data().type === 'advance' && item.data().status === 'approved')
    .map(item => {
      const payload = item.data().payload ?? {}
      const recovered = Object.entries((payload.recoveredByMonth ?? {}) as Record<string, number>).filter(([key]) => key !== month).reduce((sum, [, value]) => sum + num(value), 0)
      const outstanding = Math.max(0, num(payload.amount) - recovered)
      return { id: item.id, ref: item, outstanding, instalment: Math.min(outstanding, Math.round(num(payload.amount) / Math.max(1, num(payload.instalments) || 1))) }
    })
    .filter(item => item.outstanding > 0)
}

// Slips written before one-offs were stored separately are split by their incentive lines (the earnings that carry a request ref).
function grossParts(slip: Record<string, unknown>, inTds: boolean): { regular: number; tax: number } {
  const oneOff = (Array.isArray(slip.earnings) ? slip.earnings : []).filter((line: { ref?: string }) => line.ref).reduce((sum: number, line: { amount?: number }) => sum + num(line.amount), 0)
  const regular = slip.regularGross !== undefined ? num(slip.regularGross) : num(slip.gross) - oneOff
  return { regular, tax: slip.tdsGross !== undefined ? num(slip.tdsGross) : regular + (inTds ? oneOff : 0) }
}

async function yearToDate(db: Firestore, empId: string, month: string, inTds: boolean): Promise<Ytd & { periodGross?: number }> {
  const snapshot = await db.collection('hr_payslips').where('employeeId', '==', empId).get()
  const start = yearStartOf(month)
  const period = esiPeriodStart(month)
  let gross = 0
  let taxPaid = 0
  let periodGross: number | undefined
  for (const item of snapshot.docs) {
    const slip = item.data()
    if (slip.month >= month || slip.month < start || !['approved', 'released'].includes(slip.runStatus)) continue
    const parts = grossParts(slip, inTds)
    gross += parts.tax
    taxPaid += (Array.isArray(slip.deductions) ? slip.deductions : []).filter((line: { name?: string }) => line.name === 'TDS').reduce((sum: number, line: { amount?: number }) => sum + num(line.amount), 0)
    if (slip.month >= period && periodGross === undefined) periodGross = parts.regular // eligibility ignores one-offs
  }
  return { gross, tds: taxPaid, monthsLeft: monthsLeftInYear(month), ...(periodGross !== undefined ? { esiPeriodGross: periodGross } : {}) }
}

export const hrPayrollCompute = onCall({ timeoutSeconds: 300, memory: '512MiB' }, async request => {
  const db = getFirestore()
  requireHr(await requireActor(db, request))
  const month = (request.data as { month?: unknown } | null)?.month
  if (!isMonth(month)) throw new HttpsError('invalid-argument', 'Month must look like 2026-11')
  const runRef = db.doc(`hr_payroll_runs/${month}`)
  const existing = await runRef.get()
  if (existing.exists && existing.data()?.status !== 'computed') throw new HttpsError('failed-precondition', 'This month is approved and locked')
  const settings = await loadSettings(db)
  const statutory = statutoryOf(settings)
  if (statutory.verified !== true) throw new HttpsError('failed-precondition', 'Statutory configuration has not been verified. Verify it in HR settings first.')

  const dates = monthDates(month)
  const today = istDate(Date.now())
  const holidays = new Set(settings.holidays.map(holiday => holiday.date))
  const employees = (await db.collection('hr_employees').get()).docs
    .map(item => toEmployee(item.id, item.data()))
    .filter(employee => ['probation', 'confirmed', 'notice'].includes(employee.status) && employee.joinDate <= dates[dates.length - 1] && (!employee.lastWorkingDay || employee.lastWorkingDay >= dates[0]))

  const slips: (Payslip & { email: string; name: string })[] = []
  const skipped: { empId: string; name: string; reason: string }[] = []
  for (const employee of employees) {
    const email = (employee.email ?? '').toLowerCase()
    const structure = structureFor((await db.doc(`hr_private/${employee.id}`).get()).data(), month)
    if (!structure) {
      skipped.push({ empId: employee.id, name: employee.name, reason: 'No salary structure' })
      continue
    }
    const shift = effectiveShift(employee, undefined, settings)
    if (!shift) {
      skipped.push({ empId: employee.id, name: employee.name, reason: 'No shift' })
      continue
    }
    const summary = summariseMonth(await attendanceFor(db, employee, shift, month, holidays, today), shift)
    const [claims, advances, ytd] = await Promise.all([email ? unpaidClaims(db, email, month) : [], email ? openAdvances(db, email, month) : [], yearToDate(db, employee.id, month, settings.incentives.inTds)])
    const oneOffs = settings.incentives.enabled ? await pendingIncentives(db, employee.id, month, settings.incentives.label) : []
    const slip = computePayslip(employee, structure, summary, claims, advances, { statutory, incentives: settings.incentives }, ytd, month, oneOffs)
    slips.push({ ...slip, email, name: employee.name })
  }

  const now = Date.now()
  const stale = (await db.collection('hr_payslips').where('month', '==', month).get()).docs.filter(item => !slips.some(slip => `${month}_${slip.employeeId}` === item.id))
  await commitAll(db, [
    ...stale.map(item => (batch: FirebaseFirestore.WriteBatch) => batch.delete(item.ref)),
    ...slips.map(slip => (batch: FirebaseFirestore.WriteBatch) => batch.set(db.doc(`hr_payslips/${month}_${slip.employeeId}`), { id: `${month}_${slip.employeeId}`, ...slip, empId: slip.employeeId, month, runStatus: 'computed', released: false })),
    (batch: FirebaseFirestore.WriteBatch) => batch.set(runRef, { month, status: 'computed', computedAt: now, totals: runTotals(slips), skipped }),
  ])
  return { month, count: slips.length, skipped, totals: runTotals(slips) }
})

export const hrPayrollApprove = onCall({ timeoutSeconds: 540, memory: '1GiB' }, async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  requireHr(actor)
  const month = (request.data as { month?: unknown } | null)?.month
  if (!isMonth(month)) throw new HttpsError('invalid-argument', 'Month must look like 2026-11')
  const runRef = db.doc(`hr_payroll_runs/${month}`)
  const run = await runRef.get()
  if (!run.exists || run.data()?.status !== 'computed') throw new HttpsError('failed-precondition', 'Compute this month before approving it')
  const settings = await loadSettings(db)
  const slips = (await db.collection('hr_payslips').where('month', '==', month).get()).docs
  const employees = new Map((await db.collection('hr_employees').get()).docs.map(item => [item.id, toEmployee(item.id, item.data())]))
  const bucket = getStorage().bucket()

  // PDFs first: if rendering or upload fails nothing has been locked yet.
  const paths = new Map<string, string>()
  for (const item of slips) {
    const slip = item.data() as unknown as Payslip & { name: string }
    const employee = employees.get(slip.employeeId)
    const entityRow = settings.entities.find(entity => entity.id === employee?.entity) ?? settings.entities[0]
    const entity: PdfEntity = entityRow ? { name: entityRow.name, address: entityRow.address } : { name: 'Sterlitee' }
    const pdf = await renderPayslip({ ...slip, employeeName: slip.name, designation: employee?.designation, department: employee?.department, joinDate: employee?.joinDate }, entity)
    const path = `hr/${slip.employeeId}/payslips/${month}.pdf`
    await bucket.file(path).save(Buffer.from(pdf), { contentType: 'application/pdf' })
    paths.set(item.id, path)
  }

  const dates = monthDates(month)
  const attendance = (await db.collection('hr_attendance').where('date', '>=', dates[0]).where('date', '<=', dates[dates.length - 1]).get()).docs
  const writes: ((batch: FirebaseFirestore.WriteBatch) => void)[] = [
    ...slips.map(item => (batch: FirebaseFirestore.WriteBatch) => batch.update(item.ref, { runStatus: 'approved', released: true, pdfPath: paths.get(item.id) })),
    ...attendance.map(item => (batch: FirebaseFirestore.WriteBatch) => batch.update(item.ref, { locked: true })),
  ]
  // Claims are paid and advances recovered by this run; recording the month keeps a repeated approval idempotent.
  for (const item of slips) {
    const slip = item.data() as unknown as Payslip & { email: string }
    for (const line of slip.reimbursements) if (line.ref) writes.push(batch => batch.update(db.doc(`hr_requests/${line.ref}`), { 'payload.paidInRun': month }))
    for (const line of slip.earnings) if (line.ref) writes.push(batch => batch.update(db.doc(`hr_requests/${line.ref}`), { 'payload.paidInRun': month }))
    for (const recovery of slip.advanceRecoveries) writes.push(batch => batch.update(db.doc(`hr_requests/${recovery.id}`), new FieldPath('payload', 'recoveredByMonth', month), recovery.amount))
  }
  const now = Date.now()
  writes.push(batch => batch.update(runRef, { status: 'approved', approvedAt: now, approvedBy: actor.email, releasedAt: now, emailedAt: null, settingsSnapshot: { statutory: settings.statutory, payslipEmailDay: settings.payslipEmailDay, senderEmail: settings.senderEmail } }))
  await commitAll(db, writes)
  return { month, status: 'approved', payslips: slips.length }
})

// Full and final settlement for an employee who has an exit record.
export const hrFnf = onCall(async request => {
  const db = getFirestore()
  requireHr(await requireActor(db, request))
  const empId = String((request.data as { empId?: unknown } | null)?.empId ?? '').trim()
  if (!empId) throw new HttpsError('invalid-argument', 'Employee is required')
  const [employeeSnapshot, exitSnapshot, privateSnapshot] = await Promise.all([db.doc(`hr_employees/${empId}`).get(), db.doc(`hr_exits/${empId}`).get(), db.doc(`hr_private/${empId}`).get()])
  if (!employeeSnapshot.exists || !exitSnapshot.exists) throw new HttpsError('not-found', 'No exit in progress for this employee')
  const employee = toEmployee(empId, employeeSnapshot.data() ?? {})
  const exit = exitSnapshot.data() ?? {}
  const lastWorkingDay = String(exit.lastWorkingDay ?? employee.lastWorkingDay ?? '')
  if (!isDateText(lastWorkingDay)) throw new HttpsError('failed-precondition', 'Set the last working day first')
  const month = lastWorkingDay.slice(0, 7)
  const structure = structureFor(privateSnapshot.data(), lastWorkingDay.slice(0, 7))
  if (!structure) throw new HttpsError('failed-precondition', 'No salary structure on file')
  const settings = await loadSettings(db)
  const shift = effectiveShift(employee, undefined, settings)
  if (!shift) throw new HttpsError('failed-precondition', 'No shift configured')

  const holidays = new Set(settings.holidays.map(holiday => holiday.date))
  const all = await attendanceFor(db, employee, shift, month, holidays, istDate(Date.now()))
  const upToLwd = all.filter(day => day.date <= lastWorkingDay)
  const summary = summariseMonth(upToLwd, shift)
  const email = (employee.email ?? '').toLowerCase()
  const requests = email ? (await db.collection('hr_requests').where('employeeEmail', '==', email).get()).docs.map(item => item.data()) : []
  const year = lastWorkingDay.slice(0, 4)
  const encashableLeaveDays = settings.leaveTypes.filter(type => type.encashable).reduce((sum, type) => {
    const taken = requests.filter(item => item.type === 'leave' && item.status === 'approved' && item.payload?.leaveTypeId === type.id && String(item.payload?.from ?? '').startsWith(year)).reduce((total, item) => total + num(item.payload?.days), 0)
    return sum + Math.max(0, balance(type, employee.joinDate, lastWorkingDay, taken, 0).balance)
  }, 0)
  const pendingReimbursements = requests.filter(item => item.type === 'reimbursement' && item.status === 'approved' && item.payload?.paidInRun === undefined).reduce((sum, item) => sum + num(item.payload?.amount), 0)
  const outstandingAdvances = requests.filter(item => item.type === 'advance' && item.status === 'approved').reduce((sum, item) => {
    const recovered = Object.values((item.payload?.recoveredByMonth ?? {}) as Record<string, number>).reduce((total, value) => total + num(value), 0)
    return sum + Math.max(0, num(item.payload?.amount) - recovered)
  }, 0)
  const resignedOn = String(exit.resignedOn ?? '')
  const served = isDateText(resignedOn) ? Math.round((Date.parse(lastWorkingDay) - Date.parse(resignedOn)) / 86400000) : num(exit.noticeDays)
  const assetRecoveries = (Array.isArray(exit.assets) ? exit.assets : []).filter((asset: { returned?: boolean }) => asset.returned !== true).reduce((sum: number, asset: { recovery?: number }) => sum + num(asset.recovery), 0)

  const input: FnfInput = {
    lastWorkingDay, joinDate: employee.joinDate, monthlyGross: structure.basic + structure.hra + structure.allowances.reduce((sum, item) => sum + item.amount, 0), lastBasic: structure.basic,
    paidDays: summary.paidDays, calendarDays: all.length, encashableLeaveDays, pendingReimbursements, outstandingAdvances, noticeShortfallDays: Math.max(0, num(exit.noticeDays) - served), assetRecoveries,
  }
  const result = settle(input)
  await db.doc(`hr_exits/${empId}`).set({ fnf: { ...result, input, computedAt: Date.now() } }, { merge: true })
  return result
})
