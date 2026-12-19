import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { deleteDoc, doc, getDoc, setDoc, updateDoc } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const PROJECT_ID = 'demo-regal-park'
const OWNER = 'info@sterlitee.com'
const ADMIN = 'boss@example.com'
const STRANGER = 'stranger@example.com'
const ROLES = [['manager', 'manager@example.com'], ['executive', 'exec@example.com'], ['hr', 'hr@example.com'], ['accounts', 'accounts@example.com']]
const PATH = 'shared_documents/crm_settings'

let env
const as = email => env.authenticatedContext(email, { email, email_verified: true }).firestore()

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') },
  })
})

afterAll(async () => {
  await env?.cleanup()
})

beforeEach(async () => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore()
    await setDoc(doc(db, `allowlist/${ADMIN}`), { role: 'admin' })
    for (const [role, email] of ROLES) await setDoc(doc(db, `allowlist/${email}`), { role })
    await setDoc(doc(db, PATH), { doc: { version: 1, googleAds: { enabled: true } } })
    await setDoc(doc(db, 'integrations/googleAds'), { key: 'test-key', assignees: ['Ravi'] })
  })
})

describe('shared_documents/crm_settings', () => {
  it.each([['admin', ADMIN], ['owner', OWNER], ...ROLES])('%s (listed) reads', async (_label, email) => {
    await assertSucceeds(getDoc(doc(as(email), PATH)))
  })

  it('unlisted and signed-out users cannot read', async () => {
    await assertFails(getDoc(doc(as(STRANGER), PATH)))
    await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), PATH)))
  })

  it.each([['admin', ADMIN], ['owner', OWNER]])('%s writes (set, update, delete)', async (_label, email) => {
    await assertSucceeds(setDoc(doc(as(email), PATH), { doc: { version: 2 } }))
    await assertSucceeds(updateDoc(doc(as(email), PATH), { 'doc.version': 3 }))
    await assertSucceeds(deleteDoc(doc(as(email), PATH)))
  })

  it('mixed-case admin email still writes', async () => {
    await assertSucceeds(updateDoc(doc(as('Boss@Example.com'), PATH), { 'doc.version': 4 }))
  })

  it.each([...ROLES, ['unlisted', STRANGER]])('%s cannot write', async (_label, email) => {
    await assertFails(setDoc(doc(as(email), PATH), { doc: { version: 9 } }))
    await assertFails(updateDoc(doc(as(email), PATH), { 'doc.googleAds.enabled': false }))
    await assertFails(deleteDoc(doc(as(email), PATH)))
  })

  it('a non-admin cannot create it when missing either', async () => {
    await env.withSecurityRulesDisabled(context => deleteDoc(doc(context.firestore(), PATH)))
    await assertFails(setDoc(doc(as('manager@example.com'), PATH), { doc: { version: 1 } }))
  })
})

describe('integrations/googleAds stays server-only', () => {
  it.each([['admin', ADMIN], ['owner', OWNER], ...ROLES])('%s cannot read or write it', async (_label, email) => {
    await assertFails(getDoc(doc(as(email), 'integrations/googleAds')))
    await assertFails(setDoc(doc(as(email), 'integrations/googleAds'), { key: 'mine' }))
  })
})

describe('integrations/meta (verify token) is admin-only', () => {
  it.each([['admin', ADMIN], ['owner', OWNER]])('%s reads and writes it', async (_label, email) => {
    await assertSucceeds(setDoc(doc(as(email), 'integrations/meta'), { verifyToken: 'abc' }, { merge: true }))
    await assertSucceeds(getDoc(doc(as(email), 'integrations/meta')))
  })

  it.each([...ROLES, ['unlisted', STRANGER]])('%s cannot read or write it', async (_label, email) => {
    await assertFails(getDoc(doc(as(email), 'integrations/meta')))
    await assertFails(setDoc(doc(as(email), 'integrations/meta'), { verifyToken: 'mine' }))
  })

  it('signed-out users cannot read it, and meta_leads is not client-writable', async () => {
    await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'integrations/meta')))
    await assertFails(setDoc(doc(as(ADMIN), 'meta_leads/LG-1'), { status: 'x' }))
  })
})
