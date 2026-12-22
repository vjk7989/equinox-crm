import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { addDoc, collection, doc, getDoc, getDocs, query, setDoc, where } from 'firebase/firestore'
import { getBytes, ref, uploadBytes } from 'firebase/storage'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

// P4-13 edge cases. allowed() no longer checks the allowlist row exists, so every caller must still deny a missing row.
// it.fails marks a confirmed bug (see the comment on each).
const FIRESTORE_RULES = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8')
const STORAGE_RULES = readFileSync(new URL('../../storage.rules', import.meta.url), 'utf8')
const OWNER = 'info@sterlitee.com'
const ADMIN = 'boss@example.com'
const ACC = 'accounts@example.com'
const MGR = 'mgr@example.com'
const EXEC = 'exec@example.com'
const EXEC2 = 'exec2@example.com'
const NOROW = 'norow@example.com'
const DEACT = 'deact@example.com'

describe('firestore.rules Phase 4 edges', () => {
  let env
  const ctx = (uid, claims) => env.authenticatedContext(uid, claims).firestore()
  const as = (email, extra = {}) => ctx(email, { email, email_verified: true, ...extra })
  const portal = (customerId, extra = {}) => ctx(`buyer-${String(customerId)}`, { email: `${String(customerId)}@buyer.com`, email_verified: true, portalCustomerId: customerId, ...extra })
  const read = (db, path) => getDoc(doc(db, path))
  const list = (db, name, ...filters) => getDocs(query(collection(db, name), ...filters.map(([field, op, value]) => where(field, op, value))))

  beforeAll(async () => { env = await initializeTestEnvironment({ projectId: 'demo-regal-park-p4-edge', firestore: { rules: FIRESTORE_RULES } }) })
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
      // "Deactivated": the row stays but carries no role.
      await seed(`allowlist/${DEACT}`, { email: DEACT, status: 'deactivated' })
      await seed('shared_documents/crm_settings', { doc: {} })
      // Existing collections, each with a row the probing user would "own".
      for (const who of [NOROW, DEACT, ADMIN]) {
        const key = who.split('@')[0]
        await seed(`crm_leads/L-${key}`, { execEmail: who, config: '3BHK', exec: 'x' })
        await seed(`gre_checkins/G-${key}`, { execEmail: who })
        await seed(`crm_calls/CL-${key}`, { execEmail: who })
        await seed(`approvals/A-${key}`, { requestedBy: who, approverEmails: [who], approverRoles: ['admin'] })
        await seed(`hr_employees/E-${key}`, { email: who })
        await seed(`hr_private/E-${key}`, { pan: 'X' })
        await seed(`hr_payslips/PS-${key}`, { email: who, released: true })
        await seed(`hr_requests/Q-${key}`, { employeeEmail: who, approverRoles: ['admin'] })
      }
      await seed('crm_payments/P1', { execEmail: EXEC })
      await seed('notifications/N1', { toEmail: ADMIN })
      await seed('mail_outbox/m1', { status: 'queued' })
      // Phase 4 data.
      await seed('crm_customers/C1', { execEmail: EXEC })
      await seed('crm_customers/C2', { execEmail: EXEC2 })
      await seed('crm_customers/1', { execEmail: EXEC })
      await seed('crm_bookings/B1', { customerId: 'C1', execEmail: EXEC })
      await seed('crm_bookings/B2', { customerId: 'C2', execEmail: EXEC2 })
      await seed('crm_bookings/B3', { customerId: 'C1' })
      await seed('crm_bookings/BN', { customerId: 1, execEmail: EXEC })
      await seed('crm_bookings/B1/log/l1', { at: 1 })
      await seed('crm_receipts/R1', { bookingId: 'B1', customerId: 'C1' })
      await seed('crm_receipts/R-ghost', { bookingId: 'NOPE', customerId: 'C1' })
      await seed('crm_receipts/R-none', { customerId: 'C1' })
      await seed('crm_receipts/R-num', { bookingId: 5, customerId: 'C1' })
      await seed('crm_receipts/R-noexec', { bookingId: 'B3', customerId: 'C1' })
      await seed('crm_demands/D-other', { bookingId: 'B2', customerId: 'C2' })
      await seed('crm_design_changes/X-other', { bookingId: 'B2', customerId: 'C2' })
      await seed('crm_documents/DOC-vis', { bookingId: 'B1', customerId: 'C1', portalVisible: true })
      await seed('crm_documents/DOC-false', { bookingId: 'B1', customerId: 'C1', portalVisible: true, archived: false })
      await seed('crm_documents/DOC-arch', { bookingId: 'B1', customerId: 'C1', portalVisible: true, archived: true })
      await seed('crm_documents/DOC-novis', { bookingId: 'B1', customerId: 'C1' })
      await seed('crm_documents/DOC-strvis', { bookingId: 'B1', customerId: 'C1', portalVisible: 'true' })
      await seed('crm_documents/DOC-empty', { bookingId: 'B1', customerId: '', portalVisible: true, archived: false })
      await seed('crm_documents/DOC-ghost', { bookingId: 'NOPE', customerId: 'C1', portalVisible: true })
      await seed('crm_service_requests/S-mine-other-owner', { bookingId: 'B1', customerId: 'C1', ownerEmail: EXEC2 })
      await seed('crm_service_requests/S-owned-other-booking', { bookingId: 'B2', customerId: 'C2', ownerEmail: EXEC })
      await seed('milestone_certs/p_k', { by: ADMIN })
      await seed('number_counters/e_s_26', { n: 1 })
    })
  })

  const EXISTING = key => [`crm_leads/L-${key}`, 'crm_payments/P1', 'shared_documents/crm_settings', `hr_employees/E-${key}`, `hr_private/E-${key}`,
    `hr_payslips/PS-${key}`, `hr_requests/Q-${key}`, `gre_checkins/G-${key}`, 'notifications/N1', 'mail_outbox/m1', `crm_calls/CL-${key}`, `approvals/A-${key}`]

  describe('allowed() regression: existing collections', () => {
    it('control: an admin reads every seeded existing row (so the denials below are not vacuous)', async () => {
      for (const path of EXISTING('boss')) await assertSucceeds(read(as(ADMIN), path))
      await assertSucceeds(addDoc(collection(as(ADMIN), 'lead_activities'), { leadId: 'L-boss', text: 'x', author_email: ADMIN }))
    })
    it('a signed-in user with NO allowlist row reads nothing, even rows naming their own email', async () => {
      for (const path of EXISTING('norow')) await assertFails(read(as(NOROW), path))
      await assertFails(addDoc(collection(as(NOROW), 'lead_activities'), { leadId: 'L-norow', text: 'x', author_email: NOROW }))
    })
    it('a deactivated (role-less) allowlist row gets no role-gated data', async () => {
      for (const path of ['crm_leads/L-deact', 'crm_payments/P1', 'gre_checkins/G-deact', 'mail_outbox/m1', 'notifications/N1', 'hr_private/E-boss', 'hr_requests/Q-boss', 'crm_calls/CL-boss', 'crm_customers/C1', 'crm_receipts/R1']) {
        await assertFails(read(as(DEACT), path))
      }
    })
    it('a portal token whose email is an allowlisted admin reads none of the staff data', async () => {
      const db = as(ADMIN, { portalCustomerId: 'C1' })
      for (const path of EXISTING('boss').filter(path => path !== 'notifications/N1')) await assertFails(read(db, path))
      await assertFails(addDoc(collection(db, 'lead_activities'), { leadId: 'L-boss', text: 'x', author_email: ADMIN }))
    })
    it('a plain portal buyer reads none of the existing collections', async () => {
      for (const path of EXISTING('boss')) await assertFails(read(portal('C1'), path))
    })
    it('a signed-in user with no row cannot list leads or payments', async () => {
      await assertFails(list(as(NOROW), 'crm_leads', ['execEmail', '==', NOROW]))
      await assertFails(list(as(NOROW), 'crm_payments'))
    })
  })

  describe('portal claim shapes', () => {
    // BUG: firestore.rules:237 portalId() (used by portalOwns and the crm_customers rule) never checks email_verified, while every staff
    // path goes through verified(). An existing unverified password account that portalInvite links (portal.ts:43-47) reads the buyer's
    // records. Fix: portalId() { return request.auth != null && request.auth.token.email_verified == true ? request.auth.token.get('portalCustomerId', '') : ''; }
    it('a claim on an unverified email reads nothing', async () => {
      await assertFails(read(portal('C1', { email_verified: false }), 'crm_bookings/B1'))
    })
    it('an empty-string claim reads no customer and no row with an empty customerId', async () => {
      await assertFails(read(portal(''), 'crm_documents/DOC-empty'))
      await assertFails(read(portal(''), 'crm_customers/C1'))
    })
    it('a numeric claim reads neither customer "1" nor a row with numeric customerId', async () => {
      await assertFails(read(portal(1), 'crm_customers/1'))
      await assertFails(read(portal(1), 'crm_bookings/BN'))
    })
    it("another customer's id reads only that customer's rows, never C1's", async () => {
      const db = portal('C2')
      await assertSucceeds(read(db, 'crm_bookings/B2'))
      for (const path of ['crm_customers/C1', 'crm_bookings/B1', 'crm_receipts/R1', 'crm_documents/DOC-vis']) await assertFails(read(db, path))
    })
    it('a staff member with their own email and a claim is treated only as that buyer', async () => {
      for (const email of [ADMIN, EXEC]) {
        const db = as(email, { portalCustomerId: 'C1' })
        await assertSucceeds(read(db, 'crm_bookings/B1'))
        for (const path of ['crm_bookings/B2', 'crm_customers/C2', 'crm_bookings/B1/log/l1', 'crm_documents/DOC-arch', 'crm_documents/DOC-novis', 'milestone_certs/p_k', 'crm_payments/P1']) {
          await assertFails(read(db, path))
        }
      }
    })
    // BUG: firestore.rules:6 owner() does not include allowed(), so a token for info@sterlitee.com that carries portalCustomerId keeps full
    // staff rights in Firestore, while storage.rules:4 verified() already refuses it. Fix: owner() { return verified() && allowed() && email() == 'info@sterlitee.com'; }
    // (portalInvite refuses the owner email, so this is defense in depth.)
    it('the owner email with a portal claim gets no staff access', async () => {
      await assertFails(read(as(OWNER, { portalCustomerId: 'C9' }), 'crm_payments/P1'))
    })
  })

  describe('staff reads of linked rows', () => {
    it('an executive is refused a row whose booking is missing, absent, non-string, unowned or another executive\'s', async () => {
      for (const path of ['crm_receipts/R-ghost', 'crm_receipts/R-none', 'crm_receipts/R-num', 'crm_receipts/R-noexec', 'crm_demands/D-other', 'crm_design_changes/X-other', 'crm_documents/DOC-ghost']) {
        await assertFails(read(as(EXEC), path))
      }
    })
    it('admin, accounts and manager still read those rows (no booking lookup for them)', async () => {
      for (const email of [ADMIN, ACC, MGR]) {
        for (const path of ['crm_receipts/R-ghost', 'crm_receipts/R-none', 'crm_receipts/R-num', 'crm_receipts/R-noexec', 'crm_demands/D-other', 'crm_design_changes/X-other']) {
          await assertSucceeds(read(as(email), path))
        }
      }
    })
    it('a buyer reads a row with no bookingId when the customerId is theirs', async () => {
      await assertSucceeds(read(portal('C1'), 'crm_receipts/R-none'))
      await assertFails(read(portal('C2'), 'crm_receipts/R-none'))
    })
    it('manager reads every new collection, the booking log included', async () => {
      for (const path of ['crm_customers/C2', 'crm_bookings/B2', 'crm_bookings/B1/log/l1', 'crm_receipts/R1', 'crm_demands/D-other', 'crm_design_changes/X-other', 'crm_documents/DOC-arch', 'crm_service_requests/S-mine-other-owner', 'milestone_certs/p_k']) {
        await assertSucceeds(read(as(MGR), path))
      }
      await assertFails(read(as(MGR), 'number_counters/e_s_26'))
    })
    // BUG: the spec (plan P4-13 AC 1) says "Staff in crmReadRoles plus accounts" read the new collections, but readsBooked
    // (firestore.rules:240) and readsRow only test crmReadRoles(): when the admin narrows crm_settings.permissions.crmReadRoles,
    // accounts loses receipts and demands. Fix: in readsBooked (and the crm_customers/crm_bookings/milestone_certs rules) use
    // `(owner() || myRole() in crmReadRoles() || myRole() == 'accounts')`.
    it('accounts keeps reading receipts when crmReadRoles leaves it out', async () => {
      await env.withSecurityRulesDisabled(context => setDoc(doc(context.firestore(), 'shared_documents/crm_settings'), { doc: { permissions: { crmReadRoles: ['admin', 'manager', 'executive'] } } }))
      await assertSucceeds(read(as(ACC), 'crm_receipts/R1'))
    })
  })

  describe('service requests', () => {
    it('an executive reads by ownerEmail only: not a request on their booking owned by someone else', async () => {
      await assertFails(read(as(EXEC), 'crm_service_requests/S-mine-other-owner'))
      await assertSucceeds(read(as(EXEC), 'crm_service_requests/S-owned-other-booking'))
      await assertSucceeds(read(portal('C1'), 'crm_service_requests/S-mine-other-owner'))
    })
  })

  describe('archived and portalVisible matrix', () => {
    // The server always stores archived:false, so a row with no archived flag is treated as hidden (fail closed).
    it('buyer: visible only with archived false; hidden when archived is missing or true, portalVisible missing or the string "true"', async () => {
      const db = portal('C1')
      await assertFails(read(db, 'crm_documents/DOC-vis'))
      await assertSucceeds(read(db, 'crm_documents/DOC-false'))
      for (const path of ['crm_documents/DOC-arch', 'crm_documents/DOC-novis', 'crm_documents/DOC-strvis']) await assertFails(read(db, path))
    })
    it('staff (admin, accounts, manager, own executive) read archived and unreleased documents', async () => {
      for (const email of [ADMIN, ACC, MGR, EXEC]) {
        for (const path of ['crm_documents/DOC-arch', 'crm_documents/DOC-novis']) await assertSucceeds(read(as(email), path))
      }
      await assertFails(read(as(EXEC2), 'crm_documents/DOC-arch'))
    })
  })

  describe('list queries', () => {
    it('buyer lists documents only with customerId + portalVisible + archived filters', async () => {
      const db = portal('C1')
      await assertFails(list(db, 'crm_documents'))
      await assertFails(list(db, 'crm_documents', ['customerId', '==', 'C1']))
      await assertFails(list(db, 'crm_documents', ['portalVisible', '==', true], ['archived', '==', false]))
      await assertFails(list(db, 'crm_documents', ['customerId', '==', 'C2'], ['portalVisible', '==', true], ['archived', '==', false]))
      await assertSucceeds(list(db, 'crm_documents', ['customerId', '==', 'C1'], ['portalVisible', '==', true], ['archived', '==', false]))
    })
    it('buyer lists bookings only with their own customerId filter', async () => {
      await assertFails(list(portal('C1'), 'crm_bookings'))
      await assertFails(list(portal('C1'), 'crm_bookings', ['customerId', '==', 'C2']))
      await assertSucceeds(list(portal('C1'), 'crm_bookings', ['customerId', '==', 'C1']))
    })
    it('an executive cannot list bookings or service requests without the own-email filter', async () => {
      await assertFails(list(as(EXEC), 'crm_bookings'))
      await assertFails(list(as(EXEC), 'crm_bookings', ['execEmail', '==', EXEC2]))
      await assertSucceeds(list(as(EXEC), 'crm_bookings', ['execEmail', '==', EXEC]))
      await assertFails(list(as(EXEC), 'crm_service_requests'))
      await assertSucceeds(list(as(EXEC), 'crm_service_requests', ['ownerEmail', '==', EXEC]))
      await assertSucceeds(list(as(ADMIN), 'crm_bookings'))
    })
  })

  describe('server-only writes (extra shapes)', () => {
    it('nobody creates through addDoc or writes a booking log on a missing booking', async () => {
      for (const db of [as(ADMIN), as(OWNER), as(MGR), portal('C1')]) {
        for (const name of ['crm_customers', 'crm_bookings', 'crm_receipts', 'crm_demands', 'crm_documents', 'crm_design_changes', 'crm_service_requests', 'milestone_certs', 'number_counters']) {
          await assertFails(addDoc(collection(db, name), { customerId: 'C1' }))
        }
        await assertFails(setDoc(doc(db, 'crm_bookings/NOPE/log/l1'), { at: 1 }))
      }
    })
  })
})

describe.skipIf(!process.env.FIREBASE_STORAGE_EMULATOR_HOST)('storage.rules Phase 4 edges', () => {
  let env
  const storageOf = (email, extra = {}) => env.authenticatedContext(email, { email, email_verified: true, ...extra }).storage()
  const SEEDED = ['crm-customers/C1/kyc', 'crm-customers/C1/kyc/0/pan/a/b/deep.pdf', 'crm-documents/B1/x/y/receipt.pdf']

  beforeAll(async () => {
    env = await initializeTestEnvironment({ projectId: 'demo-regal-park', firestore: { rules: FIRESTORE_RULES }, storage: { rules: STORAGE_RULES } })
  })
  afterAll(async () => { await env?.cleanup() })
  beforeEach(async () => {
    await env.clearFirestore()
    await env.clearStorage()
    await env.withSecurityRulesDisabled(async context => {
      await setDoc(doc(context.firestore(), `allowlist/${ADMIN}`), { role: 'admin' })
      for (const path of SEEDED) await context.storage().ref(path).put(new Uint8Array(10), { contentType: 'application/pdf' })
      await context.storage().ref('inventory/map.png').put(new Uint8Array(10), { contentType: 'image/png' })
    })
  })

  it('admin and owner cannot download KYC at the bare, nested or documents paths', async () => {
    for (const storage of [storageOf(ADMIN), storageOf(OWNER)]) {
      for (const path of SEEDED) await assertFails(getBytes(ref(storage, path)))
    }
  })
  it('traversal-looking and case-variant names under kyc are refused for upload', async () => {
    for (const path of ['crm-customers/C1/kyc/../../../inventory/x.png', 'crm-customers/C1/KYC/x.png', 'crm-customers/C1/x.png', 'crm-documents/../inventory/x.png']) {
      await assertFails(uploadBytes(ref(storageOf(ADMIN), path), new Uint8Array(5), { contentType: 'image/png' }))
    }
  })
  it('verified() rejects the portal claim: an admin email carrying it loses staff reads', async () => {
    await assertSucceeds(getBytes(ref(storageOf(ADMIN), 'inventory/map.png')))
    await assertFails(getBytes(ref(storageOf(ADMIN, { portalCustomerId: 'C1' }), 'inventory/map.png')))
    await assertFails(getBytes(ref(storageOf(OWNER, { portalCustomerId: 'C1' }), 'inventory/map.png')))
    await assertFails(uploadBytes(ref(storageOf(ADMIN, { portalCustomerId: 'C1' }), 'inventory/new.png'), new Uint8Array(5), { contentType: 'image/png' }))
  })
})
