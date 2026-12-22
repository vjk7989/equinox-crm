import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { addDoc, collection, deleteDoc, doc, getDoc, getDocs, orderBy, query, serverTimestamp, setDoc, updateDoc, where, writeBatch } from 'firebase/firestore'
import { getBytes, ref, uploadBytes } from 'firebase/storage'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const ADMIN = 'boss@example.com'
const MANAGER = 'm@example.com'
const EXEC = 'e@example.com'
const MATE = 'mate@example.com' // an executive who is only a team member
const HR = 'hr@example.com'
const PEOPLE = [[ADMIN, 'admin'], [MANAGER, 'manager'], [EXEC, 'executive'], [MATE, 'executive'], [HR, 'hr'], ['desk@example.com', 'gre-desk']]
const SERVER_KEYS = { dependsOn: ['x'], approvalRequired: true, approvalId: 'a', closedBy: EXEC, recurrenceId: 'r', workflowRunId: 'w', workflowStep: 1, closePending: true }
let env

const context = (who, extra = {}) => (who ? env.authenticatedContext(who, { email: who, email_verified: true, ...extra }) : env.unauthenticatedContext())
const as = (who, extra) => context(who, extra).firestore()
const seed = write => env.withSecurityRulesDisabled(inside => write(inside.firestore(), inside.storage()))
const settings = security => seed(db => setDoc(doc(db, 'shared_documents/crm_settings'), { doc: { security } }))
const task = (extra = {}) => ({ title: 'T', exec: 'E', execEmail: EXEC, teamEmails: [EXEC, MATE], status: 'Open', visibleTo: [EXEC, MANAGER], created: new Date('2026-11-14'), ...extra })
const edit = (who, id, fields) => updateDoc(doc(as(who), `crm_tasks/${id}`), fields)
const fresh = (who, extra = {}) => ({ title: 'N', exec: 'E', execEmail: who, status: 'Open', created: serverTimestamp(), ...extra })
const comment = (who, extra = {}) => ({ text: 'Called them', by: who, byName: 'Name', at: serverTimestamp(), ...extra })
const say = (who, id, data = comment(who), extra) => addDoc(collection(as(who, extra), `crm_tasks/${id}/comments`), data)
const ids = async request => (await request).docs.map(row => row.id).sort()
const tasks = who => collection(as(who), 'crm_tasks')

beforeAll(async () => {
  const rules = name => ({ rules: readFileSync(new URL(`../../${name}`, import.meta.url), 'utf8') })
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park', firestore: rules('firestore.rules'), storage: rules('storage.rules') })
})
afterAll(async () => { await env?.cleanup() })
beforeEach(async () => {
  await env.clearFirestore()
  await env.clearStorage()
  await seed(async (db, storage) => {
    for (const [email, role] of PEOPLE) await setDoc(doc(db, `allowlist/${email}`), { role })
    await setDoc(doc(db, 'crm_tasks/t'), task())
    await setDoc(doc(db, 'crm_tasks/other'), task({ execEmail: 'o@example.com', teamEmails: ['o@example.com'], visibleTo: ['o@example.com'] }))
    await setDoc(doc(db, 'crm_tasks/t/comments/c1'), { text: 'x', by: EXEC, byName: 'E', at: new Date() })
    await setDoc(doc(db, 'crm_tasks/t/history/h1'), { at: new Date(), action: 'made' })
    await uploadBytes(ref(storage, 'custom/tasks/t/files/a.txt'), new Uint8Array([1]))
  })
})

describe('who reads a task, its comments and history', () => {
  const paths = ['crm_tasks/t', 'crm_tasks/t/comments/c1', 'crm_tasks/t/history/h1']
  it.each([ADMIN, MANAGER, EXEC, MATE])('%s reads all three', async who => {
    for (const path of paths) await assertSucceeds(getDoc(doc(as(who), path)))
  })
  it('a team member outside crmReadRoles reads them', async () => {
    await seed(db => updateDoc(doc(db, 'crm_tasks/t'), { teamEmails: [EXEC, HR] }))
    for (const path of paths) await assertSucceeds(getDoc(doc(as(HR), path)))
  })
  it.each([[HR], [null], ['desk@example.com'], ['stranger@example.com']])('%s reads none', async who => {
    await seed(db => updateDoc(doc(db, 'crm_tasks/t'), { teamEmails: [EXEC, 'desk@example.com', 'stranger@example.com'] }))
    for (const path of paths) await assertFails(getDoc(doc(as(who), path)))
  })
  it.each([{ portalCustomerId: 'C1' }, { portalPartnerId: 'p1' }])('a portal sign-in %j reads and writes nothing, even on the team', async claim => {
    for (const path of paths) await assertFails(getDoc(doc(as(EXEC, claim), path)))
    await assertFails(say(EXEC, 't', comment(EXEC), claim))
  })
  it('own-only and team-only stop at their own tasks', async () => {
    await assertFails(getDoc(doc(as(EXEC), 'crm_tasks/other')))
    await assertSucceeds(getDoc(doc(as(MANAGER), 'crm_tasks/other')))
    await settings({ teamOnlyRoles: ['manager'] })
    await assertFails(getDoc(doc(as(MANAGER), 'crm_tasks/other')))
    await assertSucceeds(getDoc(doc(as(MANAGER), 'crm_tasks/t')))
  })
  it('allows the lists the app listens with', async () => {
    expect(await ids(getDocs(tasks(MANAGER)))).toEqual(['other', 't'])
    expect(await ids(getDocs(tasks(ADMIN)))).toEqual(['other', 't'])
    expect(await ids(getDocs(query(tasks(EXEC), where('execEmail', '==', EXEC))))).toEqual(['t'])
    expect(await ids(getDocs(query(tasks(MATE), where('teamEmails', 'array-contains', MATE))))).toEqual(['t'])
    await assertFails(getDocs(tasks(EXEC)))
    await assertFails(getDocs(query(tasks(EXEC), where('teamEmails', 'array-contains', MATE))))
    await assertSucceeds(getDocs(query(collection(as(MATE), 'crm_tasks/t/comments'), orderBy('at'))))
    await assertSucceeds(getDocs(query(collection(as(MATE), 'crm_tasks/t/history'), orderBy('at'))))
    await settings({ teamOnlyRoles: ['manager'] })
    expect(await ids(getDocs(query(tasks(MANAGER), where('visibleTo', 'array-contains', MANAGER))))).toEqual(['t'])
    expect(await ids(getDocs(query(tasks(MANAGER), where('teamEmails', 'array-contains', MANAGER))))).toEqual([])
    await assertFails(getDocs(tasks(MANAGER)))
  })
})

describe('writes', () => {
  it('manager and executive create and edit their own, and archive rather than delete', async () => {
    for (const who of [MANAGER, EXEC]) await assertSucceeds(addDoc(tasks(who), fresh(who)))
    await assertSucceeds(edit(EXEC, 't', { title: 'New', status: 'Done', updatedBy: EXEC }))
    await assertSucceeds(edit(MANAGER, 't', { archived: true, updatedBy: MANAGER }))
    for (const who of [ADMIN, MANAGER, EXEC]) await assertFails(deleteDoc(doc(as(who), 'crm_tasks/t')))
  })
  it('a team member, HR, signed-out and another executive cannot edit', async () => {
    for (const who of [MATE, HR, null]) await assertFails(edit(who, 't', { title: 'New' }))
    await assertFails(edit(EXEC, 'other', { title: 'New' }))
    await assertFails(addDoc(tasks(HR), fresh(HR)))
    await assertFails(addDoc(tasks(EXEC), fresh('o@example.com')))
  })
  it('team-only stops at the team', async () => {
    await settings({ teamOnlyRoles: ['manager'] })
    await assertSucceeds(edit(MANAGER, 't', { title: 'New' }))
    await assertFails(edit(MANAGER, 'other', { title: 'New' }))
  })
  it.each(Object.entries(SERVER_KEYS))('%s is the server\'s to write', async (key, value) => {
    for (const who of [ADMIN, MANAGER, EXEC]) {
      await assertFails(addDoc(tasks(who), fresh(who, { [key]: value })))
      await assertFails(edit(who, 't', { [key]: value }))
    }
  })
  it.each([{ approvalRequired: true }, { dependsOn: ['other'] }])('a task with %j cannot be marked Done by hand, only edited', async guard => {
    await seed(db => updateDoc(doc(db, 'crm_tasks/t'), guard))
    for (const who of [ADMIN, MANAGER, EXEC]) await assertFails(edit(who, 't', { status: 'Done' }))
    await assertSucceeds(edit(EXEC, 't', { title: 'New' }))
    await assertSucceeds(edit(EXEC, 't', { status: 'Cancelled' }))
    await seed(db => updateDoc(doc(db, 'crm_tasks/t'), { status: 'Done' }))
    await assertSucceeds(edit(EXEC, 't', { status: 'Done', title: 'Kept' }))
  })
  it('a guard that was emptied does not block', async () => {
    await seed(db => updateDoc(doc(db, 'crm_tasks/t'), { approvalRequired: false, dependsOn: [] }))
    await assertSucceeds(edit(EXEC, 't', { status: 'Done' }))
  })
  it('a waiting task is still edited, and the mark cannot be cleared by hand', async () => {
    await seed(db => updateDoc(doc(db, 'crm_tasks/t'), { closePending: true }))
    await assertSucceeds(edit(EXEC, 't', { title: 'New' }))
    await assertFails(edit(EXEC, 't', { closePending: false }))
  })
  it('the app can save a batch of task edits', async () => {
    await seed(async db => { for (let n = 0; n < 30; n += 1) await setDoc(doc(db, `crm_tasks/b${n}`), task()) })
    const db = as(MANAGER)
    const batch = writeBatch(db)
    for (let n = 0; n < 30; n += 1) batch.update(doc(db, `crm_tasks/b${n}`), { status: 'Done', updatedBy: MANAGER })
    await assertSucceeds(batch.commit())
  })
})

describe('comments', () => {
  it('whoever reads the task adds one, up to 1000 characters', async () => {
    for (const who of [ADMIN, MANAGER, EXEC, MATE]) await assertSucceeds(say(who, 't'))
    await assertSucceeds(say(EXEC, 't', comment(EXEC, { text: 'x'.repeat(1000) })))
  })
  it.each([['empty', { text: '' }], ['too long', { text: 'x'.repeat(1001) }], ['not text', { text: 5 }], ['in another name', { by: MANAGER }], ['backdated', { at: new Date() }], ['with an extra field', { pinned: true }], ['with no byName', { byName: null }]])('refuses one %s', async (_, patch) => {
    await assertFails(say(EXEC, 't', comment(EXEC, patch)))
  })
  it('refuses people who cannot read the task, and a task that is not there', async () => {
    for (const who of [HR, 'desk@example.com']) await assertFails(say(who, 't'))
    await assertFails(say(EXEC, 'other'))
    await assertFails(say(ADMIN, 'missing'))
  })
  it('are never changed or deleted, and history is never written', async () => {
    await assertFails(updateDoc(doc(as(ADMIN), 'crm_tasks/t/comments/c1'), { text: 'y' }))
    await assertFails(deleteDoc(doc(as(ADMIN), 'crm_tasks/t/comments/c1')))
    await assertFails(setDoc(doc(as(ADMIN), 'crm_tasks/t/history/h2'), { at: new Date() }))
    await assertFails(deleteDoc(doc(as(ADMIN), 'crm_tasks/t/history/h1')))
  })
})

describe('task files', () => {
  const file = (who, path = 'custom/tasks/t/files/a.txt') => ref(context(who).storage(), path)
  const put = (who, path, contentType, size = 1) => uploadBytes(file(who, path), new Uint8Array(size), { contentType })
  const upload = who => put(who, `custom/tasks/t/files/${who}.pdf`, 'application/pdf')
  it('the owner and team members read and upload', async () => {
    for (const who of [ADMIN, MANAGER, EXEC, MATE]) {
      await assertSucceeds(getBytes(file(who)))
      await assertSucceeds(upload(who))
    }
  })
  it('a team member outside the record roles reads but does not upload', async () => {
    await seed(db => updateDoc(doc(db, 'crm_tasks/t'), { teamEmails: [EXEC, HR] }))
    await assertSucceeds(getBytes(file(HR)))
    await assertFails(upload(HR))
  })
  it('takes PDF, JPEG and PNG up to 10 MB', async () => {
    for (const [index, type] of ['application/pdf', 'image/jpeg', 'image/png'].entries()) await assertSucceeds(put(EXEC, `custom/tasks/t/files/ok${index}`, type))
    for (const [index, type] of ['text/plain', 'text/html', 'image/svg+xml', 'image/webp', 'application/octet-stream'].entries()) await assertFails(put(EXEC, `custom/tasks/t/files/no${index}`, type))
    await assertFails(put(EXEC, 'custom/tasks/t/files/big.pdf', 'application/pdf', 10 * 1024 * 1024 + 1))
  })
  it('leaves other fields and records free to take any type', async () => {
    await seed(db => setDoc(doc(db, 'crm_leads/l'), { execEmail: EXEC }))
    await assertSucceeds(put(EXEC, 'custom/tasks/t/drawing/a.txt', 'text/plain'))
    await assertSucceeds(put(EXEC, 'custom/leads/l/files/a.txt', 'text/plain'))
  })
  it('others are refused', async () => {
    await seed(db => updateDoc(doc(db, 'crm_tasks/t'), { teamEmails: [EXEC, 'desk@example.com'] }))
    for (const who of [MATE, HR, 'desk@example.com', null]) await assertFails(getBytes(file(who)))
  })
})
