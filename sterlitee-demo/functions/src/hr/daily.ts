import '../options'
// Nightly HR job (23:30 IST). Every step is idempotent: re-running the same night changes nothing.
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { getStorage } from 'firebase-admin/storage'
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { sendMail } from '../gmailApi'
import { deriveDay, istInstant, type LeaveCover, type Presence } from './attendanceLib'
import { daysUntil, expiringDocuments, payslipEmailDue, probationReviewDue, roleIdsByEmail, shouldOffboard, upcomingCelebrations } from './dailyLib'
import { offboardEmployee } from './offboard'
import { newRequest } from './requests'
import { effectiveShift } from './settingsLib'
import { addDays, istDate, loadEmployees, loadSettings, type ServerSettings } from './store'
import type { AttendanceDay, Employee } from './types'

const ACTIVE = ['probation', 'confirmed', 'notice']

const millis = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    return Number.isNaN(parsed) ? undefined : parsed
  }
  const stamp = value as { toMillis?: () => number } | null
  return typeof stamp?.toMillis === 'function' ? stamp.toMillis() : undefined
}
const escapeHtml = (value: string) => value.replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char] ?? char)

async function mail(settings: ServerSettings, to: string, subject: string, html: string): Promise<boolean> {
  if (!to) return false
  try {
    await sendMail(settings.senderEmail, to, subject, html)
    return true
  } catch (error) {
    console.warn('hrDaily email failed', to, subject, error)
    return false
  }
}

// Presence pings plus that day's login and logout events give the first and last time the person was in the app.
async function presenceFor(db: Firestore, email: string, date: string): Promise<Presence> {
  const start = istInstant(date, '00:00')
  const end = start + 24 * 60 * 60 * 1000
  const [ping, events] = await Promise.all([
    db.doc(`hr_presence/${email}_${date}`).get(),
    db.collection('activity_log').where('email', '==', email).where('at', '>=', new Date(start).toISOString()).where('at', '<', new Date(end).toISOString()).get(),
  ])
  const seen: number[] = []
  const first = millis(ping.data()?.firstPing)
  const last = millis(ping.data()?.lastPing)
  if (first !== undefined) seen.push(first)
  if (last !== undefined) seen.push(last)
  for (const item of events.docs) {
    const at = millis(item.data().at)
    if (at !== undefined && ['login', 'logout'].includes(String(item.data().event))) seen.push(at)
  }
  return seen.length ? { firstSeen: Math.min(...seen), lastSeen: Math.max(...seen) } : null
}

async function deriveAttendance(db: Firestore, employees: Employee[], settings: ServerSettings, access: unknown, today: string): Promise<void> {
  const roles = roleIdsByEmail(access)
  const holidays = new Set(settings.holidays.map(holiday => holiday.date))
  const leave = (await db.collection('hr_requests').where('type', '==', 'leave').get()).docs.map(item => item.data()).filter(item => item.status === 'approved')
  const dates = [addDays(today, -1), today]
  for (const employee of employees) {
    const email = (employee.email ?? '').toLowerCase()
    const shift = effectiveShift(employee, roles[email], settings)
    if (!email || !shift) continue
    for (const date of dates) {
      if (date < employee.joinDate || (employee.lastWorkingDay && date > employee.lastWorkingDay)) continue
      const ref = db.doc(`hr_attendance/${employee.id}_${date}`)
      const existing = (await ref.get()).data() as (AttendanceDay & Record<string, unknown>) | undefined
      if (existing && (existing.locked || existing.correction)) continue
      const cover = leave.find(item => item.employeeEmail === email && item.payload?.from <= date && item.payload?.to >= date)
      const covered: LeaveCover = cover ? { half: cover.payload.halfDay === true, paid: settings.leaveTypes.find(type => type.id === cover.payload.leaveTypeId)?.paid !== false } : null
      const day = deriveDay({ date, shift, presence: await presenceFor(db, email, date), leave: covered, holiday: holidays.has(date), existing: null })
      await ref.set({ ...day, empId: employee.id, email, managerEmail: (employee.managerEmail ?? '').toLowerCase(), source: 'auto' })
    }
  }
}

async function probationReviews(db: Firestore, employees: Employee[], employeesById: Record<string, Employee>, settings: ServerSettings, today: string): Promise<void> {
  for (const employee of employees) {
    const marked = employee as Employee & { probationRequestFor?: string }
    if (!probationReviewDue(marked, today, settings.probationReminderDays)) continue
    const ref = db.collection('hr_requests').doc()
    const created = newRequest({ type: 'probation', submitterEmail: '', target: employee, payload: { empId: employee.id, outcome: 'confirm', proposed: true, probationEnd: employee.probationEnd } }, employeesById, Date.now(), settings.approvalChains)
    await db.runTransaction(async tx => {
      tx.set(ref, { id: ref.id, ...created })
      tx.update(db.doc(`hr_employees/${employee.id}`), { probationRequestFor: employee.probationEnd })
    })
    await mail(settings, (employee.managerEmail ?? '').toLowerCase(), `Probation review due: ${employee.name}`, `<p>${escapeHtml(employee.name)}'s probation ends on ${escapeHtml(employee.probationEnd ?? '')} (${Math.max(0, daysUntil(today, employee.probationEnd ?? today))} days). Please review it in the CRM under My HR, Approvals.</p>`)
  }
}

async function documentExpiries(db: Firestore, employeesById: Record<string, Employee>, settings: ServerSettings, today: string): Promise<void> {
  const privateDocs = await db.collection('hr_private').get()
  for (const item of privateDocs.docs) {
    const employee = employeesById[item.id]
    if (!employee || !ACTIVE.includes(employee.status)) continue
    for (const expiring of expiringDocuments(item.data().documents, today)) {
      const html = `<p>${escapeHtml(employee.name)}'s ${escapeHtml(expiring.type)} expires on ${escapeHtml(expiring.expiry)}.</p>`
      await mail(settings, settings.senderEmail, `Document expiring: ${employee.name} - ${expiring.type}`, html)
      await mail(settings, (employee.email ?? '').toLowerCase(), `Your ${expiring.type} expires on ${expiring.expiry}`, html)
    }
  }
}

// Feeds the HR dashboard tile: only names, day and month, and years of service. The date of birth year never leaves hr_private.
async function publishCelebrations(db: Firestore, employees: Employee[], today: string): Promise<void> {
  const dobByEmpId: Record<string, unknown> = {}
  for (const item of (await db.collection('hr_private').get()).docs) dobByEmpId[item.id] = (item.data().personal as { dob?: unknown } | undefined)?.dob
  await db.doc('hr_celebrations/upcoming').set({ items: upcomingCelebrations(employees, dobByEmpId, today), updatedAt: Date.now() })
}

async function offboardDue(db: Firestore, employees: Employee[], today: string): Promise<void> {
  for (const employee of employees) {
    if (!shouldOffboard(employee, today) || !employee.email) continue
    try {
      await offboardEmployee(db, { email: employee.email })
    } catch (error) {
      console.warn('hrDaily offboard failed', employee.id, error)
    }
  }
}

async function emailPayslips(db: Firestore, settings: ServerSettings, today: string): Promise<void> {
  const runs = await db.collection('hr_payroll_runs').where('status', '==', 'approved').get()
  const bucket = getStorage().bucket()
  for (const run of runs.docs) {
    if (run.data().emailedAt || !payslipEmailDue(run.id, today, settings.payslipEmailDay)) continue
    const slips = (await db.collection('hr_payslips').where('month', '==', run.id).get()).docs
    let pending = 0
    for (const slip of slips) {
      const data = slip.data()
      if (data.emailedAt) continue
      if (!data.email || !data.pdfPath) {
        // Nothing can be sent, but the run must not look fully emailed.
        pending += 1
        console.warn('hrDaily payslip cannot be emailed: missing email or PDF', slip.id)
        continue
      }
      try {
        const [pdf] = await bucket.file(String(data.pdfPath)).download()
        await sendMail(settings.senderEmail, String(data.email), `Payslip for ${run.id}`, `<p>Dear ${escapeHtml(String(data.name ?? ''))}, your payslip for ${escapeHtml(run.id)} is attached. It is also available in the CRM under My HR.</p>`, [{ filename: `payslip-${run.id}.pdf`, contentType: 'application/pdf', data: pdf }])
        await slip.ref.update({ emailedAt: Date.now() })
      } catch (error) {
        pending += 1
        console.warn('hrDaily payslip email failed', slip.id, error)
      }
    }
    if (!pending) await run.ref.update({ emailedAt: Date.now() })
  }
}

export async function runHrDaily(db: Firestore, now: number): Promise<void> {
  const today = istDate(now)
  const [settings, employeesById, access] = await Promise.all([loadSettings(db), loadEmployees(db), db.doc('shared_documents/access').get()])
  const everyone = Object.values(employeesById)
  const active = everyone.filter(employee => ACTIVE.includes(employee.status))
  const steps: [string, () => Promise<void>][] = [
    ['attendance', () => deriveAttendance(db, active, settings, access.data(), today)],
    ['celebrations', () => publishCelebrations(db, everyone, today)],
    ['offboarding', () => offboardDue(db, everyone, today)],
    ['payslips', () => emailPayslips(db, settings, today)],
  ]
  // Emails with no per-item marker run once per day, tracked in a server-only document.
  const doneRef = db.doc(`hr_daily/${today}`)
  const done = new Set<string>((await doneRef.get()).data()?.done ?? [])
  for (const [key, job] of [['probation', () => probationReviews(db, active, employeesById, settings, today)], ['expiry', () => documentExpiries(db, employeesById, settings, today)]] as [string, () => Promise<void>][]) {
    if (!done.has(key)) steps.push([key, async () => { await job(); done.add(key); await doneRef.set({ done: [...done] }, { merge: true }) }])
  }
  for (const [name, step] of steps) {
    try {
      await step()
    } catch (error) {
      console.error(`hrDaily ${name} failed`, error)
    }
  }
}

export const hrDaily = onSchedule({ schedule: '30 23 * * *', timeZone: 'Asia/Kolkata', timeoutSeconds: 540, memory: '512MiB', retryCount: 0 }, async () => {
  await runHrDaily(getFirestore(), Date.now())
})
