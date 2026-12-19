import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { addDoc, collection, doc, serverTimestamp, setDoc } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

// OA2.9 edge cases for crm_deals/{id}/negotiations.
const ADMIN = 'boss@example.com'
const MANAGER = 'manager@example.com'
const EXEC = 'exec@example.com'

let env
const as = (email, verified = true) => env.authenticatedContext(email, { email, email_verified: verified }).firestore()

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park', firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') } })
})
afterAll(async () => { await env?.cleanup() })
beforeEach(async () => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore()
    for (const [email, role] of [[ADMIN, 'admin'], [MANAGER, 'manager'], [EXEC, 'executive']]) await setDoc(doc(db, `allowlist/${email}`), { role })
    await setDoc(doc(db, 'crm_deals/D1'), { customer: 'Asha', execEmail: EXEC, created: new Date('2026-01-01') })
  })
})

const round = (email, extra = {}) => ({ price: 8500000, discount: 200000, approver: 'Asha', note: 'first', by: email, created: serverTimestamp(), ...extra })
const rounds = db => collection(db, 'crm_deals/D1/negotiations')

describe('negotiation rounds: shape edges', () => {
  it('discount equal to the price and a zero discount are allowed', async () => {
    await assertSucceeds(addDoc(rounds(as(ADMIN)), round(ADMIN, { price: 100, discount: 100 })))
    await assertSucceeds(addDoc(rounds(as(ADMIN)), round(ADMIN, { discount: 0 })))
  })
  it('the note may be left out but not null or a number', async () => {
    const { note: _note, ...noNote } = round(ADMIN)
    await assertSucceeds(addDoc(rounds(as(ADMIN)), noNote))
    await assertFails(addDoc(rounds(as(ADMIN)), round(ADMIN, { note: null })))
    await assertFails(addDoc(rounds(as(ADMIN)), round(ADMIN, { note: 5 })))
  })
  it('the discount cannot be left out', async () => {
    const { discount: _discount, ...noDiscount } = round(ADMIN)
    await assertFails(addDoc(rounds(as(ADMIN)), noDiscount))
  })
  it('approver and note limits, both sides', async () => {
    await assertSucceeds(addDoc(rounds(as(ADMIN)), round(ADMIN, { approver: 'a'.repeat(80), note: 'n'.repeat(500) })))
    await assertFails(addDoc(rounds(as(ADMIN)), round(ADMIN, { approver: 'a'.repeat(81) })))
  })
  it('a price at or above the 1e11 cap is rejected', async () => {
    await assertFails(addDoc(rounds(as(ADMIN)), round(ADMIN, { price: 1e15, discount: 0 })))
  })
  it('NaN prices and discounts are rejected', async () => {
    await assertFails(addDoc(rounds(as(ADMIN)), round(ADMIN, { price: Number.NaN })))
    await assertFails(addDoc(rounds(as(ADMIN)), round(ADMIN, { discount: Number.NaN })))
  })
  it('an Infinity price is rejected', async () => {
    await assertFails(addDoc(rounds(as(ADMIN)), round(ADMIN, { price: Number.POSITIVE_INFINITY, discount: 0 })))
  })
  it('a missing price or a null approver is rejected', async () => {
    const { price: _price, ...noPrice } = round(ADMIN)
    await assertFails(addDoc(rounds(as(ADMIN)), noPrice))
    await assertFails(addDoc(rounds(as(ADMIN)), round(ADMIN, { approver: null })))
  })
})

describe('negotiation rounds: who and when edges', () => {
  it('by must match the signed-in email exactly (lower case)', async () => {
    await assertFails(addDoc(rounds(as(EXEC)), round('EXEC@example.com')))
  })
  it('an unverified admin cannot add', async () => {
    await assertFails(addDoc(rounds(as(ADMIN, false)), round(ADMIN)))
  })
  it('a client-chosen id works for a new round but not a second write to it', async () => {
    await assertSucceeds(setDoc(doc(as(EXEC), 'crm_deals/D1/negotiations/mine'), round(EXEC)))
    await assertFails(setDoc(doc(as(EXEC), 'crm_deals/D1/negotiations/mine'), round(EXEC, { price: 1, discount: 0 })))
  })
  it('a manager the admin removed from CRM reads cannot add', async () => {
    await env.withSecurityRulesDisabled(async context => {
      await setDoc(doc(context.firestore(), 'shared_documents/crm_settings'), { doc: { permissions: { crmReadRoles: ['admin', 'executive'] } } })
    })
    await assertFails(addDoc(rounds(as(MANAGER)), round(MANAGER)))
  })
  it('an executive who is not own-records-only can add on any deal', async () => {
    await env.withSecurityRulesDisabled(async context => {
      const db = context.firestore()
      await setDoc(doc(db, 'shared_documents/crm_settings'), { doc: { permissions: { ownOnlyRoles: [] } } })
      await setDoc(doc(db, 'crm_deals/D2'), { customer: 'Ravi', execEmail: 'someone@example.com', created: new Date('2026-01-01') })
    })
    await assertSucceeds(addDoc(collection(as(EXEC), 'crm_deals/D2/negotiations'), round(EXEC)))
  })
})
