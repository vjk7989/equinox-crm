import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { collection, deleteDoc, doc, getDoc, getDocs, query, serverTimestamp, setDoc, updateDoc, where } from 'firebase/firestore'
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
    await setDoc(doc(db, 'crm_documents/DOC1'), { bookingId: 'B1', customerId: 'C1', portalVisible: true, archived: false, pdfToken: 't1' })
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

describe('crm_payments: what was received is server-only (P4-13c)', () => {
  const LOCKED = { paid: 500, status: 'Paid', paidOn: '2026-12-01T06:30:00.000Z', mode: 'UPI', reference: 'UTR1' }
  const fresh = extra => ({ execEmail: EXEC, created: serverTimestamp(), ...extra })
  for (const [field, value] of Object.entries(LOCKED)) {
    it(`staff cannot update ${field}`, async () => {
      for (const who of [ADMIN, ACC]) await assertFails(updateDoc(doc(as(who), 'crm_payments/P1'), { [field]: value }))
    })
  }
  it('staff still edit the schedule fields', async () => {
    await assertSucceeds(updateDoc(doc(as(ACC), 'crm_payments/P1'), { due: '2027-01-10T00:00:00.000Z', amount: 1200 }))
  })
  it('a new milestone starts unpaid; paid, Paid, paidOn and reference cannot be set on create', async () => {
    await assertSucceeds(setDoc(doc(as(ACC), 'crm_payments/N1'), fresh({ paid: 0, status: 'Due', mode: 'UPI' })))
    await assertSucceeds(setDoc(doc(as(ACC), 'crm_payments/N2'), fresh({ paid: 0, status: 'Overdue' })))
    for (const [index, extra] of [{ paid: 500 }, { status: 'Paid' }, { paidOn: '2026-12-01T06:30:00.000Z' }, { reference: 'UTR1' }].entries()) {
      await assertFails(setDoc(doc(as(ACC), `crm_payments/Z${index}`), fresh(extra)))
    }
  })
})

describe('executive list queries on server-stamped execEmail', () => {
  const COLLECTIONS = ['crm_receipts', 'crm_demands', 'crm_documents', 'crm_design_changes']
  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async ctx => {
      for (const name of COLLECTIONS) {
        await setDoc(doc(ctx.firestore(), `${name}/E1`), { bookingId: 'B1', customerId: 'C1', execEmail: EXEC, portalVisible: true })
        await setDoc(doc(ctx.firestore(), `${name}/E2`), { bookingId: 'B2', customerId: 'C2', execEmail: EXEC2, portalVisible: true })
      }
    })
  })
  const list = (db, name, who) => getDocs(query(collection(db, name), where('execEmail', '==', who)))
  for (const name of COLLECTIONS) {
    it(`${name}: an executive lists their own rows by execEmail and not another executive's`, async () => {
      await assertSucceeds(list(as(EXEC), name, EXEC))
      await assertFails(list(as(EXEC), name, EXEC2))
      await assertFails(getDocs(collection(as(EXEC), name)))
      await assertSucceeds(list(as(ACC), name, EXEC2))
    })
  }
  it('older rows without execEmail are still read singly through the booking', async () => {
    await assertSucceeds(getDoc(doc(as(EXEC), 'crm_receipts/R1')))
    await assertFails(getDoc(doc(as(EXEC2), 'crm_receipts/R1')))
  })
})

describe('crm_payments: an executive reads the schedule of their own bookings', () => {
  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async ctx => {
      await setDoc(doc(ctx.firestore(), 'crm_payments/P2'), { execEmail: EXEC2, created: new Date('2026-01-01') })
    })
  })
  it('lists and reads own rows by execEmail; other executives rows and unfiltered lists are denied; still no writes', async () => {
    await assertSucceeds(getDocs(query(collection(as(EXEC), 'crm_payments'), where('execEmail', '==', EXEC))))
    await assertSucceeds(getDoc(doc(as(EXEC), 'crm_payments/P1')))
    await assertFails(getDoc(doc(as(EXEC), 'crm_payments/P2')))
    await assertFails(getDocs(query(collection(as(EXEC), 'crm_payments'), where('execEmail', '==', EXEC2))))
    await assertFails(getDocs(collection(as(EXEC), 'crm_payments')))
    await assertFails(updateDoc(doc(as(EXEC), 'crm_payments/P1'), { amount: 1 }))
  })
})

describe('portal_config/public', () => {
  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async ctx => { await setDoc(doc(ctx.firestore(), 'portal_config/public'), { serviceCategories: [{ id: 'Plumbing', label: 'Plumbing' }] }) })
  })
  it('portal buyers and staff read it; signed-out users do not; nobody writes it', async () => {
    await assertSucceeds(getDoc(doc(portal('C1'), 'portal_config/public')))
    await assertSucceeds(getDoc(doc(as(EXEC), 'portal_config/public')))
    await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'portal_config/public')))
    for (const db of [as(ADMIN), portal('C1')]) {
      await assertFails(setDoc(doc(db, 'portal_config/public'), { serviceCategories: [] }))
      await assertFails(updateDoc(doc(db, 'portal_config/public'), { updatedAt: 1 }))
      await assertFails(deleteDoc(doc(db, 'portal_config/public')))
    }
  })
})
