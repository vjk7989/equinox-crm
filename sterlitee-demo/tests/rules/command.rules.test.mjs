import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { collection, deleteDoc, doc, getDoc, getDocs, setDoc, updateDoc } from 'firebase/firestore'
import { getBytes, ref, uploadBytes } from 'firebase/storage'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const ADMIN = 'boss@example.com'
const MANAGER = 'm@example.com'
const EXEC = 'e@example.com'
const HR = 'hr@example.com'
const DESK = 'desk@example.com'
const OWNER = 'info@sterlitee.com'
const PEOPLE = [[ADMIN, 'admin'], [MANAGER, 'manager'], [EXEC, 'executive'], [HR, 'hr'], [DESK, 'gre-desk']]
const PORTAL = [{ portalCustomerId: 'C1' }, { portalPartnerId: 'p1' }]
let env

const context = (who, extra = {}) => (who ? env.authenticatedContext(who, { email: who, email_verified: true, ...extra }) : env.unauthenticatedContext())
const as = (who, extra) => context(who, extra).firestore()
const seed = write => env.withSecurityRulesDisabled(inside => write(inside.firestore(), inside.storage()))
const view = { id: 'v1', name: 'Hot', page: 'leads', filters: { q: '', status: 'fresh', view: '', custom: {} } }

const CLOSED = ['command_summary', 'report_schedules', 'report_runs']
const rules = name => ({ rules: readFileSync(new URL(`../../${name}`, import.meta.url), 'utf8') })

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park', firestore: rules('firestore.rules'), storage: rules('storage.rules') })
})
afterAll(async () => { await env?.cleanup() })
beforeEach(async () => {
  await env.clearFirestore()
  await seed(async db => {
    for (const [email, role] of PEOPLE) await setDoc(doc(db, `allowlist/${email}`), { role })
    await setDoc(doc(db, `user_views/${EXEC}`), { views: [view], tiles: ['v1'] })
    for (const name of CLOSED) await setDoc(doc(db, `${name}/x`), { a: 1 })
  })
})

const views = (who, extra, uid = who) => doc(as(who, extra), `user_views/${uid}`)

describe('user_views', () => {
  it('staff read, save and delete their own', async () => {
    await assertSucceeds(getDoc(views(EXEC)))
    await assertSucceeds(setDoc(views(EXEC), { views: [view, { ...view, id: 'v2' }], tiles: [] }))
    await assertSucceeds(deleteDoc(views(EXEC)))
    for (const who of [ADMIN, MANAGER, HR, OWNER]) await assertSucceeds(setDoc(views(who), { views: [], tiles: [] }))
  })
  it('a first visit reads an empty document', async () => {
    await assertSucceeds(getDoc(views(MANAGER)))
  })
  it('nobody else reads or writes it, not even admin or the owner', async () => {
    for (const who of [ADMIN, OWNER, MANAGER]) {
      await assertFails(getDoc(views(who, undefined, EXEC)))
      await assertFails(setDoc(views(who, undefined, EXEC), { views: [], tiles: [] }))
      await assertFails(deleteDoc(views(who, undefined, EXEC)))
    }
    await assertFails(getDocs(collection(as(ADMIN), 'user_views')))
  })
  it('signed out, unlisted, removed, unverified and GRE desk sign-ins are refused', async () => {
    await assertFails(getDoc(doc(as(null), `user_views/${EXEC}`)))
    await assertFails(setDoc(views('gone@example.com'), { views: [], tiles: [] }))
    await assertFails(setDoc(views(EXEC, { email_verified: false }), { views: [], tiles: [] }))
    await assertFails(setDoc(views(DESK), { views: [], tiles: [] }))
    await seed(db => deleteDoc(doc(db, `allowlist/${EXEC}`)))
    await assertFails(getDoc(views(EXEC)))
  })
  it.each(PORTAL)('a portal sign-in %j is refused', async claim => {
    await assertFails(getDoc(views(EXEC, claim)))
    await assertFails(setDoc(views(EXEC, claim), { views: [], tiles: [] }))
  })
  it('is limited in shape and size', async () => {
    const many = count => Array.from({ length: count }, (_, at) => ({ ...view, id: `v${at}` }))
    await assertSucceeds(setDoc(views(EXEC), { views: many(50), tiles: many(50).map(item => item.id) }))
    await assertFails(setDoc(views(EXEC), { views: many(51), tiles: [] }))
    await assertFails(setDoc(views(EXEC), { views: [], tiles: many(51).map(item => item.id) }))
    await assertFails(setDoc(views(EXEC), { views: [], tiles: [], other: 'x' }))
    await assertFails(setDoc(views(EXEC), { views: 'x', tiles: [] }))
    await assertFails(updateDoc(views(EXEC), { extra: 1 }))
  })
})

describe('server-only collections', () => {
  it.each(CLOSED)('%s is closed to every browser', async name => {
    for (const who of [OWNER, ADMIN, MANAGER, EXEC, HR]) {
      await assertFails(getDoc(doc(as(who), `${name}/x`)))
      await assertFails(getDocs(collection(as(who), name)))
      await assertFails(setDoc(doc(as(who), `${name}/new`), { a: 1 }))
    }
    await assertFails(updateDoc(doc(as(ADMIN), `${name}/x`), { a: 2 }))
    await assertFails(deleteDoc(doc(as(ADMIN), `${name}/x`)))
    await assertFails(setDoc(doc(as(ADMIN), `${name}/x/sub/y`), { a: 1 }))
  })
  it.each(['report_files/r1/sales.csv'])('storage %s is closed to every browser', async path => {
    await seed((db, storage) => uploadBytes(ref(storage, path), new Uint8Array([1]), { contentType: 'application/pdf' }))
    for (const who of [OWNER, ADMIN, EXEC]) {
      await assertFails(getBytes(ref(context(who).storage(), path)))
      await assertFails(uploadBytes(ref(context(who).storage(), path), new Uint8Array([1]), { contentType: 'application/pdf' }))
    }
  })
})
