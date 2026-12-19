import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { deleteField, doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

// Dev B edge cases: score fields are server-only; pin and reassignment reason belong to bulk-assign roles.
const ADMIN = 'boss@example.com'
const MANAGER = 'manager@example.com'
const EXEC = 'exec@example.com'
const ACCOUNTS = 'acc@example.com'

let env
const as = (email, verified = true) => env.authenticatedContext(email, { email, email_verified: verified }).firestore()
const settings = permissions => env.withSecurityRulesDisabled(async context => {
  await setDoc(doc(context.firestore(), 'shared_documents/crm_settings'), { doc: { permissions } })
})

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park', firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') } })
})
afterAll(async () => { await env?.cleanup() })
beforeEach(async () => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore()
    for (const [email, role] of [[ADMIN, 'admin'], [MANAGER, 'manager'], [EXEC, 'executive'], [ACCOUNTS, 'accounts']]) await setDoc(doc(db, `allowlist/${email}`), { role })
    await setDoc(doc(db, 'crm_leads/L1'), { config: '3BHK', exec: 'E', execEmail: EXEC, phone: '9876543210', created: new Date('2026-01-01'), score: 40, scoreBand: 'warm', scoreBandPin: 'hot' })
  })
})

const lead = (extra = {}) => ({ config: '3BHK', exec: 'E', execEmail: EXEC, phone: '9876543210', created: serverTimestamp(), ...extra })
const l1 = who => doc(as(who), 'crm_leads/L1')

describe('score fields cannot be client-written', () => {
  it('admin cannot remove a score or band', async () => {
    await assertFails(updateDoc(l1(ADMIN), { score: deleteField() }))
    await assertFails(updateDoc(l1(ADMIN), { scoreBand: deleteField() }))
  })
  it('a full overwrite that drops the score is rejected', async () => {
    await assertFails(setDoc(l1(ADMIN), { config: '3BHK', exec: 'E', execEmail: EXEC, phone: '9876543210', created: new Date('2026-01-01') }))
  })
  it('a score of a different type is rejected', async () => {
    await assertFails(updateDoc(l1(ADMIN), { score: '40' }))
  })
  it('a merge-write that repeats the same score is not a change, so it passes', async () => {
    await assertSucceeds(setDoc(l1(MANAGER), { score: 40, city: 'Hosur' }, { merge: true }))
  })
})

describe('pin and reason: who may write them', () => {
  it('an executive cannot pin, clear a pin, or create with a pin', async () => {
    await assertFails(updateDoc(l1(EXEC), { scoreBandPin: 'cold' }))
    await assertFails(updateDoc(l1(EXEC), { scoreBandPin: deleteField() }))
    await assertFails(setDoc(doc(as(EXEC), 'crm_leads/N1'), lead({ scoreBandPin: 'hot' })))
  })
  it('a manager can clear a pin and admin can create a lead with one', async () => {
    await assertSucceeds(updateDoc(l1(MANAGER), { scoreBandPin: deleteField() }))
    await assertSucceeds(setDoc(doc(as(ADMIN), 'crm_leads/N2'), lead({ scoreBandPin: 'hot', reassignReason: 'import' })))
  })
  it('accounts and unverified managers cannot pin', async () => {
    await assertFails(updateDoc(l1(ACCOUNTS), { scoreBandPin: 'cold' }))
    await assertFails(updateDoc(doc(as(MANAGER, false), 'crm_leads/L1'), { scoreBandPin: 'cold' }))
  })
  it('a manager made own-records-only by the admin cannot pin', async () => {
    await settings({ ownOnlyRoles: ['executive', 'manager'] })
    await assertFails(updateDoc(l1(MANAGER), { scoreBandPin: 'cold' }))
  })
  it('an executive no longer own-records-only can pin', async () => {
    await settings({ ownOnlyRoles: [] })
    await assertSucceeds(updateDoc(l1(EXEC), { scoreBandPin: 'cold' }))
  })
  it('a manager who cannot read the lead cannot pin it', async () => {
    await settings({ crmReadRoles: ['admin', 'executive'] })
    await assertFails(updateDoc(l1(MANAGER), { scoreBandPin: 'cold' }))
  })
  it('an executive editing their own lead without pin or reason still works', async () => {
    await assertSucceeds(updateDoc(l1(EXEC), { city: 'Hosur' }))
  })
})
