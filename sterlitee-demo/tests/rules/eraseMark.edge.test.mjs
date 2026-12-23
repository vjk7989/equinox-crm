// Staff keep working on a task an erase has cleared; the mark itself stays out of a browser's reach.
import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { addDoc, collection, deleteField, doc, runTransaction, serverTimestamp, setDoc, updateDoc, writeBatch } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const ADMIN = 'boss@example.com'
const EXEC = 'e@example.com'
const NEXT = 'n@example.com'
const MARK = '2026-12-01T00:00:00.000Z'
const erased = { title: 'Erased', lead: '', notes: '', kind: 'task', exec: 'E', execEmail: EXEC, teamEmails: [EXEC], visibleTo: [EXEC], status: 'Open', created: new Date('2026-11-14'), updatedBy: 'system:erase', eraseMark: MARK }
let env
const as = email => env.authenticatedContext(email, { email, email_verified: true }).firestore()
const ref = who => doc(as(who), 'crm_tasks/t')
const stamp = who => ({ updatedBy: who, updatedAt: serverTimestamp() })

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park', firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') } })
})
afterAll(async () => { await env?.cleanup() })
beforeEach(async () => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async inside => {
    const db = inside.firestore()
    for (const [email, role] of [[ADMIN, 'admin'], [EXEC, 'executive'], [NEXT, 'executive']]) await setDoc(doc(db, `allowlist/${email}`), { role })
    await setDoc(doc(db, 'crm_tasks/t'), erased)
  })
})

describe('an erased task stays usable', () => {
  it.each([ADMIN, EXEC])('%s finishes it', who => assertSucceeds(updateDoc(ref(who), { status: 'Done', ...stamp(who) })))
  it.each([ADMIN, EXEC])('%s finishes it without a stamp', who => assertSucceeds(updateDoc(ref(who), { status: 'Done' })))
  it('an administrator hands it to someone else', () => assertSucceeds(updateDoc(ref(ADMIN), { exec: 'N', execEmail: NEXT, teamEmails: [NEXT], ...stamp(ADMIN) })))
  it('its owner archives it', () => assertSucceeds(updateDoc(ref(EXEC), { archived: true, ...stamp(EXEC) })))
  it('a whole-document save that carries the mark along is accepted', () => assertSucceeds(setDoc(ref(EXEC), { ...erased, title: 'New words', ...stamp(EXEC) })))
  it('its owner still comments', () => assertSucceeds(addDoc(collection(as(EXEC), 'crm_tasks/t/comments'), { text: 'Done', by: EXEC, byName: 'E', at: serverTimestamp() })))
})

describe('the mark is the server\'s', () => {
  it.each([['changed', '2027-01-01'], ['emptied', ''], ['set to null', null], ['turned into a map', { at: MARK }]])('it cannot be %s', (_, eraseMark) => assertFails(updateDoc(ref(ADMIN), { eraseMark, ...stamp(ADMIN) })))
  it('nor nested under, removed, or dropped by a whole-document save', async () => {
    await assertFails(updateDoc(ref(ADMIN), { 'eraseMark.x': 1, ...stamp(ADMIN) }))
    await assertFails(updateDoc(ref(ADMIN), { eraseMark: deleteField(), ...stamp(ADMIN) }))
    const { eraseMark, ...rest } = erased
    await assertFails(setDoc(ref(ADMIN), { ...rest, ...stamp(ADMIN) }))
  })
  it('nor changed in a batch or a transaction', async () => {
    const db = as(ADMIN)
    const both = writeBatch(db)
    both.update(doc(db, 'crm_tasks/t'), { status: 'Done' })
    both.update(doc(db, 'crm_tasks/t'), { eraseMark: 'x' })
    await assertFails(both.commit())
    await assertFails(runTransaction(db, async tx => { await tx.get(doc(db, 'crm_tasks/t')); tx.update(doc(db, 'crm_tasks/t'), { eraseMark: 'x' }) }))
  })
  it('nobody signs an edit as the erase', () => assertFails(updateDoc(ref(ADMIN), { title: 'x', updatedBy: 'system:erase', updatedAt: serverTimestamp(), eraseMark: 'y' })))
})
