// The erase mark on a task is the server's: the task history trigger skips the write that carries a new one.
import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { deleteField, doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore'
import { afterAll, beforeAll, describe, it } from 'vitest'

const ADMIN = 'boss@example.com'
const AT = '2026-12-01T00:00:00.000Z'
let env
const as = email => env.authenticatedContext(email, { email, email_verified: true }).firestore()
const task = { title: 'Erased', kind: 'task', status: 'Open', exec: 'Boss', execEmail: ADMIN, teamEmails: [ADMIN] }

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park', firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') } })
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async inside => {
    await setDoc(doc(inside.firestore(), `allowlist/${ADMIN}`), { role: 'admin' })
    await setDoc(doc(inside.firestore(), 'crm_tasks/erased'), { ...task, updatedBy: 'system:erase', eraseMark: AT })
    await setDoc(doc(inside.firestore(), 'crm_tasks/plain'), task)
  })
})
afterAll(async () => { await env?.cleanup() })

describe('the erase mark on a task', () => {
  const stamp = { updatedBy: ADMIN, updatedAt: serverTimestamp() }
  it('cannot be set, changed or taken off from a browser', async () => {
    await assertFails(updateDoc(doc(as(ADMIN), 'crm_tasks/plain'), { eraseMark: AT, ...stamp }))
    await assertFails(updateDoc(doc(as(ADMIN), 'crm_tasks/erased'), { eraseMark: '2027-01-01', ...stamp }))
    await assertFails(updateDoc(doc(as(ADMIN), 'crm_tasks/erased'), { eraseMark: deleteField(), ...stamp }))
    await assertFails(setDoc(doc(as(ADMIN), 'crm_tasks/erased'), { ...task, ...stamp }))
    await assertFails(setDoc(doc(as(ADMIN), 'crm_tasks/new'), { ...task, created: serverTimestamp(), eraseMark: AT }))
  })
  it('does not stop an ordinary edit of an erased task', async () => {
    await assertSucceeds(updateDoc(doc(as(ADMIN), 'crm_tasks/erased'), { title: 'Follow up', ...stamp }))
  })
})
