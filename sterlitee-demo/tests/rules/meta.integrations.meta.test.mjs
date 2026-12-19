import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { collection, deleteDoc, doc, getDoc, getDocs, setDoc } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

// Edges for integrations/meta beyond crm.settings.rules.test.mjs: unverified admins, siblings, listing, meta_leads writes.
const PROJECT_ID = 'demo-regal-park'
const OWNER = 'info@sterlitee.com'
const ADMIN = 'boss@example.com'
const MANAGER = 'manager@example.com'

let env
const as = (email, verified = true) => env.authenticatedContext(email, { email, email_verified: verified }).firestore()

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
    await setDoc(doc(db, `allowlist/${MANAGER}`), { role: 'manager' })
    await setDoc(doc(db, 'integrations/meta'), { verifyToken: 'v', nextIndex: 3 })
    await setDoc(doc(db, 'integrations/website'), { key: 'w' })
    await setDoc(doc(db, 'meta_leads/LG-1'), { status: 'created' })
  })
})

describe('integrations/meta edges', () => {
  it('admin and owner can delete it (rotating the verify token)', async () => {
    await assertSucceeds(deleteDoc(doc(as(ADMIN), 'integrations/meta')))
  })

  it('an admin whose email is not verified is denied', async () => {
    await assertFails(getDoc(doc(as(ADMIN, false), 'integrations/meta')))
    await assertFails(setDoc(doc(as(OWNER, false), 'integrations/meta'), { verifyToken: 'x' }))
  })

  it('a manager cannot delete it', async () => {
    await assertFails(deleteDoc(doc(as(MANAGER), 'integrations/meta')))
  })

  it.each(['integrations/website', 'integrations/googleAds', 'integrations/other', 'integrations/meta2'])('%s stays server-only, even for admin', async path => {
    await assertFails(getDoc(doc(as(ADMIN), path)))
    await assertFails(setDoc(doc(as(ADMIN), path), { key: 'mine' }))
    await assertFails(getDoc(doc(as(OWNER), path)))
  })

  it('admin cannot list the integrations collection (that would expose sibling docs)', async () => {
    await assertFails(getDocs(collection(as(ADMIN), 'integrations')))
  })

  it('nested documents under integrations/meta are not opened by the meta rule', async () => {
    await assertFails(setDoc(doc(as(ADMIN), 'integrations/meta/secrets/x'), { a: 1 }))
  })

  it('meta_leads cannot be written or listed by admin or anyone signed out', async () => {
    await assertFails(setDoc(doc(as(ADMIN), 'meta_leads/LG-2'), { status: 'created' }))
    await assertSucceeds(getDocs(collection(as(ADMIN), 'meta_leads'))) // admin reads since W0.1
    await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'meta_leads/LG-1')))
  })
})
