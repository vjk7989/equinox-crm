import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { collection, deleteDoc, doc, getDoc, getDocs, query, setDoc, updateDoc, where } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const PROJECT_ID = 'demo-regal-park'
const OWNER = 'info@sterlitee.com'
const HR = 'hr@example.com'
const ADMIN = 'boss@example.com'
const EMP = 'emp@example.com'
const PEER = 'peer@example.com'
const ACCOUNTS = 'accounts@example.com'
const VIEWER = 'viewer@example.com'
const LEAD = 'lead@example.com'
const STRANGER = 'stranger@example.com'

let env

const as = email => env.authenticatedContext(email, { email, email_verified: true }).firestore()
const anonymous = () => env.unauthenticatedContext().firestore()
const seed = (path, data) => env.withSecurityRulesDisabled(context => setDoc(doc(context.firestore(), path), data))
const settings = data => seed('shared_documents/hr_settings', data)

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
    for (const [email, role] of [[HR, 'hr'], [ADMIN, 'admin'], [EMP, 'sales'], [PEER, 'sales'], [ACCOUNTS, 'accounts'], [VIEWER, 'payroll_viewer'], [LEAD, 'teamlead']]) await put(`allowlist/${email}`, { role })
    await put('shared_documents/hr_settings', { doc: { visibility: { payrollViewerRoles: ['payroll_viewer'], celebrationsRoles: ['teamlead'] } } })
    await put('hr_employees/E1', { email: EMP, managerEmail: 'mgr@example.com' })
    await put('hr_private/E1', { salary: { basic: 1 } })
    await put('hr_payroll_runs/2026-11', { month: '2026-11', status: 'approved' })
    await put('hr_payslips/2026-11_E1', { email: EMP, empId: 'E1', month: '2026-11', released: false })
    await put('hr_celebrations/upcoming', { items: [{ name: 'Emp', kind: 'birthday', mmdd: '12-17' }] })
    await put('hr_notices/N1', { title: 'Leave policy', body: 'x' })
    await put(`hr_notices/N1/acks/${PEER}`, { at: 1, name: 'Peer' })
    await put('hr_requests/R1', { type: 'leave', employeeEmail: PEER, status: 'pending', approverEmails: [], approverRoles: ['accounts'] })
    await put('hr_requests/R2', { type: 'leave', employeeEmail: PEER, status: 'pending', approverEmails: [] })
  })
})

describe('hr_notices', () => {
  it('listed users read; unlisted and signed-out do not', async () => {
    await assertSucceeds(getDoc(doc(as(EMP), 'hr_notices/N1')))
    await assertSucceeds(getDocs(collection(as(EMP), 'hr_notices')))
    await assertFails(getDoc(doc(as(STRANGER), 'hr_notices/N1')))
    await assertFails(getDoc(doc(anonymous(), 'hr_notices/N1')))
  })

  it('HR, admin and owner write; others do not', async () => {
    for (const email of [HR, ADMIN, OWNER]) await assertSucceeds(setDoc(doc(as(email), 'hr_notices/N2'), { title: email }))
    for (const email of [EMP, ACCOUNTS, VIEWER, LEAD]) await assertFails(setDoc(doc(as(email), 'hr_notices/N3'), { title: 'x' }))
    await assertFails(updateDoc(doc(as(EMP), 'hr_notices/N1'), { title: 'edited' }))
  })
})

describe('hr_notices/{id}/acks/{ackEmail}', () => {
  const ack = (email, ackEmail, data) => setDoc(doc(as(email), `hr_notices/N1/acks/${ackEmail}`), data)

  it('a person acknowledges for themselves with exactly {at, name}', async () => {
    await assertSucceeds(ack(EMP, EMP, { at: 5, name: 'Emp' }))
  })

  it('mixed-case token email acknowledges under the lower-case id', async () => {
    await assertSucceeds(ack('Emp@Example.com', EMP, { at: 5, name: 'Emp' }))
  })

  it('extra keys are denied', async () => {
    await assertFails(ack(EMP, EMP, { at: 5, name: 'Emp', role: 'admin' }))
  })

  it('missing keys are denied (keys must be exactly at and name)', async () => {
    await assertFails(ack(EMP, EMP, { at: 5 }))
    await assertFails(ack(EMP, EMP, {}))
  })

  it('cannot acknowledge for someone else, not even HR', async () => {
    await assertFails(ack(EMP, ACCOUNTS, { at: 5, name: 'Accounts' }))
    await assertFails(ack(HR, EMP, { at: 5, name: 'Emp' }))
  })

  it('a verified but uninvited user cannot acknowledge', async () => {
    await assertFails(ack(STRANGER, STRANGER, { at: 5, name: 'Stranger' }))
  })

  it('no update or delete, for the owner of the ack or HR', async () => {
    const path = `hr_notices/N1/acks/${PEER}`
    await assertFails(updateDoc(doc(as(PEER), path), { at: 9 }))
    await assertFails(setDoc(doc(as(PEER), path), { at: 9, name: 'Peer' }))
    await assertFails(deleteDoc(doc(as(PEER), path)))
    await assertFails(deleteDoc(doc(as(HR), path)))
  })

  it('read: HR or the person; not other staff', async () => {
    const path = `hr_notices/N1/acks/${PEER}`
    await assertSucceeds(getDoc(doc(as(PEER), path)))
    await assertSucceeds(getDoc(doc(as(HR), path)))
    await assertSucceeds(getDocs(collection(as(HR), 'hr_notices/N1/acks')))
    await assertFails(getDoc(doc(as(EMP), path)))
    await assertFails(getDocs(collection(as(EMP), 'hr_notices/N1/acks')))
  })
})

describe('roleListed: payroll viewers', () => {
  it('a role in payrollViewerRoles reads payroll runs and payslips but not hr_private', async () => {
    const db = as(VIEWER)
    await assertSucceeds(getDoc(doc(db, 'hr_payroll_runs/2026-11')))
    await assertSucceeds(getDoc(doc(db, 'hr_payslips/2026-11_E1')))
    await assertSucceeds(getDocs(collection(db, 'hr_payslips')))
    await assertFails(getDoc(doc(db, 'hr_private/E1')))
  })

  it('payroll viewers cannot write payroll', async () => {
    await assertFails(setDoc(doc(as(VIEWER), 'hr_payroll_runs/2026-12'), { status: 'approved' }))
    await assertFails(updateDoc(doc(as(VIEWER), 'hr_payslips/2026-11_E1'), { released: true }))
  })

  it('roles not listed (accounts, celebrations role) are denied', async () => {
    for (const email of [ACCOUNTS, LEAD, EMP]) {
      await assertFails(getDoc(doc(as(email), 'hr_payroll_runs/2026-11')))
      await assertFails(getDoc(doc(as(email), 'hr_payslips/2026-11_E1')))
    }
  })

  it.each([
    ['no hr_settings document', null],
    ['no doc field', { version: 1 }],
    ['no visibility', { doc: {} }],
    ['no payrollViewerRoles', { doc: { visibility: { celebrationsRoles: ['payroll_viewer'] } } }],
    ['empty list', { doc: { visibility: { payrollViewerRoles: [] } } }],
  ])('%s grants nothing', async (_label, data) => {
    if (data) await settings(data)
    else await env.withSecurityRulesDisabled(context => deleteDoc(doc(context.firestore(), 'shared_documents/hr_settings')))
    await assertFails(getDoc(doc(as(VIEWER), 'hr_payroll_runs/2026-11')))
    await assertFails(getDoc(doc(as(VIEWER), 'hr_payslips/2026-11_E1')))
  })

  it('a malformed list (string instead of array) grants nothing', async () => {
    await settings({ doc: { visibility: { payrollViewerRoles: 'payroll_viewer' } } })
    await assertFails(getDoc(doc(as(VIEWER), 'hr_payroll_runs/2026-11')))
  })

  it('an uninvited user whose email matches nothing is denied even if the list has an empty-string role', async () => {
    await settings({ doc: { visibility: { payrollViewerRoles: [''] } } })
    await assertFails(getDoc(doc(as(STRANGER), 'hr_payroll_runs/2026-11')))
  })

  it('HR keeps payroll access without being listed', async () => {
    await settings({ doc: {} })
    await assertSucceeds(getDoc(doc(as(HR), 'hr_payslips/2026-11_E1')))
  })
})

describe('hr_celebrations', () => {
  it('read by HR, admin, owner and celebrationsRoles; not by others', async () => {
    for (const email of [HR, ADMIN, OWNER, LEAD]) await assertSucceeds(getDoc(doc(as(email), 'hr_celebrations/upcoming')))
    for (const email of [EMP, ACCOUNTS, VIEWER, STRANGER]) await assertFails(getDoc(doc(as(email), 'hr_celebrations/upcoming')))
  })

  it('empty celebrationsRoles grants nothing extra', async () => {
    await settings({ doc: { visibility: { celebrationsRoles: [] } } })
    await assertFails(getDoc(doc(as(LEAD), 'hr_celebrations/upcoming')))
  })

  it('client writes are denied for everyone', async () => {
    for (const email of [HR, ADMIN, OWNER, LEAD]) {
      await assertFails(setDoc(doc(as(email), 'hr_celebrations/upcoming'), { items: [] }))
      await assertFails(deleteDoc(doc(as(email), 'hr_celebrations/upcoming')))
    }
  })
})

describe('hr_requests readable by approverRoles', () => {
  it('a holder of the pending role reads the request; others do not', async () => {
    await assertSucceeds(getDoc(doc(as(ACCOUNTS), 'hr_requests/R1')))
    for (const email of [EMP, VIEWER, LEAD]) await assertFails(getDoc(doc(as(email), 'hr_requests/R1')))
  })

  it('the approver queue query (array-contains role + status) is allowed', async () => {
    await assertSucceeds(getDocs(query(collection(as(ACCOUNTS), 'hr_requests'), where('approverRoles', 'array-contains', 'accounts'), where('status', '==', 'pending'))))
  })

  it('querying for a role you do not hold is denied', async () => {
    await assertFails(getDocs(query(collection(as(EMP), 'hr_requests'), where('approverRoles', 'array-contains', 'accounts'))))
  })

  it('a request without approverRoles is not readable through a role', async () => {
    await assertFails(getDoc(doc(as(ACCOUNTS), 'hr_requests/R2')))
  })

  it('client writes stay denied, including for the approver role', async () => {
    await assertFails(updateDoc(doc(as(ACCOUNTS), 'hr_requests/R1'), { status: 'approved' }))
  })
})
