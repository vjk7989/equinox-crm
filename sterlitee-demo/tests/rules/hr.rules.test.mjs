import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { collection, deleteDoc, doc, getDoc, getDocs, query, setDoc, updateDoc, where } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const PROJECT_ID = 'demo-regal-park'
const OWNER = 'info@sterlitee.com'
const HR = 'hr@example.com'
const ADMIN = 'boss@example.com'
const EMP = 'emp@example.com'
const MGR = 'mgr@example.com'
const PEER = 'peer@example.com'
const ACCOUNTS = 'accounts@example.com'
const CUSTOM = 'recruiter@example.com'
const STRANGER = 'stranger@example.com'
const DAY = '2026-12-17'

let env

const as = email => env.authenticatedContext(email, { email, email_verified: true }).firestore()
const anonymous = () => env.unauthenticatedContext().firestore()
const seed = (path, data) => env.withSecurityRulesDisabled(context => setDoc(doc(context.firestore(), path), data))

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') },
  })
})

afterAll(async () => {
  await env?.cleanup()
})

beforeEach(async () => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore()
    const put = (path, data) => setDoc(doc(db, path), data)
    await put(`allowlist/${HR}`, { role: 'hr' })
    await put(`allowlist/${ADMIN}`, { role: 'admin' })
    await put(`allowlist/${EMP}`, { role: 'sales' })
    await put(`allowlist/${MGR}`, { role: 'sales' })
    await put(`allowlist/${PEER}`, { role: 'sales' })
    await put(`allowlist/${ACCOUNTS}`, { role: 'accounts' })
    // A custom role that was granted an HR page in the roles sheet; pages never grant data.
    await put(`allowlist/${CUSTOM}`, { role: 'recruiter' })
    await put('hr_employees/E1', { name: 'Emp One', email: EMP, managerEmail: MGR, status: 'Active' })
    await put('hr_employees/E2', { name: 'Peer Two', email: PEER, managerEmail: 'other-mgr@example.com', status: 'Active' })
    await put('hr_private/E1', { salary: { ctc: 600000 }, pan: 'TEST0000X' })
    await put('hr_attendance/E1_2026-12-16', { empId: 'E1', date: '2026-12-16', email: EMP, managerEmail: MGR, status: 'absent', source: 'auto', minutes: 0, locked: false })
    await put('hr_attendance/E1_2026-11-01', { empId: 'E1', date: '2026-11-01', email: EMP, managerEmail: MGR, status: 'present', source: 'auto', minutes: 480, locked: true })
    await put('hr_attendance/E2_2026-12-16', { empId: 'E2', date: '2026-12-16', email: PEER, managerEmail: 'other-mgr@example.com', status: 'present', source: 'auto', locked: false })
    await put('hr_requests/R1', { type: 'leave', employeeEmail: EMP, approverEmails: [MGR], status: 'pending' })
    await put('hr_candidates/C1', { name: 'Cand', stage: 'Applied' })
    await put('hr_letters/LT1', { email: EMP, kind: 'offer' })
    await put('hr_assets/A1', { email: EMP, item: 'Laptop' })
    await put('hr_payroll_runs/2026-11', { month: '2026-11', status: 'approved' })
    await put('hr_payslips/P-released', { email: EMP, empId: 'E1', month: '2026-11', released: true, net: 1 })
    await put('hr_payslips/P-draft', { email: EMP, empId: 'E1', month: '2026-12', released: false, net: 1 })
    await put('hr_kpis/K1', { name: 'Calls' })
    await put('hr_kpi_actuals/KA2', { empId: 'E2', value: 1 })
    await put('hr_appraisals/AP-self', { email: EMP, managerEmail: MGR, status: 'self', cycle: '2026' })
    await put('hr_appraisals/AP-mgr', { email: EMP, managerEmail: MGR, status: 'manager', cycle: '2025' })
    await put('hr_exits/E1', { status: 'notice', clearances: {} })
    await put('shared_documents/hr_settings', { version: 1 })
    await put('hr_daily/state', { last: 1 })
    await put('hr_audit/AU1', { byEmail: HR })
    await put(`hr_presence/${EMP}_${DAY}`, { email: EMP, date: DAY, firstPing: 1, lastPing: 1 })
  })
})

const HR_STAFF = [['hr', HR], ['admin', ADMIN], ['owner', OWNER]]
const NON_HR = [['employee', EMP], ['manager', MGR], ['accounts', ACCOUNTS], ['custom role with HR page', CUSTOM]]

describe('hr_employees', () => {
  it('listed users read; unlisted and unauthenticated do not', async () => {
    await assertSucceeds(getDoc(doc(as(EMP), 'hr_employees/E2')))
    await assertFails(getDoc(doc(as(STRANGER), 'hr_employees/E1')))
    await assertFails(getDoc(doc(anonymous(), 'hr_employees/E1')))
  })

  it.each(HR_STAFF)('%s writes', async (_label, email) => {
    await assertSucceeds(updateDoc(doc(as(email), 'hr_employees/E1'), { status: 'Notice' }))
  })

  it.each(NON_HR)('%s cannot write', async (_label, email) => {
    await assertFails(updateDoc(doc(as(email), 'hr_employees/E1'), { managerEmail: email }))
  })
})

describe('hr_private (salary, ids)', () => {
  it.each(HR_STAFF)('%s reads and writes', async (_label, email) => {
    await assertSucceeds(getDoc(doc(as(email), 'hr_private/E1')))
    await assertSucceeds(setDoc(doc(as(email), 'hr_private/E1'), { salary: { ctc: 700000 } }))
  })

  it('the employee reads their own record but cannot write it', async () => {
    await assertSucceeds(getDoc(doc(as(EMP), 'hr_private/E1')))
    await assertFails(setDoc(doc(as(EMP), 'hr_private/E1'), { salary: { ctc: 9e9 } }))
  })

  it('self match is case-insensitive on the token email', async () => {
    await assertSucceeds(getDoc(doc(as('Emp@Example.com'), 'hr_private/E1')))
  })

  it.each([['manager', MGR], ['peer', PEER], ['accounts', ACCOUNTS], ['custom role with HR page', CUSTOM], ['unlisted', STRANGER]])('%s cannot read', async (_label, email) => {
    await assertFails(getDoc(doc(as(email), 'hr_private/E1')))
  })

  it('missing employee record → nobody but HR', async () => {
    await assertFails(getDoc(doc(as(EMP), 'hr_private/E404')))
  })
})

describe('hr_presence', () => {
  const id = (email, date = DAY) => `${email}_${date}`
  const ping = (email, extra = {}) => ({ email, date: DAY, firstPing: 5, lastPing: 5, ...extra })

  it('creates own doc with id <email>_<date>', async () => {
    await assertSucceeds(setDoc(doc(as(PEER), 'hr_presence', id(PEER)), ping(PEER)))
  })

  it('wrong id, someone else\'s email, or extra keys are denied', async () => {
    await assertFails(setDoc(doc(as(PEER), 'hr_presence', id(PEER, '2026-12-18')), ping(PEER)))
    await assertFails(setDoc(doc(as(PEER), 'hr_presence', id(MGR)), ping(MGR)))
    await assertFails(setDoc(doc(as(PEER), 'hr_presence', id(MGR)), ping(PEER)))
    await assertFails(setDoc(doc(as(PEER), 'hr_presence', id(PEER)), ping(PEER, { status: 'present' })))
  })

  it('HR cannot write presence for someone else', async () => {
    await assertFails(setDoc(doc(as(HR), 'hr_presence', id(PEER)), ping(PEER)))
  })

  it('owner updates lastPing only; firstPing/date/email are fixed', async () => {
    const ref = `hr_presence/${id(EMP)}`
    await assertSucceeds(updateDoc(doc(as(EMP), ref), { lastPing: 9 }))
    await assertFails(updateDoc(doc(as(EMP), ref), { firstPing: 0 }))
    await assertFails(updateDoc(doc(as(EMP), ref), { date: '2026-12-01' }))
    await assertFails(updateDoc(doc(as(EMP), ref), { extra: true }))
    await assertFails(updateDoc(doc(as(PEER), ref), { lastPing: 9 }))
  })

  it('read: self and HR only', async () => {
    const ref = `hr_presence/${id(EMP)}`
    await assertSucceeds(getDoc(doc(as(EMP), ref)))
    await assertSucceeds(getDoc(doc(as(HR), ref)))
    await assertFails(getDoc(doc(as(MGR), ref)))
    await assertFails(getDoc(doc(as(PEER), ref)))
  })

  it('cannot be deleted', async () => {
    await assertFails(deleteDoc(doc(as(EMP), `hr_presence/${id(EMP)}`)))
  })
})

describe('hr_attendance', () => {
  const OPEN = 'hr_attendance/E1_2026-12-16'
  const LOCKED = 'hr_attendance/E1_2026-11-01'
  const fix = (extra = {}) => ({ status: 'present', minutes: 480, source: 'hr', correction: { reason: 'forgot to log in', by: MGR }, ...extra })

  it('read: self, manager and HR; not peers, accounts or custom roles', async () => {
    await assertSucceeds(getDoc(doc(as(EMP), OPEN)))
    await assertSucceeds(getDoc(doc(as(MGR), OPEN)))
    await assertSucceeds(getDoc(doc(as(HR), OPEN)))
    for (const email of [PEER, ACCOUNTS, CUSTOM]) await assertFails(getDoc(doc(as(email), OPEN)))
  })

  it('list queries filtered on own email / managerEmail are allowed; unfiltered are not', async () => {
    await assertSucceeds(getDocs(query(collection(as(EMP), 'hr_attendance'), where('email', '==', EMP))))
    await assertSucceeds(getDocs(query(collection(as(MGR), 'hr_attendance'), where('managerEmail', '==', MGR))))
    await assertFails(getDocs(collection(as(EMP), 'hr_attendance')))
    await assertFails(getDocs(query(collection(as(MGR), 'hr_attendance'), where('managerEmail', '==', 'other-mgr@example.com'))))
  })

  it('manager corrects an unlocked team day with a reason', async () => {
    await assertSucceeds(updateDoc(doc(as(MGR), OPEN), fix()))
  })

  it('HR corrects any unlocked day', async () => {
    await assertSucceeds(updateDoc(doc(as(HR), 'hr_attendance/E2_2026-12-16'), fix()))
  })

  it('locked day is denied even for HR and owner', async () => {
    await assertFails(updateDoc(doc(as(MGR), LOCKED), fix()))
    await assertFails(updateDoc(doc(as(HR), LOCKED), fix()))
    await assertFails(updateDoc(doc(as(OWNER), LOCKED), fix()))
  })

  it('reason required: missing, empty or non-string reason denied', async () => {
    await assertFails(updateDoc(doc(as(MGR), OPEN), fix({ correction: { by: MGR } })))
    await assertFails(updateDoc(doc(as(MGR), OPEN), fix({ correction: { reason: '' } })))
    await assertFails(updateDoc(doc(as(MGR), OPEN), fix({ correction: { reason: 42 } })))
    await assertFails(updateDoc(doc(as(MGR), OPEN), fix({ correction: 'forgot' })))
  })

  it('correction must change: status-only edit denied', async () => {
    await assertFails(updateDoc(doc(as(MGR), OPEN), { status: 'present', source: 'hr' }))
  })

  it('source must be hr', async () => {
    await assertFails(updateDoc(doc(as(MGR), OPEN), fix({ source: 'auto' })))
  })

  it('extra keys denied: locked, email, managerEmail, empId, unknown', async () => {
    // locked: false on an unlocked row is a no-op, so it is not an affected key.
    for (const extra of [{ locked: true }, { email: MGR }, { managerEmail: PEER }, { empId: 'E2' }, { bonus: 1 }]) {
      await assertFails(updateDoc(doc(as(MGR), OPEN), fix(extra)))
    }
  })

  it('employee cannot correct their own day; peer cannot correct', async () => {
    await assertFails(updateDoc(doc(as(EMP), OPEN), fix()))
    await assertFails(updateDoc(doc(as(PEER), OPEN), fix()))
  })

  it('manager of a different team cannot correct', async () => {
    await assertFails(updateDoc(doc(as(MGR), 'hr_attendance/E2_2026-12-16'), fix()))
  })

  it('HR create requires source hr, allowed keys and a reason', async () => {
    const row = { empId: 'E2', date: DAY, email: PEER, managerEmail: 'other-mgr@example.com', status: 'present', source: 'hr', locked: false, correction: { reason: 'manual entry' } }
    await assertSucceeds(setDoc(doc(as(HR), `hr_attendance/E2_${DAY}`), row))
    await assertFails(setDoc(doc(as(HR), 'hr_attendance/x1'), { ...row, source: 'auto' }))
    await assertFails(setDoc(doc(as(HR), 'hr_attendance/x2'), { ...row, correction: { reason: '' } }))
    await assertFails(setDoc(doc(as(HR), 'hr_attendance/x3'), { ...row, extra: 1 }))
  })

  it('non-HR create denied, including managers', async () => {
    await assertFails(setDoc(doc(as(MGR), `hr_attendance/E1_${DAY}`), { empId: 'E1', date: DAY, email: EMP, managerEmail: MGR, status: 'present', source: 'hr', correction: { reason: 'x' } }))
  })

  it('delete denied for everyone', async () => {
    await assertFails(deleteDoc(doc(as(HR), OPEN)))
    await assertFails(deleteDoc(doc(as(MGR), OPEN)))
  })
})

describe('hr_audit', () => {
  it('listed user creates an entry signed with their own email only', async () => {
    await assertSucceeds(setDoc(doc(as(MGR), 'hr_audit/AU2'), { byEmail: MGR, action: 'correct' }))
    await assertFails(setDoc(doc(as(MGR), 'hr_audit/AU3'), { byEmail: HR, action: 'correct' }))
    await assertFails(setDoc(doc(as(STRANGER), 'hr_audit/AU4'), { byEmail: STRANGER }))
  })

  it('read by HR only; entries are immutable', async () => {
    await assertSucceeds(getDoc(doc(as(HR), 'hr_audit/AU1')))
    await assertFails(getDoc(doc(as(MGR), 'hr_audit/AU1')))
    await assertFails(updateDoc(doc(as(HR), 'hr_audit/AU1'), { byEmail: HR, edited: true }))
    await assertFails(deleteDoc(doc(as(OWNER), 'hr_audit/AU1')))
  })
})

describe('hr_requests', () => {
  it('read: requester, approver and HR', async () => {
    await assertSucceeds(getDoc(doc(as(EMP), 'hr_requests/R1')))
    await assertSucceeds(getDoc(doc(as(MGR), 'hr_requests/R1')))
    await assertSucceeds(getDoc(doc(as(HR), 'hr_requests/R1')))
    for (const email of [PEER, ACCOUNTS, CUSTOM]) await assertFails(getDoc(doc(as(email), 'hr_requests/R1')))
  })

  it('own-requests and to-approve queries are allowed', async () => {
    await assertSucceeds(getDocs(query(collection(as(EMP), 'hr_requests'), where('employeeEmail', '==', EMP))))
    await assertSucceeds(getDocs(query(collection(as(MGR), 'hr_requests'), where('approverEmails', 'array-contains', MGR))))
  })

  it.each([...HR_STAFF, ...NON_HR])('client writes denied for %s', async (_label, email) => {
    await assertFails(setDoc(doc(as(email), 'hr_requests/R2'), { type: 'leave', employeeEmail: email, approverEmails: [] }))
    await assertFails(updateDoc(doc(as(email), 'hr_requests/R1'), { status: 'approved' }))
    await assertFails(deleteDoc(doc(as(email), 'hr_requests/R1')))
  })
})

describe('hr_candidates', () => {
  it.each(HR_STAFF)('%s reads and writes', async (_label, email) => {
    await assertSucceeds(getDoc(doc(as(email), 'hr_candidates/C1')))
    await assertSucceeds(setDoc(doc(as(email), 'hr_candidates/C2'), { name: 'New' }))
  })

  it.each(NON_HR)('%s denied', async (_label, email) => {
    await assertFails(getDoc(doc(as(email), 'hr_candidates/C1')))
    await assertFails(setDoc(doc(as(email), 'hr_candidates/C2'), { name: 'New' }))
  })
})

describe('hr_letters (server-only write)', () => {
  it('own letter readable; others\' not; HR reads all', async () => {
    await assertSucceeds(getDoc(doc(as(EMP), 'hr_letters/LT1')))
    await assertSucceeds(getDoc(doc(as(HR), 'hr_letters/LT1')))
    await assertFails(getDoc(doc(as(PEER), 'hr_letters/LT1')))
    await assertFails(getDoc(doc(as(CUSTOM), 'hr_letters/LT1')))
  })

  it.each(HR_STAFF)('%s cannot write letters from the client', async (_label, email) => {
    await assertFails(setDoc(doc(as(email), 'hr_letters/LT2'), { email: EMP }))
    await assertFails(deleteDoc(doc(as(email), 'hr_letters/LT1')))
  })
})

describe('hr_assets', () => {
  it('HR writes; the holder reads; others do not', async () => {
    await assertSucceeds(setDoc(doc(as(HR), 'hr_assets/A2'), { email: PEER, item: 'Phone' }))
    await assertSucceeds(getDoc(doc(as(EMP), 'hr_assets/A1')))
    await assertFails(getDoc(doc(as(PEER), 'hr_assets/A1')))
    await assertFails(setDoc(doc(as(EMP), 'hr_assets/A1'), { email: EMP, item: 'Returned' }))
  })
})

describe('payroll runs and payslips', () => {
  it('payroll runs: HR read only; accounts/custom denied; writes server-only', async () => {
    await assertSucceeds(getDoc(doc(as(HR), 'hr_payroll_runs/2026-11')))
    await assertFails(getDoc(doc(as(ACCOUNTS), 'hr_payroll_runs/2026-11')))
    await assertFails(getDoc(doc(as(CUSTOM), 'hr_payroll_runs/2026-11')))
    for (const [, email] of HR_STAFF) await assertFails(setDoc(doc(as(email), 'hr_payroll_runs/2026-12'), { status: 'approved' }))
  })

  it('employee reads own payslip only when released', async () => {
    await assertSucceeds(getDoc(doc(as(EMP), 'hr_payslips/P-released')))
    await assertFails(getDoc(doc(as(EMP), 'hr_payslips/P-draft')))
  })

  it('released-only own query is allowed; a query without released filter is not', async () => {
    await assertSucceeds(getDocs(query(collection(as(EMP), 'hr_payslips'), where('email', '==', EMP), where('released', '==', true))))
    await assertFails(getDocs(query(collection(as(EMP), 'hr_payslips'), where('email', '==', EMP))))
  })

  it.each([['peer', PEER], ['manager', MGR], ['accounts', ACCOUNTS], ['custom role with HR page', CUSTOM]])('%s cannot read another\'s payslip', async (_label, email) => {
    await assertFails(getDoc(doc(as(email), 'hr_payslips/P-released')))
  })

  it.each(HR_STAFF)('%s reads all payslips but cannot write them', async (_label, email) => {
    await assertSucceeds(getDoc(doc(as(email), 'hr_payslips/P-draft')))
    await assertFails(updateDoc(doc(as(email), 'hr_payslips/P-draft'), { released: true }))
    await assertFails(setDoc(doc(as(email), 'hr_payslips/P-new'), { email: EMP, released: true }))
  })

  it('employee cannot release their own payslip', async () => {
    await assertFails(updateDoc(doc(as(EMP), 'hr_payslips/P-draft'), { released: true }))
  })
})

describe('KPIs', () => {
  it('hr_kpis: listed read, HR write', async () => {
    await assertSucceeds(getDoc(doc(as(EMP), 'hr_kpis/K1')))
    await assertSucceeds(setDoc(doc(as(HR), 'hr_kpis/K2'), { name: 'Visits' }))
    await assertFails(setDoc(doc(as(MGR), 'hr_kpis/K2'), { name: 'Visits' }))
  })

  it('hr_kpi_actuals: manager writes rows for their own report only', async () => {
    await assertSucceeds(setDoc(doc(as(MGR), 'hr_kpi_actuals/KA1'), { empId: 'E1', value: 3 }))
    await assertFails(setDoc(doc(as(MGR), 'hr_kpi_actuals/KA3'), { empId: 'E2', value: 3 }))
    await assertFails(setDoc(doc(as(MGR), 'hr_kpi_actuals/KA4'), { value: 3 }))
  })

  it('hr_kpi_actuals: a manager cannot re-point another team\'s row to their report', async () => {
    await assertFails(setDoc(doc(as(MGR), 'hr_kpi_actuals/KA2'), { empId: 'E1', value: 9 }))
  })

  it('hr_kpi_actuals: employee cannot write own actuals; manager cannot delete; HR can', async () => {
    await assertFails(setDoc(doc(as(EMP), 'hr_kpi_actuals/KA5'), { empId: 'E1', value: 100 }))
    await seed('hr_kpi_actuals/KA6', { empId: 'E1', value: 1 })
    await assertFails(deleteDoc(doc(as(MGR), 'hr_kpi_actuals/KA6')))
    await assertSucceeds(deleteDoc(doc(as(HR), 'hr_kpi_actuals/KA6')))
  })
})

describe('hr_appraisals', () => {
  it('read: self, manager and HR only', async () => {
    await assertSucceeds(getDoc(doc(as(EMP), 'hr_appraisals/AP-self')))
    await assertSucceeds(getDoc(doc(as(MGR), 'hr_appraisals/AP-self')))
    await assertSucceeds(getDoc(doc(as(HR), 'hr_appraisals/AP-self')))
    for (const email of [PEER, ACCOUNTS, CUSTOM]) await assertFails(getDoc(doc(as(email), 'hr_appraisals/AP-self')))
  })

  it('employee fills self keys and submits to manager while status is self', async () => {
    await assertSucceeds(updateDoc(doc(as(EMP), 'hr_appraisals/AP-self'), { selfRatings: { a: 4 }, selfComment: 'ok', selfSubmittedAt: 1, status: 'manager' }))
  })

  it('employee may save a draft (status stays self)', async () => {
    await assertSucceeds(updateDoc(doc(as(EMP), 'hr_appraisals/AP-self'), { selfComment: 'draft' }))
  })

  it('employee cannot touch manager keys, jump to review, or edit once with the manager', async () => {
    await assertFails(updateDoc(doc(as(EMP), 'hr_appraisals/AP-self'), { managerRatings: { a: 5 } }))
    await assertFails(updateDoc(doc(as(EMP), 'hr_appraisals/AP-self'), { kpiScore: 100 }))
    await assertFails(updateDoc(doc(as(EMP), 'hr_appraisals/AP-self'), { status: 'review' }))
    await assertFails(updateDoc(doc(as(EMP), 'hr_appraisals/AP-mgr'), { selfComment: 'late change' }))
    await assertFails(updateDoc(doc(as(EMP), 'hr_appraisals/AP-self'), { managerEmail: EMP }))
  })

  it('manager fills manager keys and sends to review while status is manager', async () => {
    await assertSucceeds(updateDoc(doc(as(MGR), 'hr_appraisals/AP-mgr'), { managerRatings: { a: 4 }, managerComment: 'good', managerSubmittedAt: 2, kpiScore: 80, recommendation: 'hike', status: 'review' }))
  })

  it('manager cannot edit self keys, close, or edit while status is self', async () => {
    await assertFails(updateDoc(doc(as(MGR), 'hr_appraisals/AP-mgr'), { selfRatings: { a: 1 } }))
    await assertFails(updateDoc(doc(as(MGR), 'hr_appraisals/AP-mgr'), { status: 'closed' }))
    await assertFails(updateDoc(doc(as(MGR), 'hr_appraisals/AP-mgr'), { status: 'self' }))
    await assertFails(updateDoc(doc(as(MGR), 'hr_appraisals/AP-self'), { managerComment: 'early' }))
    await assertFails(updateDoc(doc(as(MGR), 'hr_appraisals/AP-mgr'), { finalRating: 5 }))
  })

  it('peers cannot update; HR can write anything; employee cannot create or delete', async () => {
    await assertFails(updateDoc(doc(as(PEER), 'hr_appraisals/AP-self'), { selfComment: 'x' }))
    await assertSucceeds(updateDoc(doc(as(HR), 'hr_appraisals/AP-mgr'), { status: 'closed', finalRating: 4 }))
    await assertFails(setDoc(doc(as(EMP), 'hr_appraisals/AP-new'), { email: EMP, managerEmail: MGR, status: 'self' }))
    await assertFails(deleteDoc(doc(as(EMP), 'hr_appraisals/AP-self')))
  })
})

describe('hr_exits', () => {
  it('read: self, manager and HR', async () => {
    await assertSucceeds(getDoc(doc(as(EMP), 'hr_exits/E1')))
    await assertSucceeds(getDoc(doc(as(MGR), 'hr_exits/E1')))
    await assertSucceeds(getDoc(doc(as(HR), 'hr_exits/E1')))
    for (const email of [PEER, CUSTOM]) await assertFails(getDoc(doc(as(email), 'hr_exits/E1')))
  })

  it('only HR writes; manager and employee cannot record clearances', async () => {
    await assertSucceeds(updateDoc(doc(as(HR), 'hr_exits/E1'), { 'clearances.hr': true }))
    await assertFails(updateDoc(doc(as(MGR), 'hr_exits/E1'), { 'clearances.manager': true }))
    await assertFails(updateDoc(doc(as(EMP), 'hr_exits/E1'), { status: 'closed' }))
    await assertFails(updateDoc(doc(as(ACCOUNTS), 'hr_exits/E1'), { 'clearances.accounts': true }))
  })
})

describe('shared_documents/hr_settings', () => {
  it('listed users read; only HR staff write', async () => {
    await assertSucceeds(getDoc(doc(as(EMP), 'shared_documents/hr_settings')))
    for (const [, email] of HR_STAFF) await assertSucceeds(setDoc(doc(as(email), 'shared_documents/hr_settings'), { version: 2 }))
    for (const [, email] of NON_HR) await assertFails(setDoc(doc(as(email), 'shared_documents/hr_settings'), { version: 3 }))
  })

  it('HR role does not gain admin-only shared docs', async () => {
    await assertFails(setDoc(doc(as(HR), 'shared_documents/access'), { version: 2 }))
  })
})

describe('server-only collections', () => {
  // Admin may read the WhatsApp integration doc (W0.1); nobody may write it.
  it('integrations/whatsapp: admin reads, everyone else denied, nobody writes', async () => {
    for (const db of [anonymous(), as(EMP), as(HR)]) await assertFails(getDoc(doc(db, 'integrations/whatsapp')))
    for (const db of [anonymous(), as(EMP), as(HR), as(ADMIN), as(OWNER)]) await assertFails(setDoc(doc(db, 'integrations/whatsapp'), { x: 1 }))
    for (const db of [as(ADMIN), as(OWNER)]) await assertSucceeds(getDoc(doc(db, 'integrations/whatsapp')))
  })
  it.each(['hr_daily/state', 'calendar_sync/state'])('%s denied to everyone', async path => {
    for (const db of [anonymous(), as(EMP), as(HR), as(ADMIN), as(OWNER)]) {
      await assertFails(getDoc(doc(db, path)))
      await assertFails(setDoc(doc(db, path), { x: 1 }))
    }
  })
})

describe('custom non-HR role with an HR page', () => {
  it('sees no hr_private, payslips, candidates, payroll or audit', async () => {
    const db = as(CUSTOM)
    await assertFails(getDoc(doc(db, 'hr_private/E1')))
    await assertFails(getDoc(doc(db, 'hr_payslips/P-released')))
    await assertFails(getDoc(doc(db, 'hr_candidates/C1')))
    await assertFails(getDocs(collection(db, 'hr_candidates')))
    await assertFails(getDoc(doc(db, 'hr_payroll_runs/2026-11')))
    await assertFails(getDoc(doc(db, 'hr_audit/AU1')))
  })
})

describe('Accounts role', () => {
  it('cannot read salaries or payslips', async () => {
    const db = as(ACCOUNTS)
    await assertFails(getDoc(doc(db, 'hr_private/E1')))
    await assertFails(getDocs(collection(db, 'hr_payslips')))
    await assertFails(getDoc(doc(db, 'hr_payslips/P-released')))
    await assertFails(getDoc(doc(db, 'hr_payroll_runs/2026-11')))
  })
})
