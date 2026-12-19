import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { doc, getDoc, setDoc } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const ADMIN = 'boss@example.com'
const MANAGER = 'manager@example.com'
let env
const as = email => env.authenticatedContext(email, { email, email_verified: true }).firestore()

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park', firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') } })
})
afterAll(async () => { await env?.cleanup() })
beforeEach(async () => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), `allowlist/${ADMIN}`), { role: 'admin' })
    await setDoc(doc(context.firestore(), `allowlist/${MANAGER}`), { role: 'manager' })
  })
})

describe('saved lead-import column mapping', () => {
  it('only admin writes it; listed staff may read it', async () => {
    await assertSucceeds(setDoc(doc(as(ADMIN), 'shared_documents/lead_import'), { mapping: { phone: 'phone' } }))
    await assertFails(setDoc(doc(as(MANAGER), 'shared_documents/lead_import'), { mapping: { phone: 'name' } }))
    await assertSucceeds(getDoc(doc(as(MANAGER), 'shared_documents/lead_import')))
  })
})
