import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { addDoc, collection, deleteDoc, doc, getDocs, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const PROJECT_ID = 'demo-regal-park'
const OWNER = 'info@sterlitee.com'
const ADMIN = 'boss@example.com'
const MANAGER = 'manager@example.com'
const EXEC = 'exec@example.com'
const OTHER = 'other@example.com'
const ACCOUNTS = 'acc@example.com'
const STRANGER = 'nobody@example.com'

let env
const as = (email, verified = true) => env.authenticatedContext(email, { email, email_verified: verified }).firestore()

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: PROJECT_ID, firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') } })
})
afterAll(async () => { await env?.cleanup() })
beforeEach(async () => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore()
    for (const [email, role] of [[ADMIN, 'admin'], [MANAGER, 'manager'], [EXEC, 'executive'], [OTHER, 'executive'], [ACCOUNTS, 'accounts']]) await setDoc(doc(db, `allowlist/${email}`), { role })
    await setDoc(doc(db, 'crm_deals/D1'), { customer: 'Asha', execEmail: EXEC, created: new Date('2026-01-01') })
    await setDoc(doc(db, 'crm_deals/D1/negotiations/R1'), { price: 100, discount: 0, approver: 'Boss', note: '', by: ADMIN, created: new Date('2026-01-02') })
  })
})

const round = (email, extra = {}) => ({ price: 8500000, discount: 200000, approver: 'Asha', note: 'first', by: email, created: serverTimestamp(), ...extra })
const rounds = db => collection(db, 'crm_deals/D1/negotiations')

describe('negotiation rounds: create', () => {
  it.each([ADMIN, OWNER, MANAGER, EXEC])('%s can add a round', async who => {
    await assertSucceeds(addDoc(rounds(as(who)), round(who)))
  })
  it('an executive cannot add to a deal assigned to someone else', async () => {
    await assertFails(addDoc(rounds(as(OTHER)), round(OTHER)))
  })
  it('accounts (read-only on deals) and strangers cannot add', async () => {
    await assertFails(addDoc(rounds(as(ACCOUNTS)), round(ACCOUNTS)))
    await assertFails(addDoc(rounds(as(STRANGER)), round(STRANGER)))
    await assertFails(addDoc(collection(env.unauthenticatedContext().firestore(), 'crm_deals/D1/negotiations'), round(ADMIN)))
  })
  it('the stamp must be server time and the signed-in user', async () => {
    await assertFails(addDoc(rounds(as(EXEC)), round(EXEC, { created: new Date('2020-01-01') })))
    await assertFails(addDoc(rounds(as(EXEC)), round(EXEC, { by: ADMIN })))
  })
  it('rejects a bad shape', async () => {
    const db = as(ADMIN)
    await assertFails(addDoc(rounds(db), round(ADMIN, { price: 0 })))
    await assertFails(addDoc(rounds(db), round(ADMIN, { price: '5' })))
    await assertFails(addDoc(rounds(db), round(ADMIN, { discount: -1 })))
    await assertFails(addDoc(rounds(db), round(ADMIN, { discount: 9000000 })))
    await assertFails(addDoc(rounds(db), round(ADMIN, { price: 1e11, discount: 0 })))
    await assertSucceeds(addDoc(rounds(db), round(ADMIN, { price: 99999999999, discount: 0 })))
    await assertFails(addDoc(rounds(db), round(ADMIN, { approver: '' })))
    await assertFails(addDoc(rounds(db), round(ADMIN, { note: 'x'.repeat(501) })))
    await assertFails(addDoc(rounds(db), round(ADMIN, { extra: 1 })))
  })
  it('needs an existing deal the user can read', async () => {
    await assertFails(addDoc(collection(as(ADMIN), 'crm_deals/NOPE/negotiations'), round(ADMIN)))
  })
})

describe('negotiation rounds: append-only', () => {
  it.each([ADMIN, OWNER, MANAGER, EXEC])('%s cannot update or delete a round', async who => {
    await assertFails(updateDoc(doc(as(who), 'crm_deals/D1/negotiations/R1'), { price: 1 }))
    await assertFails(deleteDoc(doc(as(who), 'crm_deals/D1/negotiations/R1')))
  })
  it('a round cannot be overwritten by id', async () => {
    await assertFails(setDoc(doc(as(ADMIN), 'crm_deals/D1/negotiations/R1'), round(ADMIN)))
  })
})

describe('negotiation rounds: read', () => {
  it('staff who can read the deal can list the rounds', async () => {
    for (const who of [ADMIN, OWNER, MANAGER, EXEC, ACCOUNTS]) await assertSucceeds(getDocs(rounds(as(who))))
  })
  it('another executive, strangers and signed-out users cannot', async () => {
    await assertFails(getDocs(rounds(as(OTHER))))
    await assertFails(getDocs(rounds(as(STRANGER))))
    await assertFails(getDocs(collection(env.unauthenticatedContext().firestore(), 'crm_deals/D1/negotiations')))
  })
})
