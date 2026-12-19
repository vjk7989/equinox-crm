import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { Timestamp, collection, deleteDoc, deleteField, doc, getDoc, getDocs, query, serverTimestamp, setDoc, updateDoc, where } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

// Phase 3 rules (A0.1) edge cases: email case, hold boundaries, malformed holds, restricted edits,
// the C0.1/E0.1 client fields, approvals reads, server-written collections and the rates doc.
const RULES = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8')
const OWNER = 'info@sterlitee.com'
const ADMIN = 'boss@example.com'
const MGR = 'manager@example.com'
const EXEC = 'exec@example.com'
const EXEC2 = 'exec2@example.com'
const ACC = 'accounts@example.com'
const STRANGER = 'stranger@example.com'
const HOUR = 3600 * 1000

let env
// uid is always the lower-case address; the token email may carry capitals.
const ctx = (tokenEmail, verified = true) => env.authenticatedContext(tokenEmail.toLowerCase(), { email: tokenEmail, email_verified: verified }).firestore()
const as = email => ctx(email)
const anon = () => env.unauthenticatedContext().firestore()
const seed = fn => env.withSecurityRulesDisabled(async c => fn(c.firestore()))
const unit = (extra = {}) => ({ unitNo: 'V-13', plotArea: 150, status: 'Available', created: serverTimestamp(), execEmail: '', ...extra })
const CLIENT_FIELDS = {
  villaTypeId: 't1',
  agreementStatus: 'Signed',
  registrationStatus: 'Pending',
  constructionStatus: 'Foundation',
  baseRateOverride: { basis: 'sqft', value: 5000 },
  constructionRateOverride: { basis: 'fixed', value: 2500000 },
  premiumIds: ['corner', 'park-facing'],
  chargeIds: ['club', 'legal'],
  pricingReason: 'Corner plot, approved by MD',
}

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park-p3-edge', firestore: { rules: RULES } })
})
afterAll(async () => { await env?.cleanup() })
beforeEach(async () => {
  await env.clearFirestore()
  await seed(async db => {
    await setDoc(doc(db, `allowlist/${ADMIN}`), { role: 'admin' })
    for (const [email, role] of [[MGR, 'manager'], [EXEC, 'executive'], [EXEC2, 'executive'], [ACC, 'accounts']]) await setDoc(doc(db, `allowlist/${email}`), { role })
    const base = { plotArea: 100, created: new Date('2026-01-01') }
    const now = Date.now()
    const u = (id, extra) => setDoc(doc(db, `crm_units/${id}`), { ...base, unitNo: id.toUpperCase(), ...extra })
    await u('v-1', { status: 'Available' })
    await u('v-2', { status: 'Available', restriction: { typeId: 'legal', reason: 'x', by: ADMIN, at: 1 } })
    // Holds, all by EXEC (lower-case) unless stated.
    await u('h-future', { status: 'Hold', block: { by: EXEC, byName: 'E', at: 1, until: now + HOUR, extensions: 0 } })
    await u('h-mixedby', { status: 'Hold', block: { by: 'Exec@Example.com', byName: 'E', at: 1, until: now + HOUR, extensions: 0 } })
    await u('h-past1', { status: 'Hold', block: { by: EXEC2, byName: 'E2', at: 1, until: now - 1, extensions: 0 } })
    await u('h-now', { status: 'Hold', block: { by: EXEC2, byName: 'E2', at: 1, until: now, extensions: 0 } })
    await u('h-soon', { status: 'Hold', block: { by: EXEC2, byName: 'E2', at: 1, until: now + 60 * 1000, extensions: 0 } })
    await u('h-string', { status: 'Hold', block: { by: EXEC2, byName: 'E2', at: 1, until: String(now + HOUR), extensions: 0 } })
    await u('h-ts-future', { status: 'Hold', block: { by: EXEC2, byName: 'E2', at: 1, until: Timestamp.fromMillis(now + HOUR), extensions: 0 } })
    await u('h-ts-past', { status: 'Hold', block: { by: EXEC2, byName: 'E2', at: 1, until: Timestamp.fromMillis(now - HOUR), extensions: 0 } })
    await u('h-nountil', { status: 'Hold', block: { by: EXEC2, byName: 'E2', at: 1, extensions: 0 } })
    await u('h-noby', { status: 'Hold', block: { byName: '?', at: 1, until: now + HOUR, extensions: 0 } })
    await u('h-null', { status: 'Available', block: null })
    await u('r-false', { status: 'Available', restriction: false })
    await setDoc(doc(db, 'crm_deals/d1'), { execEmail: EXEC, created: new Date('2026-01-01'), stage: 'Negotiation', value: 100 })
    await setDoc(doc(db, 'crm_deals/d3'), { execEmail: EXEC, created: new Date('2026-01-01'), stage: 'Negotiation', value: 100, discountRequested: 10, approvedDiscount: 5, discountApprovedBy: MGR, discountApprovalId: 'a1' })
    const appr = { type: 'discount', subjectId: 'd1', amount: 5, status: 'pending', steps: [], log: [] }
    await setDoc(doc(db, 'approvals/mine'), { ...appr, requestedBy: EXEC, approverEmails: [], approverRoles: ['manager'] })
    await setDoc(doc(db, 'approvals/named'), { ...appr, requestedBy: EXEC2, approverEmails: [ACC], approverRoles: [] })
    await setDoc(doc(db, 'approvals/noroles'), { ...appr, requestedBy: EXEC2, approverEmails: [ACC] })
    await setDoc(doc(db, 'approvals/bare'), { ...appr, requestedBy: EXEC2 })
    await setDoc(doc(db, 'approvals/mixedreq'), { ...appr, requestedBy: 'Exec@Example.com', approverEmails: [], approverRoles: [] })
    await setDoc(doc(db, 'approvals/stranger'), { ...appr, requestedBy: STRANGER, approverEmails: [STRANGER], approverRoles: [] })
    await setDoc(doc(db, 'unit_events/e1'), { unitId: 'v-1', kind: 'block', by: EXEC, at: 1 })
    await setDoc(doc(db, 'price_history/p1'), { scope: 'project', field: 'rate' })
    await setDoc(doc(db, 'cost_sheets/v-1_v1'), { unitId: 'v-1', version: 1 })
    await setDoc(doc(db, 'shared_documents/rates'), { doc: { baseRate: 4000 } })
  })
})

describe('email case: email() lower-cases the token email', () => {
  it('a holder whose token email has capitals can still change status on a hold stored lower-case', async () => {
    await assertSucceeds(updateDoc(doc(ctx('Exec@Example.COM'), 'crm_units/h-future'), { status: 'Available' }))
  })
  it('a different user with capitals is still treated as someone else', async () => {
    await assertFails(updateDoc(doc(ctx('EXEC2@example.com'), 'crm_units/h-future'), { status: 'Available' }))
  })
  it('block.by stored with capitals never matches email(), so even the holder is locked out (server must store lower-case)', async () => {
    await assertFails(updateDoc(doc(as(EXEC), 'crm_units/h-mixedby'), { status: 'Available' }))
    await assertFails(updateDoc(doc(ctx('Exec@Example.com'), 'crm_units/h-mixedby'), { status: 'Available' }))
  })
  it('approvals: requester with a capitalised token email can read; requestedBy stored with capitals cannot be matched', async () => {
    await assertSucceeds(getDoc(doc(ctx('EXEC@EXAMPLE.COM'), 'approvals/mine')))
    await assertFails(getDoc(doc(as(EXEC), 'approvals/mixedreq')))
  })
  it('owner with a capitalised token email is still admin for approvals', async () => {
    await assertSucceeds(getDocs(collection(ctx('Info@Sterlitee.com'), 'approvals')))
  })
})

describe('block.until boundaries', () => {
  it('a hold that lapsed 1 ms before the seed is free for others', async () => {
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_units/h-past1'), { status: 'Available' }))
  })
  it('until equal to the seed time is not in the future at request time (strict >), so others may change status', async () => {
    // request.time is always after the seed instant, so exact equality cannot be pinned; this is the closest reachable side.
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_units/h-now'), { status: 'Available' }))
  })
  it('a hold 60 s in the future still blocks others', async () => {
    await assertFails(updateDoc(doc(as(EXEC), 'crm_units/h-soon'), { status: 'Available' }))
    await assertSucceeds(updateDoc(doc(as(EXEC2), 'crm_units/h-soon'), { status: 'Available' }))
  })
  it('a string until fails closed for others', async () => {
    await assertFails(updateDoc(doc(as(EXEC), 'crm_units/h-string'), { status: 'Available' }))
    await assertFails(updateDoc(doc(as(ADMIN), 'crm_units/h-string'), { status: 'Available' }))
  })
  it('a string until does not lock out the holder', async () => {
    await assertSucceeds(updateDoc(doc(as(EXEC2), 'crm_units/h-string'), { status: 'Available' }))
  })
  it('a Timestamp until (future) fails closed for others', async () => {
    await assertFails(updateDoc(doc(as(EXEC), 'crm_units/h-ts-future'), { status: 'Available' }))
  })
  it('a Timestamp until (past) also fails closed for others: a stuck villa if the server ever writes a Timestamp', async () => {
    await assertFails(updateDoc(doc(as(EXEC), 'crm_units/h-ts-past'), { status: 'Available' }))
  })
  it('a missing until is treated as 0 (lapsed): others may change status', async () => {
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_units/h-nountil'), { status: 'Available' }))
  })
})

describe('malformed holds and restrictions', () => {
  it('a live block with no `by` blocks everyone, admin included', async () => {
    await assertFails(updateDoc(doc(as(EXEC), 'crm_units/h-noby'), { status: 'Available' }))
    await assertFails(updateDoc(doc(as(ADMIN), 'crm_units/h-noby'), { status: 'Available' }))
    await assertFails(updateDoc(doc(ctx('Info@Sterlitee.com'), 'crm_units/h-noby'), { status: 'Available' }))
  })
  it('block: null (released hold) does not block status changes', async () => {
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_units/h-null'), { status: 'Hold' }))
  })
  it('restriction: false is non-null and therefore blocks status changes', async () => {
    await assertFails(updateDoc(doc(as(ADMIN), 'crm_units/r-false'), { status: 'Hold' }))
  })
})

describe('restricted or held villas: non-status edits', () => {
  it('restricted: other fields can change while status is unchanged', async () => {
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_units/v-2'), { villaTypeId: 't2', pricingReason: 'revised' }))
  })
  it('restricted: re-writing the same status is not a status change', async () => {
    await assertSucceeds(updateDoc(doc(as(MGR), 'crm_units/v-2'), { status: 'Available', plotArea: 101 }))
  })
  it('restricted: a status change mixed with other edits is denied, even for admin', async () => {
    await assertFails(updateDoc(doc(as(ADMIN), 'crm_units/v-2'), { status: 'Hold', plotArea: 101 }))
  })
  it('held by someone else: non-status edits are allowed (reported: hold does not freeze pricing fields)', async () => {
    await assertSucceeds(updateDoc(doc(as(EXEC2), 'crm_units/h-future'), { pricingReason: 'x', premiumIds: ['corner'] }))
  })
  it('held: the holder cannot drop the block by overwriting the whole doc or deleting the field', async () => {
    await assertFails(setDoc(doc(as(EXEC), 'crm_units/h-future'), { unitNo: 'H-FUTURE', plotArea: 100, status: 'Available', created: new Date('2026-01-01') }))
    await assertFails(updateDoc(doc(as(EXEC), 'crm_units/h-future'), { block: deleteField() }))
    await assertFails(updateDoc(doc(as(ADMIN), 'crm_units/h-future'), { 'block.until': 1 }))
  })
  it('held: the holder may edit other fields while the block is preserved', async () => {
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_units/h-future'), { plotArea: 120 }))
  })
  it('restricted: restriction cannot be cleared with deleteField', async () => {
    await assertFails(updateDoc(doc(as(ADMIN), 'crm_units/v-2'), { restriction: deleteField() }))
  })
})

describe('C0.1 / E0.1 client fields stay writable', () => {
  for (const who of [ADMIN, MGR, EXEC]) {
    it(`${who} can create a unit with every new client field`, async () => {
      await assertSucceeds(setDoc(doc(as(who), 'crm_units/v-13'), unit(CLIENT_FIELDS)))
    })
    it(`${who} can update every new client field`, async () => {
      await assertSucceeds(updateDoc(doc(as(who), 'crm_units/v-1'), CLIENT_FIELDS))
    })
  }
  for (const [k, v] of Object.entries(CLIENT_FIELDS)) {
    it(`${k} alone is writable by an executive`, async () => {
      await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_units/v-1'), { [k]: v }))
    })
  }
  it('roles that cannot edit units today still cannot (accounts)', async () => {
    await assertFails(updateDoc(doc(as(ACC), 'crm_units/v-1'), { villaTypeId: 't1' }))
  })
  it('ownerParty/ownerSharePct are still rejected next to the client fields', async () => {
    await assertFails(updateDoc(doc(as(ADMIN), 'crm_units/v-1'), { ...CLIENT_FIELDS, ownerParty: 'Landowner' }))
    await assertFails(updateDoc(doc(as(ADMIN), 'crm_units/v-1'), { ownerSharePct: 0 }))
  })
})

describe('crm_deals approved-discount edges', () => {
  it('editing other fields on a deal that already carries approved keys is allowed', async () => {
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_deals/d3'), { stage: 'Booking', discountRequested: 12 }))
  })
  it('re-writing an approved key with the same value is a no-op and allowed', async () => {
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_deals/d3'), { approvedDiscount: 5 }))
  })
  it('deleting an approved key is denied', async () => {
    for (const k of ['approvedDiscount', 'discountApprovedBy', 'discountApprovalId']) {
      await assertFails(updateDoc(doc(as(ADMIN), 'crm_deals/d3'), { [k]: deleteField() }))
    }
  })
  it('overwriting the deal without the approved keys is denied', async () => {
    await assertFails(setDoc(doc(as(EXEC), 'crm_deals/d3'), { execEmail: EXEC, created: new Date('2026-01-01'), stage: 'Negotiation', value: 100 }))
  })
  it('create with an approved key set to null is denied', async () => {
    await assertFails(setDoc(doc(as(EXEC), 'crm_deals/d9'), { execEmail: EXEC, created: serverTimestamp(), approvedDiscount: null }))
  })
  it('discountRequested is still writable on create and update', async () => {
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_deals/d1'), { discountRequested: 0 }))
  })
})

describe('approvals read edges', () => {
  it('a list query without filters is denied to non-admins, allowed to admin', async () => {
    await assertFails(getDocs(collection(as(MGR), 'approvals')))
    await assertFails(getDocs(collection(as(EXEC), 'approvals')))
    await assertSucceeds(getDocs(collection(as(ADMIN), 'approvals')))
  })
  it('array-contains on a role the caller does not hold is denied', async () => {
    await assertFails(getDocs(query(collection(as(MGR), 'approvals'), where('approverRoles', 'array-contains', 'accounts'))))
    await assertFails(getDocs(query(collection(as(EXEC), 'approvals'), where('approverRoles', 'array-contains', 'manager'))))
  })
  it('requestedBy == someone else is denied', async () => {
    await assertFails(getDocs(query(collection(as(EXEC), 'approvals'), where('requestedBy', '==', EXEC2))))
  })
  it('a signed-in user not on the allowlist is denied even when named as requester and approver', async () => {
    await assertFails(getDoc(doc(as(STRANGER), 'approvals/stranger')))
    await assertFails(getDoc(doc(as(STRANGER), 'approvals/mine')))
  })
  it('an unverified email is denied', async () => {
    await assertFails(getDoc(doc(ctx(EXEC, false), 'approvals/mine')))
  })
  it('a signed-out user is denied', async () => {
    await assertFails(getDoc(doc(anon(), 'approvals/mine')))
    await assertFails(getDocs(collection(anon(), 'approvals')))
  })
  it('a doc missing approverRoles denies a non-listed role (no error-allow)', async () => {
    await assertFails(getDoc(doc(as(MGR), 'approvals/noroles')))
    await assertFails(getDoc(doc(as(EXEC), 'approvals/noroles')))
  })
  it('a doc missing approverRoles still lets the named approver, the requester and admin read', async () => {
    await assertSucceeds(getDoc(doc(as(ACC), 'approvals/noroles')))
    await assertSucceeds(getDoc(doc(as(EXEC2), 'approvals/noroles')))
    await assertSucceeds(getDoc(doc(as(ADMIN), 'approvals/noroles')))
  })
  it('a doc missing both approver lists: requester and admin read, others denied', async () => {
    await assertSucceeds(getDoc(doc(as(EXEC2), 'approvals/bare')))
    await assertSucceeds(getDoc(doc(as(ADMIN), 'approvals/bare')))
    await assertFails(getDoc(doc(as(MGR), 'approvals/bare')))
    await assertFails(getDoc(doc(as(ACC), 'approvals/bare')))
  })
  it('no client deletes either', async () => {
    await assertFails(deleteDoc(doc(as(ADMIN), 'approvals/mine')))
    await assertFails(deleteDoc(doc(ctx(OWNER), 'approvals/mine')))
  })
})

describe('unit_events, price_history, cost_sheets edges', () => {
  for (const [colName, id] of [['unit_events', 'e1'], ['price_history', 'p1'], ['cost_sheets', 'v-1_v1']]) {
    it(`${colName}: list allowed to staff, denied to strangers / unverified / signed-out`, async () => {
      await assertSucceeds(getDocs(collection(as(ACC), colName)))
      await assertFails(getDocs(collection(as(STRANGER), colName)))
      await assertFails(getDoc(doc(ctx(EXEC, false), `${colName}/${id}`)))
      await assertFails(getDocs(collection(anon(), colName)))
    })
    it(`${colName}: create, update and delete denied to admin and owner`, async () => {
      await assertFails(setDoc(doc(as(ADMIN), `${colName}/new`), { x: 1 }))
      await assertFails(deleteDoc(doc(as(ADMIN), `${colName}/${id}`)))
      await assertFails(deleteDoc(doc(ctx(OWNER), `${colName}/${id}`)))
      await assertFails(setDoc(doc(ctx(OWNER), `${colName}/${id}`), { x: 1 }, { merge: true }))
    })
  }
})

describe('shared_documents/rates new keys', () => {
  const keys = {
    premiums: [{ id: 'corner', label: 'Corner', basis: 'sqft', value: 100 }],
    charges: [{ id: 'club', label: 'Club house', basis: 'fixed', value: 200000 }],
    labels: { plc: 'Preferential location' },
    costSheetTemplate: { header: 'Regal Park', footer: 'T&C apply', showGst: true },
  }
  it('admin can write premiums, charges, labels and costSheetTemplate', async () => {
    await assertSucceeds(setDoc(doc(as(ADMIN), 'shared_documents/rates'), { doc: { baseRate: 4000, ...keys } }))
    await assertSucceeds(updateDoc(doc(as(ADMIN), 'shared_documents/rates'), { 'doc.premiums': [], 'doc.costSheetTemplate': { header: 'x' } }))
  })
  it('owner can write them too', async () => {
    await assertSucceeds(updateDoc(doc(ctx('Info@Sterlitee.com'), 'shared_documents/rates'), { 'doc.labels': { plc: 'PLC' } }))
  })
  it('non-admins cannot', async () => {
    await assertFails(updateDoc(doc(as(MGR), 'shared_documents/rates'), { 'doc.charges': [] }))
    await assertFails(updateDoc(doc(as(EXEC), 'shared_documents/rates'), { 'doc.premiums': [] }))
  })
})
