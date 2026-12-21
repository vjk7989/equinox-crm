import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { collection, deleteDoc, doc, getDoc, getDocs, setDoc, updateDoc } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const PROJECT_ID = 'demo-regal-park'
const OWNER = 'info@sterlitee.com'
const ADMIN = 'boss@example.com'
const ACCOUNTS = 'acc@example.com'
const EXEC = 'exec@example.com'
const MANAGER = 'manager@example.com'
const AUDITOR = 'auditor@example.com'

const FINANCE = ['crm_vendors', 'crm_bills', 'crm_budgets', 'crm_vendor_payments', 'crm_refunds', 'crm_loans', 'crm_cash_items',
  'crm_bank_statements', 'crm_bank_lines', 'crm_commissions', 'crm_commission_payouts', 'finance_exports']
const LOCKS = ['crm_bill_keys', 'crm_bill_slots', 'crm_vendor_payment_locks', 'crm_commission_partners', 'crm_call_locks', 'meta_locks']

let env
const as = (email) => env.authenticatedContext(email, { email, email_verified: true }).firestore()
const settings = (permissions) => env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), 'shared_documents/crm_settings'), { doc: { permissions } }))

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: PROJECT_ID, firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') } })
})
afterAll(async () => { await env?.cleanup() })
beforeEach(async () => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore()
    for (const [email, role] of [[ADMIN, 'admin'], [ACCOUNTS, 'accounts'], [EXEC, 'executive'], [MANAGER, 'manager'], [AUDITOR, 'auditor']]) await setDoc(doc(db, `allowlist/${email}`), { role })
    // Rows carry no tags at all (vendors included): finance must still read them.
    for (const c of [...FINANCE, ...LOCKS]) await setDoc(doc(db, `${c}/x1`), { name: 'row' })
    await setDoc(doc(db, 'crm_receipts/r1'), { bookingId: 'b1', execEmail: 'someone@example.com' })
    await setDoc(doc(db, 'crm_receipts/r1/applications/a1'), { rowKey: 'k' })
  })
})

describe('finance collections: default roles (no settings doc)', () => {
  for (const c of FINANCE) {
    it(`${c}: accounts, admin and owner read; executive and manager cannot`, async () => {
      for (const email of [ACCOUNTS, ADMIN, OWNER]) await assertSucceeds(getDoc(doc(as(email), `${c}/x1`)))
      for (const email of [ACCOUNTS, ADMIN, OWNER]) await assertSucceeds(getDocs(collection(as(email), c)))
      for (const email of [EXEC, MANAGER]) await assertFails(getDoc(doc(as(email), `${c}/x1`)))
    })
    it(`${c}: nobody writes from the client`, async () => {
      for (const email of [ACCOUNTS, ADMIN, OWNER]) {
        await assertFails(setDoc(doc(as(email), `${c}/new`), { a: 1 }))
        await assertFails(updateDoc(doc(as(email), `${c}/x1`), { a: 1 }))
        await assertFails(deleteDoc(doc(as(email), `${c}/x1`)))
      }
    })
  }
  it('a signed-out user and an unverified user read nothing', async () => {
    await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'crm_bills/x1')))
    await assertFails(getDoc(doc(env.authenticatedContext(ACCOUNTS, { email: ACCOUNTS, email_verified: false }).firestore(), 'crm_bills/x1')))
  })
  it('a portal buyer reads nothing', async () => {
    const db = env.authenticatedContext('buyer@example.com', { email: 'buyer@example.com', email_verified: true, portalCustomerId: 'c1' }).firestore()
    await assertFails(getDoc(doc(db, 'crm_bills/x1')))
  })
})

describe('server-only lock and helper collections', () => {
  for (const c of LOCKS) {
    it(`${c} denies read and write to everyone`, async () => {
      for (const email of [ACCOUNTS, ADMIN, OWNER, EXEC]) {
        await assertFails(getDoc(doc(as(email), `${c}/x1`)))
        await assertFails(setDoc(doc(as(email), `${c}/new`), { a: 1 }))
        await assertFails(deleteDoc(doc(as(email), `${c}/x1`)))
      }
    })
  }
})

describe('vendors without tags', () => {
  it('finance reads a vendor row that has no tags', async () => {
    await assertSucceeds(getDoc(doc(as(ACCOUNTS), 'crm_vendors/x1')))
  })
})

describe('permissions.financeRoles variants', () => {
  it('admin reads even when financeRoles leaves admin out; accounts then cannot', async () => {
    await settings({ financeRoles: ['auditor'] })
    await assertSucceeds(getDoc(doc(as(ADMIN), 'crm_bills/x1')))
    await assertSucceeds(getDoc(doc(as(OWNER), 'crm_bills/x1')))
    await assertFails(getDoc(doc(as(ACCOUNTS), 'crm_bills/x1')))
  })
  it('a custom role added to financeRoles reads; others still cannot', async () => {
    await settings({ financeRoles: ['accounts', 'auditor'] })
    await assertSucceeds(getDoc(doc(as(AUDITOR), 'crm_bills/x1')))
    await assertSucceeds(getDoc(doc(as(ACCOUNTS), 'crm_bills/x1')))
    await assertFails(getDoc(doc(as(EXEC), 'crm_bills/x1')))
    await assertFails(setDoc(doc(as(AUDITOR), 'crm_bills/new'), { a: 1 }))
  })
  it('a custom role is denied when it is not listed', async () => {
    await assertFails(getDoc(doc(as(AUDITOR), 'crm_bills/x1')))
  })
  it('financeRoles missing from settings falls back to accounts plus admin', async () => {
    await settings({ crmReadRoles: ['admin'] })
    await assertSucceeds(getDoc(doc(as(ACCOUNTS), 'crm_bills/x1')))
    await assertSucceeds(getDoc(doc(as(ADMIN), 'crm_bills/x1')))
    await assertFails(getDoc(doc(as(EXEC), 'crm_bills/x1')))
  })
  it('financeRoles an empty list leaves admin only', async () => {
    await settings({ financeRoles: [] })
    await assertSucceeds(getDoc(doc(as(ADMIN), 'crm_bills/x1')))
    await assertFails(getDoc(doc(as(ACCOUNTS), 'crm_bills/x1')))
  })
  it('financeRoles not a list falls back to the default, as the server does', async () => {
    for (const bad of ['accounts', 7, { accounts: true }, null]) {
      await settings({ financeRoles: bad })
      await assertSucceeds(getDoc(doc(as(ACCOUNTS), 'crm_bills/x1')))
      await assertSucceeds(getDoc(doc(as(ADMIN), 'crm_bills/x1')))
      await assertFails(getDoc(doc(as(EXEC), 'crm_bills/x1')))
    }
  })
})

describe('receipt applications', () => {
  it('finance reads allocation lines; an executive who does not own the booking cannot; nobody writes', async () => {
    await assertSucceeds(getDoc(doc(as(ACCOUNTS), 'crm_receipts/r1/applications/a1')))
    await assertSucceeds(getDoc(doc(as(ADMIN), 'crm_receipts/r1/applications/a1')))
    await assertFails(getDoc(doc(as(EXEC), 'crm_receipts/r1/applications/a1')))
    await assertFails(setDoc(doc(as(ADMIN), 'crm_receipts/r1/applications/a2'), { a: 1 }))
  })
})

describe('finance roles read the records the finance pages build on', () => {
  const READ = ['crm_receipts/r1', 'crm_payments/p1', 'milestone_certs/m1', 'crm_bookings/b1', 'crm_units/u1']
  beforeEach(async () => {
    await env.withSecurityRulesDisabled(async context => {
      const db = context.firestore()
      await setDoc(doc(db, 'crm_payments/p1'), { bookingId: 'b1', execEmail: 'someone@example.com' })
      await setDoc(doc(db, 'milestone_certs/m1'), { rowKey: 'k' })
      await setDoc(doc(db, 'crm_bookings/b1'), { execEmail: 'someone@example.com', status: 'confirmed' })
      await setDoc(doc(db, 'crm_units/u1'), { name: 'Villa 1' })
    })
  })
  it('a custom role in financeRoles reads receipts, payments, certifications, bookings and units, and writes none', async () => {
    await settings({ financeRoles: ['accounts', 'auditor'] })
    for (const path of READ) {
      await assertSucceeds(getDoc(doc(as(AUDITOR), path)))
      await assertFails(updateDoc(doc(as(AUDITOR), path), { a: 1 }))
      await assertFails(deleteDoc(doc(as(AUDITOR), path)))
    }
    for (const c of ['crm_receipts', 'crm_payments', 'crm_bookings']) await assertSucceeds(getDocs(collection(as(AUDITOR), c)))
  })
  it('the same role outside financeRoles still cannot read the booking records', async () => {
    await settings({ financeRoles: ['accounts'] })
    for (const path of ['crm_receipts/r1', 'crm_payments/p1', 'milestone_certs/m1', 'crm_bookings/b1']) await assertFails(getDoc(doc(as(AUDITOR), path)))
  })
  it('an executive reads what it could before and nothing more', async () => {
    await settings({ financeRoles: ['accounts', 'auditor'] })
    for (const path of ['crm_receipts/r1', 'crm_payments/p1', 'crm_bookings/b1']) await assertFails(getDoc(doc(as(EXEC), path)))
    for (const path of ['milestone_certs/m1', 'crm_units/u1']) await assertSucceeds(getDoc(doc(as(EXEC), path)))
  })
})
