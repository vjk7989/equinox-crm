import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { deleteDoc, doc, getDoc, setDoc } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

// OA2.12 edge cases: the saved import mapping in shared_documents/lead_import is admin-written.
const OWNER = 'info@sterlitee.com'
const ADMIN = 'boss@example.com'
const MANAGER = 'manager@example.com'
const EXEC = 'exec@example.com'

let env
const as = (email, verified = true) => env.authenticatedContext(email, { email, email_verified: verified }).firestore()
const mappingDoc = db => doc(db, 'shared_documents/lead_import')

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park', firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') } })
})
afterAll(async () => { await env?.cleanup() })
beforeEach(async () => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore()
    for (const [email, role] of [[ADMIN, 'admin'], [MANAGER, 'manager'], [EXEC, 'executive']]) await setDoc(doc(db, `allowlist/${email}`), { role })
    await setDoc(mappingDoc(db), { mapping: { mobile: 'phone' }, updatedAt: 1 })
  })
})

describe('lead_import mapping doc', () => {
  it('the owner can save it', async () => {
    await assertSucceeds(setDoc(mappingDoc(as(OWNER)), { mapping: { a: 'name' }, updatedAt: 2 }))
  })
  it('an unverified admin cannot save it', async () => {
    await assertFails(setDoc(mappingDoc(as(ADMIN, false)), { mapping: {}, updatedAt: 2 }))
  })
  it('a manager cannot overwrite or delete it', async () => {
    await assertFails(setDoc(mappingDoc(as(MANAGER)), { mapping: {}, updatedAt: 2 }))
    await assertFails(deleteDoc(mappingDoc(as(MANAGER))))
  })
  it('an executive cannot write it but can read it; signed-out users cannot read it', async () => {
    await assertFails(setDoc(mappingDoc(as(EXEC)), { mapping: {}, updatedAt: 2 }, { merge: true }))
    await assertSucceeds(getDoc(mappingDoc(as(EXEC))))
    await assertFails(getDoc(mappingDoc(env.unauthenticatedContext().firestore())))
  })
})
