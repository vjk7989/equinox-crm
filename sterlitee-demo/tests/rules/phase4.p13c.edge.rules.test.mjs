import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { collection, deleteField, doc, getDoc, getDocs, query, serverTimestamp, setDoc, updateDoc, where } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

// P4-13c edges: crm_payments received fields are server-only, readsBooked's execEmail branch, and portal isolation.
const FIRESTORE_RULES = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8')
const OWNER = 'info@sterlitee.com'
const ADMIN = 'boss@example.com'
const ACC = 'accounts@example.com'
const MGR = 'mgr@example.com'
const EXEC = 'exec@example.com'
const EXEC2 = 'exec2@example.com'
const BOOKED = ['crm_receipts', 'crm_demands', 'crm_documents', 'crm_design_changes']

describe('firestore.rules P4-13c edges', () => {
  let env
  const ctx = (uid, claims) => env.authenticatedContext(uid, claims).firestore()
  const as = (email, extra = {}) => ctx(email, { email, email_verified: true, ...extra })
  const portal = (customerId, extra = {}) => ctx(`buyer-${String(customerId)}`, { email: `${String(customerId)}@buyer.com`, email_verified: true, portalCustomerId: customerId, ...extra })
  const read = (db, path) => getDoc(doc(db, path))
  const list = (db, name, ...filters) => getDocs(query(collection(db, name), ...filters.map(([field, op, value]) => where(field, op, value))))
  const created = new Date('2026-01-01T00:00:00Z')

  beforeAll(async () => { env = await initializeTestEnvironment({ projectId: 'demo-regal-park-p13c-edge', firestore: { rules: FIRESTORE_RULES } }) })
  afterAll(async () => { await env?.cleanup() })
  beforeEach(async () => {
    await env.clearFirestore()
    await env.withSecurityRulesDisabled(async context => {
      const db = context.firestore()
      const seed = (path, data) => setDoc(doc(db, path), data)
      await seed(`allowlist/${ADMIN}`, { role: 'admin' })
      await seed(`allowlist/${ACC}`, { role: 'accounts' })
      await seed(`allowlist/${MGR}`, { role: 'manager' })
      await seed(`allowlist/${EXEC}`, { role: 'executive' })
      await seed(`allowlist/${EXEC2}`, { role: 'executive' })
      await seed('shared_documents/crm_settings', { doc: {} })
      await seed('crm_payments/P1', { execEmail: EXEC, created, amount: 1000, paid: 200, status: 'Due', mode: 'UPI', reference: 'UTR0', paidOn: '2026-11-01T06:30:00.000Z' })
      await seed('crm_payments/P-bare', { execEmail: EXEC, created, amount: 1000 })
      await seed('crm_payments/P-noexec', { created, amount: 1000, bookingId: 'B1' })
      await seed('crm_payments/P-blank', { execEmail: '', created, amount: 1000, bookingId: 'B1' })
      await seed('crm_payments/P-upper', { execEmail: 'EXEC@example.com', created, amount: 1000 })
      await seed('crm_customers/C1', { execEmail: EXEC })
      await seed('crm_customers/C2', { execEmail: EXEC2 })
      await seed('crm_bookings/B1', { customerId: 'C1', execEmail: EXEC })
      await seed('crm_bookings/B2', { customerId: 'C2', execEmail: EXEC2 })
      for (const name of BOOKED) {
        // Stamped rows, an older row with no execEmail (booking fallback), and a row whose execEmail is blank.
        await seed(`${name}/own`, { bookingId: 'B1', customerId: 'C1', execEmail: EXEC, portalVisible: true, archived: false })
        await seed(`${name}/other`, { bookingId: 'B2', customerId: 'C2', execEmail: EXEC2, portalVisible: true, archived: false })
        await seed(`${name}/old`, { bookingId: 'B1', customerId: 'C1', portalVisible: true, archived: false })
        await seed(`${name}/old-other`, { bookingId: 'B2', customerId: 'C2', portalVisible: true, archived: false })
        await seed(`${name}/blank`, { bookingId: '', execEmail: '', customerId: 'C1' })
      }
      await seed('crm_documents/hidden', { bookingId: 'B1', customerId: 'C1', execEmail: EXEC, portalVisible: false, archived: false })
      await seed('crm_documents/archived', { bookingId: 'B1', customerId: 'C1', execEmail: EXEC, portalVisible: true, archived: true })
      await seed('crm_service_requests/S1', { bookingId: 'B1', customerId: 'C1', ownerEmail: EXEC })
      await seed('crm_service_requests/S2', { bookingId: 'B2', customerId: 'C2', ownerEmail: EXEC2 })
    })
  })

  describe('crm_payments: received fields are never written by a client', () => {
    const LOCKED = { paid: 1000, status: 'Paid', mode: 'Cash', paidOn: '2026-12-01T06:30:00.000Z', reference: 'UTR9' }
    it('control: every staff writer can still edit a schedule field (so the denials are not vacuous)', async () => {
      for (const who of [OWNER, ADMIN, ACC, MGR]) await assertSucceeds(updateDoc(doc(as(who), 'crm_payments/P1'), { amount: 1500 }))
    })
    // No admin exemption in firestore.rules:175-176: the owner and admin are refused like accounts and manager.
    for (const [field, value] of Object.entries(LOCKED)) {
      it(`no staff role, including owner and admin, can change ${field}`, async () => {
        for (const who of [OWNER, ADMIN, ACC, MGR, EXEC]) await assertFails(updateDoc(doc(as(who), 'crm_payments/P1'), { [field]: value }))
      })
    }
    it('adding a received field that was absent is refused', async () => {
      for (const extra of [{ paidOn: '2026-12-01T06:30:00.000Z' }, { reference: 'UTR1' }, { paid: 0 }, { status: 'Due' }, { mode: 'UPI' }]) {
        await assertFails(updateDoc(doc(as(ACC), 'crm_payments/P-bare'), extra))
      }
    })
    it('deleting a received field is refused (a removed key is an affected key)', async () => {
      for (const field of Object.keys(LOCKED)) await assertFails(updateDoc(doc(as(ADMIN), 'crm_payments/P1'), { [field]: deleteField() }))
    })
    it('changing a locked field together with an allowed one is refused as a whole', async () => {
      await assertFails(updateDoc(doc(as(ACC), 'crm_payments/P1'), { amount: 1500, paid: 1500 }))
    })
    it('rewriting a locked field with its current value is allowed (diff is empty for it)', async () => {
      await assertSucceeds(updateDoc(doc(as(ACC), 'crm_payments/P1'), { paid: 200, status: 'Due', amount: 1100 }))
    })
  })

  describe('crm_payments: create starts unpaid', () => {
    const fresh = extra => ({ execEmail: EXEC, created: serverTimestamp(), amount: 1000, ...extra })
    it('control: a bare row, paid 0 with Due or Overdue, and a mode are accepted', async () => {
      await assertSucceeds(setDoc(doc(as(ACC), 'crm_payments/N0'), fresh({})))
      await assertSucceeds(setDoc(doc(as(MGR), 'crm_payments/N1'), fresh({ paid: 0, status: 'Due', mode: 'UPI' })))
      await assertSucceeds(setDoc(doc(as(ADMIN), 'crm_payments/N2'), fresh({ paid: 0, status: 'Overdue' })))
    })
    it('paid above 0, below 0, a fraction of a rupee, or a string "0" is refused', async () => {
      for (const [index, paid] of [1, 0.01, -1, '0', 1000].entries()) await assertFails(setDoc(doc(as(ACC), `crm_payments/Zp${index}`), fresh({ paid })))
    })
    it('any status other than Due or Overdue is refused, including case variants', async () => {
      for (const [index, status] of ['Paid', 'due', 'OVERDUE', '', 'Partly paid'].entries()) await assertFails(setDoc(doc(as(ACC), `crm_payments/Zs${index}`), fresh({ status })))
    })
    it('paidOn or reference is refused even when empty or null', async () => {
      for (const [index, extra] of [{ paidOn: '' }, { paidOn: null }, { reference: '' }, { reference: null }].entries()) {
        await assertFails(setDoc(doc(as(ACC), `crm_payments/Zk${index}`), fresh(extra)))
      }
    })
    it('the owner and admin get no exemption on create', async () => {
      for (const who of [OWNER, ADMIN]) await assertFails(setDoc(doc(as(who), `crm_payments/Zo-${who.split('@')[0]}`), fresh({ paid: 500, status: 'Paid' })))
    })
    it('an executive still cannot create a payment row, even unpaid', async () => {
      await assertFails(setDoc(doc(as(EXEC), 'crm_payments/Ze'), fresh({ paid: 0, status: 'Due' })))
    })
  })

  describe('crm_payments: executive reads', () => {
    it('reads own stamped row; a row with no or blank execEmail is denied, even on their booking', async () => {
      await assertSucceeds(read(as(EXEC), 'crm_payments/P1'))
      await assertFails(read(as(EXEC), 'crm_payments/P-noexec'))
      await assertFails(read(as(EXEC), 'crm_payments/P-blank'))
    })
    it('a mixed-case stored execEmail does not match (emails are stored lower-case)', async () => {
      await assertFails(read(as(EXEC), 'crm_payments/P-upper'))
    })
    it('a mixed-case token email still matches the lower-case row', async () => {
      await assertSucceeds(read(as('Exec@Example.com'), 'crm_payments/P1'))
    })
    it('list: own email allowed, another executive denied, unfiltered denied', async () => {
      await assertSucceeds(list(as(EXEC), 'crm_payments', ['execEmail', '==', EXEC]))
      await assertFails(list(as(EXEC), 'crm_payments', ['execEmail', '==', EXEC2]))
      await assertFails(list(as(EXEC), 'crm_payments'))
    })
    it('an executive removed from crmReadRoles reads no payment row, even their own', async () => {
      await env.withSecurityRulesDisabled(async context => setDoc(doc(context.firestore(), 'shared_documents/crm_settings'), { doc: { permissions: { crmReadRoles: ['admin', 'manager', 'accounts'] } } }))
      await assertFails(read(as(EXEC), 'crm_payments/P1'))
    })
  })

  describe('readsBooked: execEmail stamp and booking fallback', () => {
    for (const name of BOOKED) {
      it(`${name}: list by own email allowed; by another executive or unfiltered denied`, async () => {
        await assertSucceeds(list(as(EXEC), name, ['execEmail', '==', EXEC]))
        await assertFails(list(as(EXEC), name, ['execEmail', '==', EXEC2]))
        await assertFails(list(as(EXEC), name))
      })
      it(`${name}: an older row with no execEmail is read singly through its booking, not by another executive`, async () => {
        await assertSucceeds(read(as(EXEC), `${name}/old`))
        await assertFails(read(as(EXEC), `${name}/old-other`))
        await assertFails(read(as(EXEC2), `${name}/old`))
      })
      it(`${name}: a row with blank execEmail and blank bookingId is denied to an executive`, async () => {
        await assertFails(read(as(EXEC), `${name}/blank`))
      })
      it(`${name}: accounts and manager list without a filter`, async () => {
        for (const who of [ACC, MGR]) await assertSucceeds(list(as(who), name))
      })
    }
  })

  describe('portal isolation', () => {
    it('a portal token without a verified email reads nothing, singly or by list', async () => {
      const db = portal('C1', { email_verified: false })
      for (const path of ['crm_customers/C1', 'crm_bookings/B1', 'crm_receipts/own', 'crm_demands/own', 'crm_design_changes/own', 'crm_documents/own', 'crm_service_requests/S1']) {
        await assertFails(read(db, path))
      }
      for (const name of ['crm_bookings', 'crm_receipts', 'crm_demands', 'crm_design_changes', 'crm_service_requests']) await assertFails(list(db, name, ['customerId', '==', 'C1']))
      await assertFails(list(db, 'crm_documents', ['customerId', '==', 'C1'], ['portalVisible', '==', true], ['archived', '==', false]))
    })
    it('a portal token with email_verified missing reads nothing', async () => {
      const db = ctx('buyer-nov', { email: 'nov@buyer.com', portalCustomerId: 'C1' })
      await assertFails(read(db, 'crm_bookings/B1'))
      await assertFails(read(db, 'crm_customers/C1'))
    })
    it('control: the verified buyer reads own rows with the client queries (loadPortalData shape)', async () => {
      const db = portal('C1')
      await assertSucceeds(read(db, 'crm_customers/C1'))
      for (const name of ['crm_bookings', 'crm_receipts', 'crm_demands', 'crm_design_changes', 'crm_service_requests']) await assertSucceeds(list(db, name, ['customerId', '==', 'C1']))
      await assertSucceeds(list(db, 'crm_documents', ['customerId', '==', 'C1'], ['portalVisible', '==', true], ['archived', '==', false]))
    })
    it('a list without the customerId filter is denied', async () => {
      const db = portal('C1')
      for (const name of ['crm_bookings', 'crm_receipts', 'crm_demands', 'crm_design_changes', 'crm_service_requests', 'crm_customers']) await assertFails(list(db, name))
    })
    it("a list filtered on another customer's id is denied", async () => {
      const db = portal('C1')
      for (const name of ['crm_bookings', 'crm_receipts', 'crm_service_requests']) await assertFails(list(db, name, ['customerId', '==', 'C2']))
    })
    it('a document list without the portalVisible or the archived filter is denied', async () => {
      const db = portal('C1')
      await assertFails(list(db, 'crm_documents', ['customerId', '==', 'C1']))
      await assertFails(list(db, 'crm_documents', ['customerId', '==', 'C1'], ['portalVisible', '==', true]))
      await assertFails(list(db, 'crm_documents', ['customerId', '==', 'C1'], ['archived', '==', false]))
    })
    it("another customer's row, a hidden document and an archived document are denied singly", async () => {
      const db = portal('C1')
      for (const path of ['crm_customers/C2', 'crm_bookings/B2', 'crm_receipts/other', 'crm_documents/other', 'crm_service_requests/S2', 'crm_documents/hidden', 'crm_documents/archived']) {
        await assertFails(read(db, path))
      }
      await assertSucceeds(read(db, 'crm_documents/own'))
    })
    it('a buyer never reads crm_payments, even a row on their own booking', async () => {
      await assertFails(read(portal('C1'), 'crm_payments/P-noexec'))
      await assertFails(list(portal('C1'), 'crm_payments', ['customerId', '==', 'C1']))
    })
    it('portal_config/public (published service categories): verified buyer and staff read, unverified buyer does not, nobody writes', async () => {
      await env.withSecurityRulesDisabled(async context => setDoc(doc(context.firestore(), 'portal_config/public'), { serviceCategories: [{ id: 'Plumbing', label: 'Plumbing' }] }))
      await assertSucceeds(read(portal('C1'), 'portal_config/public'))
      await assertSucceeds(read(as(EXEC), 'portal_config/public'))
      await assertFails(read(portal('C1', { email_verified: false }), 'portal_config/public'))
      await assertFails(setDoc(doc(portal('C1'), 'portal_config/public'), { serviceCategories: [] }))
      await assertFails(setDoc(doc(as(ADMIN), 'portal_config/public'), { serviceCategories: [] }))
    })
    it('a buyer writes nothing: no service request, receipt or design-change response directly', async () => {
      const db = portal('C1')
      await assertFails(setDoc(doc(db, 'crm_service_requests/new'), { customerId: 'C1', bookingId: 'B1', category: 'Plumbing', description: 'x' }))
      await assertFails(updateDoc(doc(db, 'crm_design_changes/own'), { status: 'approved' }))
      await assertFails(setDoc(doc(db, 'crm_receipts/new'), { customerId: 'C1', bookingId: 'B1' }))
    })
  })
})
