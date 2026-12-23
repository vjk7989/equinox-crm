// R10: no browser reaches construction records or files, whoever it is; ordinary task writes are answered as before the two new task marks.
import { assertFails, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { collection, collectionGroup, deleteDoc, deleteField, doc, getDoc, getDocs, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore'
import { deleteObject, getBytes, getDownloadURL, getMetadata, listAll, ref, updateMetadata, uploadBytes } from 'firebase/storage'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const ROLES = ['admin', 'manager', 'executive', 'accounts', 'hr', 'gre-desk', 'site-clerk']
const mail = role => `${role}@example.com`
const CLOSED = ['con_settings', 'con_schedules', 'con_old_plans', 'con_reports', 'con_drawings', 'con_inspections', 'con_snags', 'con_alerts']
const FILE = 'construction/photo/P/11111111-1111-4111-8111-111111111111.jpg'
const JPG = { contentType: 'image/jpeg' }
const RULES = readFileSync('firestore.rules', 'utf8')
const start = rules => initializeTestEnvironment({ projectId: 'demo-regal-park', firestore: { rules }, storage: { rules: readFileSync('storage.rules', 'utf8') } })
let env
const token = (email, extra = {}) => env.authenticatedContext(email, { email, email_verified: true, ...extra })
const PEOPLE = [
  ...ROLES.map(role => [role, () => token(mail(role))]),
  ['the business owner', () => token('info@sterlitee.com')],
  ['a signed-out person', () => env.unauthenticatedContext()],
  ['an unverified admin address', () => token(mail('admin'), { email_verified: false })],
  ['a stranger', () => token('nobody@example.com')],
  ['a customer in the portal', () => token(mail('admin'), { portalCustomerId: 'c1' })],
  ['a partner in the portal', () => token(mail('admin'), { portalPartnerId: 'p1' })],
]
const task = role => ({ title: 'Call', kind: 'task', status: 'Open', exec: role, execEmail: mail(role), teamEmails: [mail(role)], start: '2026-12-22T04:30:00.000Z' })

async function seed() {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async inside => {
    const db = inside.firestore()
    for (const role of ROLES) await setDoc(doc(db, `allowlist/${mail(role)}`), { role })
    await setDoc(doc(db, 'allowlist/info@sterlitee.com'), { role: 'admin' })
    // Every list an admin can put a role in names every role.
    const lists = Object.fromEntries(['constructionRoles', 'legalRoles', 'purchaseRoles', 'privacyRoles', 'marketingRoles', 'financeRoles', 'pricingRoles', 'crmReadRoles', 'bookingRoles', 'releaseRoles'].map(key => [key, ROLES]))
    await setDoc(doc(db, 'shared_documents/crm_settings'), { doc: { permissions: { ...lists, ownOnlyRoles: ['executive'] } } })
    for (const name of CLOSED) {
      await setDoc(doc(db, `${name}/x`), { viewRoles: ROLES, manageRoles: ROLES, execEmail: mail('manager'), updatedBy: mail('admin') })
      await setDoc(doc(db, `${name}/x/history/1`), { changes: [] })
    }
    for (const role of ROLES) {
      await setDoc(doc(db, `crm_tasks/own-${role}`), { ...task(role), recurrenceId: 'r1' })
      await setDoc(doc(db, `crm_tasks/site-${role}`), { ...task(role), unitId: 'V1', construction: true })
    }
  })
}

beforeAll(async () => {
  env = await start(RULES)
  await env.clearStorage()
  await seed()
  await env.withSecurityRulesDisabled(async inside => { await uploadBytes(ref(inside.storage(), FILE), new Uint8Array([1]), JPG) })
}, 60_000)
afterAll(async () => { await env?.cleanup() })

describe.each(PEOPLE)('%s', (_name, who) => {
  it('reads, lists and writes no construction record, nor its history', async () => {
    const db = who().firestore()
    for (const name of CLOSED) {
      for (const path of [`${name}/x`, `${name}/x/history/1`]) {
        await assertFails(getDoc(doc(db, path)))
        await assertFails(setDoc(doc(db, path), { a: 1 }))
        await assertFails(updateDoc(doc(db, path), { a: 1 }))
        await assertFails(deleteDoc(doc(db, path)))
      }
      await assertFails(getDocs(collection(db, name)))
      await assertFails(setDoc(doc(db, `${name}/new`), { a: 1 }))
    }
    await assertFails(getDocs(collectionGroup(db, 'history')))
  })
  it('opens, lists, adds, changes and removes no construction file', async () => {
    const storage = who().storage()
    await assertFails(getBytes(ref(storage, FILE)))
    await assertFails(getMetadata(ref(storage, FILE)))
    await assertFails(getDownloadURL(ref(storage, FILE)))
    for (const folder of ['construction', 'construction/photo', 'construction/photo/P']) await assertFails(listAll(ref(storage, folder)))
    for (const path of [FILE, 'construction/a.jpg', 'construction/photo/P/b.jpg', 'construction/drawing/P/deep/er/c.jpg']) await assertFails(uploadBytes(ref(storage, path), new Uint8Array([1]), JPG))
    await assertFails(updateMetadata(ref(storage, FILE), { customMetadata: { a: '1' } }))
    await assertFails(deleteObject(ref(storage, FILE)))
  })
  it('cannot give a task either mark, or change or remove one', async () => {
    const db = who().firestore()
    const role = ROLES.includes(_name) ? _name : 'admin'
    for (const [index, mark] of [{ unitId: 'V1' }, { unitId: '' }, { unitId: null }, { construction: true }, { construction: false }].entries()) {
      await assertFails(setDoc(doc(db, `crm_tasks/new-${index}`), { ...task(role), created: serverTimestamp(), ...mark }))
      await assertFails(updateDoc(doc(db, `crm_tasks/own-${role}`), mark))
    }
    for (const change of [{ unitId: 'V2' }, { unitId: deleteField() }, { construction: false }, { construction: deleteField() }, { title: 'New', unitId: 'V2' }]) await assertFails(updateDoc(doc(db, `crm_tasks/site-${role}`), change))
    // A whole-record write without the marks would drop them.
    await assertFails(setDoc(doc(db, `crm_tasks/site-${role}`), task(role)))
  })
})

describe('ordinary task work', () => {
  const answers = async () => {
    const found = {}
    for (const role of ROLES) {
      const by = { updatedBy: mail(role), updatedAt: serverTimestamp() }
      const db = token(mail(role)).firestore()
      const steps = {
        create: () => setDoc(doc(db, `crm_tasks/made-${role}`), { ...task(role), created: serverTimestamp() }),
        createForOther: () => setDoc(doc(db, `crm_tasks/other-${role}`), { ...task('manager'), created: serverTimestamp() }),
        rename: () => updateDoc(doc(db, `crm_tasks/own-${role}`), { title: 'Later', ...by }),
        move: () => updateDoc(doc(db, `crm_tasks/own-${role}`), { start: '2026-12-25T04:30:00.000Z', ...by }),
        done: () => updateDoc(doc(db, `crm_tasks/own-${role}`), { status: 'Done', ...by }),
        reopen: () => updateDoc(doc(db, `crm_tasks/own-${role}`), { status: 'Open', ...by }),
        archive: () => updateDoc(doc(db, `crm_tasks/own-${role}`), { archived: true, ...by }),
        series: () => updateDoc(doc(db, `crm_tasks/own-${role}`), { recurrenceId: 'r2', ...by }),
        remove: () => deleteDoc(doc(db, `crm_tasks/own-${role}`)),
        siteRename: () => updateDoc(doc(db, `crm_tasks/site-${role}`), { title: 'Later', ...by }),
        siteDone: () => updateDoc(doc(db, `crm_tasks/site-${role}`), { status: 'Done', ...by }),
        siteArchive: () => updateDoc(doc(db, `crm_tasks/site-${role}`), { archived: true, ...by }),
      }
      for (const [name, step] of Object.entries(steps)) found[`${role} ${name}`] = await step().then(() => 'yes', error => (error.code === 'permission-denied' ? 'no' : String(error.code)))
    }
    return found
  }
  it('gets the same answers as with the live rules, site tasks included', async () => {
    const now = await answers()
    const before = RULES.replace(", 'unitId', 'construction']", ']')
    expect(before).not.toBe(RULES)
    await env.cleanup()
    env = await start(before)
    await seed()
    expect(now).toEqual(await answers())
    expect(now).toMatchObject({ 'admin create': 'yes', 'admin siteDone': 'yes', 'admin series': 'no', 'manager rename': 'yes', 'admin remove': 'no' })
  }, 60_000)
})
