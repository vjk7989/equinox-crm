import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { collection, deleteDoc, doc, getDoc, getDocs, setDoc } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const PROJECT_ID = 'demo-regal-park'
const OWNER = 'info@sterlitee.com'
const ADMIN = 'boss@example.com'
const MANAGER = 'manager@example.com'
const EXEC = 'exec@example.com'
const OTHER = 'other@example.com'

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
    await setDoc(doc(db, `allowlist/${ADMIN}`), { role: 'admin' })
    await setDoc(doc(db, `allowlist/${MANAGER}`), { role: 'manager' })
    await setDoc(doc(db, `allowlist/${EXEC}`), { role: 'executive' })
    await setDoc(doc(db, `allowlist/${OTHER}`), { role: 'executive' })
    await setDoc(doc(db, 'integrations/mcube'), { webhookKey: 'k', nextIndex: 1 })
    await setDoc(doc(db, 'crm_calls/MC-1'), { execEmail: EXEC, status: 'completed' })
  })
})

describe('integrations/mcube', () => {
  it('admin and owner read and write it', async () => {
    await assertSucceeds(getDoc(doc(as(ADMIN), 'integrations/mcube')))
    await assertSucceeds(setDoc(doc(as(OWNER), 'integrations/mcube'), { webhookKey: 'n' }, { merge: true }))
  })
  it('manager, executive, unverified admin and signed-out users are denied', async () => {
    for (const db of [as(MANAGER), as(EXEC), as(ADMIN, false), env.unauthenticatedContext().firestore()]) {
      await assertFails(getDoc(doc(db, 'integrations/mcube')))
      await assertFails(setDoc(doc(db, 'integrations/mcube'), { webhookKey: 'mine' }))
    }
  })
})

describe('crm_calls', () => {
  it('admin and manager read any call; the handling executive reads their own', async () => {
    await assertSucceeds(getDoc(doc(as(ADMIN), 'crm_calls/MC-1')))
    await assertSucceeds(getDoc(doc(as(MANAGER), 'crm_calls/MC-1')))
    await assertSucceeds(getDoc(doc(as(EXEC), 'crm_calls/MC-1')))
  })
  it('another executive, an unverified user and signed-out users cannot read it', async () => {
    await assertFails(getDoc(doc(as(OTHER), 'crm_calls/MC-1')))
    await assertFails(getDoc(doc(as(EXEC, false), 'crm_calls/MC-1')))
    await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'crm_calls/MC-1')))
  })
  it('an executive can list only their own calls', async () => {
    await assertFails(getDocs(collection(as(EXEC), 'crm_calls')))
  })
  it('nobody writes from the client, not even admin or the owner', async () => {
    for (const email of [ADMIN, OWNER, MANAGER, EXEC]) {
      await assertFails(setDoc(doc(as(email), 'crm_calls/MC-2'), { execEmail: email }))
      await assertFails(setDoc(doc(as(email), 'crm_calls/MC-1'), { status: 'x' }, { merge: true }))
      await assertFails(deleteDoc(doc(as(email), 'crm_calls/MC-1')))
    }
  })
})
