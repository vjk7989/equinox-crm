import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { addDoc, collection, deleteDoc, doc, getDoc, getDocs, limit, orderBy, query, setDoc, updateDoc } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const OWNER = 'info@sterlitee.com'
const ADMIN = 'boss@example.com'
const MKT = 'mkt@example.com'
const EXEC = 'exec@example.com'
const DESK = 'desk@example.com'
const HR = 'hr@example.com'
const ODD = 'odd@example.com'
const NOROLE = 'norole@example.com'
const CASED = 'cased@example.com'
const STRANGER = 'stranger@example.com'
const COLLECTIONS = ['meta_alerts', 'meta_audit', 'meta_changes', 'meta_builds']

let env
const as = (email, verified = true) => env.authenticatedContext(email, { email, email_verified: verified }).firestore()
const anon = () => env.unauthenticatedContext().firestore()
const seed = fn => env.withSecurityRulesDisabled(async context => fn(context.firestore()))

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park', firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') } })
})
afterAll(async () => { await env?.cleanup() })

beforeEach(async () => {
  await env.clearFirestore()
  await seed(async db => {
    await setDoc(doc(db, `allowlist/${ADMIN}`), { role: 'admin' })
    await setDoc(doc(db, `allowlist/${MKT}`), { role: 'manager' })
    await setDoc(doc(db, `allowlist/${EXEC}`), { role: 'executive' })
    await setDoc(doc(db, `allowlist/${DESK}`), { role: 'gre-desk' })
    await setDoc(doc(db, `allowlist/${HR}`), { role: 'hr' })
    await setDoc(doc(db, `allowlist/${ODD}`), { role: 'wizard' })
    await setDoc(doc(db, `allowlist/${NOROLE}`), {})
    await setDoc(doc(db, `allowlist/${CASED}`), { role: 'Manager' })
    await setDoc(doc(db, 'shared_documents/crm_settings'), { doc: { permissions: { marketingRoles: ['manager'] } } })
    for (const name of COLLECTIONS) {
      await setDoc(doc(db, `${name}/a`), { at: '2026-12-19T10:00:00.000Z' })
      await setDoc(doc(db, `${name}/b`), { at: '2026-12-19T11:00:00.000Z' })
    }
  })
})

describe('meta management collections: read matrix', () => {
  for (const name of COLLECTIONS) {
    const path = `${name}/a`
    it(`${name}: admin, owner and marketing read`, async () => {
      for (const email of [ADMIN, OWNER, MKT]) await assertSucceeds(getDoc(doc(as(email), path)))
    })
    it(`${name}: executive, gre-desk, hr, unknown role, no role, stranger and unauthenticated do not`, async () => {
      for (const email of [EXEC, DESK, HR, ODD, NOROLE, STRANGER]) await assertFails(getDoc(doc(as(email), path)))
      await assertFails(getDoc(doc(anon(), path)))
    })
    it(`${name}: list without a limit works for marketing and admin, not for executive or anon`, async () => {
      await assertSucceeds(getDocs(collection(as(MKT), name)))
      await assertSucceeds(getDocs(query(collection(as(MKT), name), orderBy('at', 'desc'))))
      await assertSucceeds(getDocs(query(collection(as(ADMIN), name), orderBy('at', 'desc'), limit(100))))
      await assertFails(getDocs(collection(as(EXEC), name)))
      await assertFails(getDocs(collection(anon(), name)))
    })
  }
})

describe('meta management collections: nobody writes', () => {
  for (const name of COLLECTIONS) {
    it(`${name}: create, update, delete and addDoc refused for every role, admin and owner included`, async () => {
      for (const email of [ADMIN, OWNER, MKT, EXEC, DESK, HR, ODD]) {
        const db = as(email)
        await assertFails(setDoc(doc(db, `${name}/new`), { x: 1 }))
        await assertFails(addDoc(collection(db, name), { x: 1 }))
        await assertFails(updateDoc(doc(db, `${name}/a`), { x: 2 }))
        await assertFails(setDoc(doc(db, `${name}/a`), { x: 2 }, { merge: true }))
        await assertFails(deleteDoc(doc(db, `${name}/a`)))
      }
      await assertFails(setDoc(doc(anon(), `${name}/new`), { x: 1 }))
      await assertFails(deleteDoc(doc(anon(), `${name}/a`)))
    })
  }
})

describe('marketing() edges', () => {
  const path = 'meta_alerts/a'
  it('role match is case-sensitive: "Manager" is not "manager" (server mayRunAdSync is exact-match too)', async () => {
    await assertFails(getDoc(doc(as(CASED), path)))
  })
  it('token email case is ignored: MKT@Example.com reads', async () => {
    await assertSucceeds(getDoc(doc(as('MKT@Example.com'), path)))
  })
  it('unverified email is denied, admin and owner included', async () => {
    for (const email of [MKT, ADMIN, OWNER]) await assertFails(getDoc(doc(as(email, false), path)))
  })
  it('a deactivated user (allowlist doc deleted) loses read at once', async () => {
    await assertSucceeds(getDoc(doc(as(MKT), path)))
    await seed(db => deleteDoc(doc(db, `allowlist/${MKT}`)))
    await assertFails(getDoc(doc(as(MKT), path)))
  })
  it('gre-desk listed in marketingRoles is still denied (listed() excludes the desk)', async () => {
    await seed(db => setDoc(doc(db, 'shared_documents/crm_settings'), { doc: { permissions: { marketingRoles: ['manager', 'gre-desk'] } } }))
    await assertFails(getDoc(doc(as(DESK), path)))
  })
  it('an empty-string entry in marketingRoles does not let a role-less user in', async () => {
    await seed(db => setDoc(doc(db, 'shared_documents/crm_settings'), { doc: { permissions: { marketingRoles: ['', 'manager'] } } }))
    await assertFails(getDoc(doc(as(NOROLE), path)))
  })
  it('marketingRoles as a string, not a list, grants nobody but admin', async () => {
    await seed(db => setDoc(doc(db, 'shared_documents/crm_settings'), { doc: { permissions: { marketingRoles: 'manager' } } }))
    await assertFails(getDoc(doc(as(MKT), path)))
    await assertSucceeds(getDoc(doc(as(ADMIN), path)))
  })
  it('missing crm_settings: only admin and owner read', async () => {
    await seed(db => deleteDoc(doc(db, 'shared_documents/crm_settings')))
    await assertFails(getDoc(doc(as(MKT), path)))
    await assertSucceeds(getDoc(doc(as(ADMIN), path)))
    await assertSucceeds(getDoc(doc(as(OWNER), path)))
  })
  it('empty marketingRoles: manager loses access, admin keeps it', async () => {
    await seed(db => setDoc(doc(db, 'shared_documents/crm_settings'), { doc: { permissions: { marketingRoles: [] } } }))
    await assertFails(getDoc(doc(as(MKT), path)))
    await assertSucceeds(getDoc(doc(as(ADMIN), path)))
  })
  it('adding hr to marketingRoles grants hr read; "Admin" with a capital is not admin', async () => {
    await seed(async db => {
      await setDoc(doc(db, 'shared_documents/crm_settings'), { doc: { permissions: { marketingRoles: ['manager', 'hr'] } } })
      await setDoc(doc(db, `allowlist/${ODD}`), { role: 'Admin' })
    })
    await assertSucceeds(getDoc(doc(as(HR), path)))
    await assertFails(getDoc(doc(as(ODD), path)))
  })
})
