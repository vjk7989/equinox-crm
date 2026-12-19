import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { doc, getDoc, setDoc } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const OWNER = 'info@sterlitee.com'
const ADMIN = 'boss@example.com'
const MKT = 'mkt@example.com'
const EXEC = 'exec@example.com'
const PATHS = ['meta_alerts/a', 'meta_audit/a', 'meta_changes/a', 'meta_builds/a']

let env
const as = email => env.authenticatedContext(email, { email, email_verified: true }).firestore()

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park', firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') } })
})
afterAll(async () => { await env?.cleanup() })

beforeEach(async () => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore()
    await setDoc(doc(db, `allowlist/${ADMIN}`), { role: 'admin' })
    await setDoc(doc(db, `allowlist/${MKT}`), { role: 'manager' })
    await setDoc(doc(db, `allowlist/${EXEC}`), { role: 'executive' })
    await setDoc(doc(db, 'shared_documents/crm_settings'), { doc: { permissions: { marketingRoles: ['manager'] } } })
    for (const path of PATHS) await setDoc(doc(db, path), { x: 1 })
  })
})

describe('meta management collections', () => {
  for (const path of PATHS) {
    it(`${path}: admin, owner and marketing roles read; others do not`, async () => {
      await assertSucceeds(getDoc(doc(as(ADMIN), path)))
      await assertSucceeds(getDoc(doc(as(OWNER), path)))
      await assertSucceeds(getDoc(doc(as(MKT), path)))
      await assertFails(getDoc(doc(as(EXEC), path)))
    })
    it(`${path}: nobody writes from the browser`, async () => {
      for (const email of [ADMIN, OWNER, MKT, EXEC]) await assertFails(setDoc(doc(as(email), path), { x: 2 }))
    })
  }
})
