import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { collection, doc, getDoc, getDocs, query, serverTimestamp, setDoc, updateDoc, where } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

// Phase 3 rules: villa hold/restriction/owner fields, approved-discount fields, approvals and the server-written collections.
const RULES = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8')
const OWNER = 'info@sterlitee.com'
const ADMIN = 'boss@example.com'
const MGR = 'manager@example.com'
const EXEC = 'exec@example.com'
const EXEC2 = 'exec2@example.com'
const ACC = 'accounts@example.com'
const HOUR = 3600 * 1000

let env
const as = email => env.authenticatedContext(email, { email, email_verified: true }).firestore()
const seed = fn => env.withSecurityRulesDisabled(async ctx => fn(ctx.firestore()))
const unit = (extra = {}) => ({ unitNo: 'V-13', plotArea: 150, status: 'Available', created: serverTimestamp(), execEmail: '', ...extra })

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park-p3', firestore: { rules: RULES } })
})
afterAll(async () => { await env?.cleanup() })
beforeEach(async () => {
  await env.clearFirestore()
  await seed(async db => {
    await setDoc(doc(db, `allowlist/${ADMIN}`), { role: 'admin' })
    for (const [email, role] of [[MGR, 'manager'], [EXEC, 'executive'], [EXEC2, 'executive'], [ACC, 'accounts']]) await setDoc(doc(db, `allowlist/${email}`), { role })
    const base = { unitNo: 'V-1', plotArea: 100, created: new Date('2026-01-01') }
    await setDoc(doc(db, 'crm_units/v-1'), { ...base, status: 'Available' })
    await setDoc(doc(db, 'crm_units/v-2'), { ...base, unitNo: 'V-2', status: 'Available', restriction: { typeId: 'legal', reason: 'x', by: ADMIN, at: 1 } })
    await setDoc(doc(db, 'crm_units/v-3'), { ...base, unitNo: 'V-3', status: 'Hold', block: { by: EXEC2, byName: 'E2', at: 1, until: Date.now() + HOUR, extensions: 0 } })
    await setDoc(doc(db, 'crm_units/v-4'), { ...base, unitNo: 'V-4', status: 'Hold', block: { by: EXEC2, byName: 'E2', at: 1, until: Date.now() - HOUR, extensions: 0 } })
    await setDoc(doc(db, 'crm_units/v-5'), { ...base, unitNo: 'V-5', status: 'Hold', block: { by: EXEC, byName: 'E', at: 1, until: Date.now() + HOUR, extensions: 0 } })
    await setDoc(doc(db, 'crm_units/v-6'), { ...base, unitNo: 'V-6', status: 'Available', restriction: null })
    await setDoc(doc(db, 'crm_deals/d1'), { execEmail: EXEC, created: new Date('2026-01-01'), stage: 'Negotiation', value: 100 })
    await setDoc(doc(db, 'approvals/mine'), { type: 'discount', subjectId: 'd1', amount: 5, requestedBy: EXEC, approverEmails: [], approverRoles: ['manager'], status: 'pending', steps: [], log: [] })
    await setDoc(doc(db, 'approvals/named'), { type: 'discount', subjectId: 'd1', amount: 5, requestedBy: EXEC2, approverEmails: [ACC], approverRoles: [], status: 'pending', steps: [], log: [] })
    await setDoc(doc(db, 'unit_events/e1'), { unitId: 'v-1', kind: 'block', by: EXEC, at: 1 })
    await setDoc(doc(db, 'price_history/p1'), { scope: 'project', field: 'rate' })
    await setDoc(doc(db, 'cost_sheets/v-1_v1'), { unitId: 'v-1', version: 1 })
  })
})

describe('crm_leads rules are untouched', () => {
  it('the crm_leads match block is byte-identical to the reviewed block (updated 20 Dec: imported leads without config stay editable)', () => {
    const start = RULES.indexOf('    match /crm_leads/{id} {')
    const block = RULES.slice(start, RULES.indexOf('\n    }\n', start) + 7)
    expect(createHash('sha256').update(block).digest('hex')).toBe('0456d62ae2ad896b1c456474036334b70fca469cb4ff9d01938c68c5af04d325')
  })
})

describe('crm_units server-only fields', () => {
  it('create cannot set block, restriction, ownerParty or ownerSharePct', async () => {
    await assertSucceeds(setDoc(doc(as(MGR), 'crm_units/v-13'), unit({ villaTypeId: 't1', agreementStatus: 'Signed' })))
    for (const extra of [{ block: { by: MGR, until: 1 } }, { restriction: null }, { ownerParty: 'Developer' }, { ownerSharePct: 10 }]) {
      await assertFails(setDoc(doc(as(MGR), 'crm_units/v-13'), unit(extra)))
    }
  })
  it('update cannot add, change or remove them, but other fields still save', async () => {
    await assertSucceeds(updateDoc(doc(as(MGR), 'crm_units/v-1'), { villaTypeId: 't1', baseRateOverride: { basis: 'sqft', value: 5000 } }))
    for (const patch of [{ block: { by: MGR, until: 1 } }, { restriction: { typeId: 'x' } }, { ownerParty: 'Landowner' }, { ownerSharePct: 50 }]) {
      await assertFails(updateDoc(doc(as(ADMIN), 'crm_units/v-1'), patch))
    }
    await assertFails(updateDoc(doc(as(ADMIN), 'crm_units/v-2'), { restriction: null }))
    await assertSucceeds(updateDoc(doc(as(MGR), 'crm_units/v-2'), { plotArea: 120 }))
  })
})

describe('crm_units status changes', () => {
  it('allowed on a free villa', async () => {
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_units/v-1'), { status: 'Hold' }))
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_units/v-6'), { status: 'Hold' }))
  })
  it('denied while restricted', async () => {
    await assertFails(updateDoc(doc(as(ADMIN), 'crm_units/v-2'), { status: 'Hold' }))
  })
  it('denied while held by someone else, allowed for the holder or after the hold lapses', async () => {
    await assertFails(updateDoc(doc(as(EXEC), 'crm_units/v-3'), { status: 'Available' }))
    await assertSucceeds(updateDoc(doc(as(EXEC2), 'crm_units/v-3'), { status: 'Available' }))
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_units/v-4'), { status: 'Available' }))
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_units/v-5'), { status: 'Available' }))
  })
})

describe('crm_deals approved-discount fields', () => {
  it('client cannot create or update them, other fields still save', async () => {
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_deals/d1'), { discountRequested: 500, stage: 'Booking' }))
    for (const patch of [{ approvedDiscount: 500 }, { discountApprovedBy: EXEC }, { discountApprovalId: 'a1' }]) {
      await assertFails(updateDoc(doc(as(ADMIN), 'crm_deals/d1'), patch))
      await assertFails(setDoc(doc(as(EXEC), 'crm_deals/d2'), { execEmail: EXEC, created: serverTimestamp(), ...patch }))
    }
    await assertSucceeds(setDoc(doc(as(EXEC), 'crm_deals/d2'), { execEmail: EXEC, created: serverTimestamp(), discountRequested: 1 }))
  })
})

describe('approvals', () => {
  it('requester, listed approver email, approver role and admin read; others do not', async () => {
    await assertSucceeds(getDoc(doc(as(EXEC), 'approvals/mine')))
    await assertSucceeds(getDoc(doc(as(MGR), 'approvals/mine')))
    await assertSucceeds(getDoc(doc(as(ADMIN), 'approvals/mine')))
    await assertSucceeds(getDoc(doc(as(OWNER), 'approvals/mine')))
    await assertFails(getDoc(doc(as(EXEC2), 'approvals/mine')))
    await assertFails(getDoc(doc(as(ACC), 'approvals/mine')))
    await assertSucceeds(getDoc(doc(as(ACC), 'approvals/named')))
    await assertFails(getDoc(doc(as(MGR), 'approvals/named')))
  })
  it('the three inbox queries are allowed; an unfiltered list is not', async () => {
    const col = collection(as(MGR), 'approvals')
    await assertSucceeds(getDocs(query(col, where('approverRoles', 'array-contains', 'manager'))))
    await assertSucceeds(getDocs(query(collection(as(ACC), 'approvals'), where('approverEmails', 'array-contains', ACC))))
    await assertSucceeds(getDocs(query(collection(as(EXEC), 'approvals'), where('requestedBy', '==', EXEC))))
    await assertFails(getDocs(col))
  })
  it('nobody writes from the client, not even admin', async () => {
    await assertFails(setDoc(doc(as(ADMIN), 'approvals/x'), { requestedBy: ADMIN }))
    await assertFails(updateDoc(doc(as(ADMIN), 'approvals/mine'), { status: 'approved' }))
    await assertFails(updateDoc(doc(as(OWNER), 'approvals/mine'), { status: 'approved' }))
  })
})

describe('server-written collections', () => {
  it.each(['unit_events/e1', 'price_history/p1', 'cost_sheets/v-1_v1'])('%s: staff read, nobody writes', async path => {
    await assertSucceeds(getDoc(doc(as(EXEC), path)))
    await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), path)))
    await assertFails(setDoc(doc(as(ADMIN), path), { x: 1 }))
    await assertFails(updateDoc(doc(as(OWNER), path), { x: 1 }))
  })
})
