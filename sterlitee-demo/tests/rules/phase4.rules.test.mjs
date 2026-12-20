import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { collection, deleteDoc, doc, getDoc, getDocs, setDoc, updateDoc } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

// Phase 4 rules: customers, bookings and collections are server-written; staff and portal buyers read by scope.
const RULES = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8')
const ADMIN = 'boss@example.com'
const ACC = 'accounts@example.com'
const EXEC = 'exec@example.com'
const EXEC2 = 'exec2@example.com'
const SERVER_ONLY = ['crm_customers/C1', 'crm_bookings/B1', 'crm_bookings/B1/log/l1', 'crm_receipts/R1', 'crm_demands/D1', 'crm_documents/DOC1', 'milestone_certs/p_k', 'number_counters/e_s_26', 'crm_service_requests/S1', 'crm_design_changes/X1', 'mail_outbox/m1']

let env
const as = email => env.authenticatedContext(email, { email, email_verified: true }).firestore()
const portal = (customerId, extra = {}) => env.authenticatedContext(`buyer-${customerId}`, { email: `${customerId}@buyer.com`, email_verified: true, portalCustomerId: customerId, ...extra }).firestore()

beforeAll(async () => { env = await initializeTestEnvironment({ projectId: 'demo-regal-park-p4', firestore: { rules: RULES } }) })
afterAll(async () => { await env?.cleanup() })
beforeEach(async () => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore()
    await setDoc(doc(db, `allowlist/${ADMIN}`), { role: 'admin' })
    await setDoc(doc(db, `allowlist/${ACC}`), { role: 'accounts' })
    await setDoc(doc(db, `allowlist/${EXEC}`), { role: 'executive' })
    await setDoc(doc(db, `allowlist/${EXEC2}`), { role: 'executive' })
    // a buyer whose email is also on the allowlist must still get no staff access
    await setDoc(doc(db, 'allowlist/C1@buyer.com'), { role: 'admin' })
    await setDoc(doc(db, 'crm_customers/C1'), { execEmail: EXEC, applicants: [] })
    await setDoc(doc(db, 'crm_customers/C2'), { execEmail: EXEC2, applicants: [] })
    await setDoc(doc(db, 'crm_bookings/B1'), { customerId: 'C1', execEmail: EXEC })
    await setDoc(doc(db, 'crm_bookings/B2'), { customerId: 'C2', execEmail: EXEC2 })
    await setDoc(doc(db, 'crm_bookings/B1/log/l1'), { at: 1 })
    await setDoc(doc(db, 'crm_receipts/R1'), { bookingId: 'B1', customerId: 'C1' })
    await setDoc(doc(db, 'crm_receipts/R2'), { bookingId: 'B2', customerId: 'C2' })
    await setDoc(doc(db, 'crm_demands/D1'), { bookingId: 'B1', customerId: 'C1' })
    await setDoc(doc(db, 'crm_documents/DOC1'), { bookingId: 'B1', customerId: 'C1', portalVisible: true, pdfToken: 't1' })
    await setDoc(doc(db, 'crm_documents/DOC2'), { bookingId: 'B1', customerId: 'C1', portalVisible: false, pdfToken: 't2' })
    await setDoc(doc(db, 'crm_documents/DOC3'), { bookingId: 'B2', customerId: 'C2', portalVisible: true, pdfToken: 't3' })
    await setDoc(doc(db, 'crm_documents/DOC4'), { bookingId: 'B1', customerId: 'C1', portalVisible: true, archived: true, pdfToken: 't4' })
    await setDoc(doc(db, 'crm_service_requests/S1'), { bookingId: 'B1', customerId: 'C1', ownerEmail: EXEC })
    await setDoc(doc(db, 'crm_service_requests/S2'), { bookingId: 'B2', customerId: 'C2', ownerEmail: EXEC2 })
    await setDoc(doc(db, 'crm_design_changes/X1'), { bookingId: 'B1', customerId: 'C1' })
    await setDoc(doc(db, 'milestone_certs/p_k'), { by: ADMIN })
    await setDoc(doc(db, 'number_counters/e_s_26'), { n: 1 })
    await setDoc(doc(db, 'mail_outbox/m1'), { status: 'queued' })
    await setDoc(doc(db, 'crm_payments/P1'), { execEmail: EXEC, created: new Date('2026-01-01') })
  })
})

describe('server-only writes', () => {
  for (const path of SERVER_ONLY) {
    it(`${path}: nobody writes, not even admin`, async () => {
      for (const db of [as(ADMIN), as(ACC), as(EXEC), portal('C1')]) {
        await assertFails(setDoc(doc(db, path), { x: 1 }))
        await assertFails(updateDoc(doc(db, path), { x: 1 }))
        await assertFails(deleteDoc(doc(db, path)))
      }
    })
  }
  it('crm_payments can no longer be deleted by staff', async () => {
    await assertFails(deleteDoc(doc(as(ADMIN), 'crm_payments/P1')))
    await assertFails(deleteDoc(doc(as(ACC), 'crm_payments/P1')))
  })
})

describe('staff reads', () => {
  it('admin and accounts read every new collection', async () => {
    for (const email of [ADMIN, ACC]) {
      for (const path of ['crm_customers/C1', 'crm_bookings/B2', 'crm_bookings/B1/log/l1', 'crm_receipts/R2', 'crm_demands/D1', 'crm_documents/DOC3', 'crm_service_requests/S2', 'crm_design_changes/X1', 'milestone_certs/p_k']) {
        await assertSucceeds(getDoc(doc(as(email), path)))
      }
    }
  })
  it('executives read only their own customers, bookings and linked rows', async () => {
    const db = as(EXEC)
    for (const path of ['crm_customers/C1', 'crm_bookings/B1', 'crm_bookings/B1/log/l1', 'crm_receipts/R1', 'crm_demands/D1', 'crm_documents/DOC1', 'crm_service_requests/S1', 'crm_design_changes/X1']) await assertSucceeds(getDoc(doc(db, path)))
    for (const path of ['crm_customers/C2', 'crm_bookings/B2', 'crm_receipts/R2', 'crm_documents/DOC3', 'crm_service_requests/S2']) await assertFails(getDoc(doc(db, path)))
  })
  it('number_counters and mail_outbox are closed or marketing-only', async () => {
    await assertFails(getDoc(doc(as(ADMIN), 'number_counters/e_s_26')))
    await assertFails(getDoc(doc(as(EXEC), 'mail_outbox/m1')))
  })
  it('anonymous and unlisted users read nothing', async () => {
    const anon = env.unauthenticatedContext().firestore()
    await assertFails(getDoc(doc(anon, 'crm_bookings/B1')))
    await assertFails(getDoc(doc(as('stranger@example.com'), 'crm_bookings/B1')))
  })
})

describe('portal reads', () => {
  it('a buyer reads only records with their own customerId', async () => {
    const db = portal('C1')
    for (const path of ['crm_customers/C1', 'crm_bookings/B1', 'crm_receipts/R1', 'crm_demands/D1', 'crm_service_requests/S1', 'crm_design_changes/X1', 'crm_documents/DOC1']) await assertSucceeds(getDoc(doc(db, path)))
    for (const path of ['crm_customers/C2', 'crm_bookings/B2', 'crm_receipts/R2', 'crm_service_requests/S2', 'crm_documents/DOC3']) await assertFails(getDoc(doc(db, path)))
  })
  it('documents need portalVisible, and the pdfToken rows stay hidden', async () => {
    await assertFails(getDoc(doc(portal('C1'), 'crm_documents/DOC2')))
    await assertFails(getDocs(collection(portal('C1'), 'crm_documents')))
  })
  it('archived documents are hidden from the buyer but staff still read them', async () => {
    await assertFails(getDoc(doc(portal('C1'), 'crm_documents/DOC4')))
    await assertSucceeds(getDoc(doc(as(ADMIN), 'crm_documents/DOC4')))
    await assertSucceeds(getDoc(doc(as(EXEC), 'crm_documents/DOC4')))
  })
  it('a buyer cannot read staff-only data, the booking log or other collections', async () => {
    const db = portal('C1')
    for (const path of ['crm_bookings/B1/log/l1', 'milestone_certs/p_k', 'number_counters/e_s_26', 'mail_outbox/m1', 'crm_payments/P1', 'allowlist/C1@buyer.com']) await assertFails(getDoc(doc(db, path)))
  })
  it('a token without the claim, or with an empty claim, reads no customer record', async () => {
    await assertFails(getDoc(doc(env.authenticatedContext('x', { email: 'x@buyer.com', email_verified: true }).firestore(), 'crm_bookings/B1')))
    await assertFails(getDoc(doc(portal(''), 'crm_bookings/B1')))
  })
  it('the claim never grants staff rights, even when the email is on the allowlist', async () => {
    const db = portal('C1')
    await assertFails(getDoc(doc(db, 'crm_bookings/B2')))
    await assertFails(getDoc(doc(db, 'crm_payments/P1')))
    await assertFails(setDoc(doc(db, 'crm_units/v-1'), { unitNo: 'V-1', status: 'Available', created: new Date() }))
  })
})
