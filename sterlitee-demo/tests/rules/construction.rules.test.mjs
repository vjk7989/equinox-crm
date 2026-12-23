// R10: construction records and files are closed to every browser; a browser cannot set or move a site task's marks.
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { collection, deleteDoc, doc, getDoc, getDocs, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore'
import { getBytes, ref, uploadBytes } from 'firebase/storage'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const PEOPLE = [['boss@example.com', 'admin'], ['m@example.com', 'manager']]
const CLOSED = ['con_settings', 'con_schedules', 'con_old_plans', 'con_reports', 'con_drawings', 'con_inspections', 'con_snags', 'con_alerts']
let env
const as = who => env.authenticatedContext(who, { email: who, email_verified: true })

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park', firestore: { rules: readFileSync('firestore.rules', 'utf8') }, storage: { rules: readFileSync('storage.rules', 'utf8') } })
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async inside => {
    for (const [email, role] of PEOPLE) await setDoc(doc(inside.firestore(), `allowlist/${email}`), { role })
    for (const name of CLOSED) await setDoc(doc(inside.firestore(), `${name}/x`), { a: 1 })
    await setDoc(doc(inside.firestore(), 'crm_tasks/site'), { title: 'Fix', kind: 'task', status: 'Open', exec: 'Boss', execEmail: 'boss@example.com', teamEmails: ['boss@example.com'], unitId: 'V1', construction: true })
    await uploadBytes(ref(inside.storage(), 'construction/photo/p1/a.jpg'), new Uint8Array([1]), { contentType: 'image/jpeg' })
  })
})
afterAll(async () => { await env?.cleanup() })

describe('construction from a browser', () => {
  it.each(CLOSED)('%s is closed, admin included', async name => {
    for (const [who] of PEOPLE) {
      const db = as(who).firestore()
      await assertFails(getDoc(doc(db, `${name}/x`)))
      await assertFails(getDocs(collection(db, name)))
      await assertFails(setDoc(doc(db, `${name}/new`), { a: 1 }))
      await assertFails(deleteDoc(doc(db, `${name}/x`)))
    }
  })
  it('its files cannot be read or added', async () => {
    for (const [who] of PEOPLE) {
      const storage = as(who).storage()
      await assertFails(getBytes(ref(storage, 'construction/photo/p1/a.jpg')))
      await assertFails(uploadBytes(ref(storage, 'construction/photo/p1/b.jpg'), new Uint8Array([1]), { contentType: 'image/jpeg' }))
    }
  })
  it('editing a site task keeps its villa and site marks, and they cannot be changed', async () => {
    const task = doc(as('boss@example.com').firestore(), 'crm_tasks/site')
    await assertSucceeds(updateDoc(task, { title: 'Fix the door', updatedBy: 'boss@example.com', updatedAt: serverTimestamp() }))
    const kept = (await getDoc(task)).data()
    expect([kept.unitId, kept.construction]).toEqual(['V1', true])
    await assertFails(updateDoc(task, { unitId: 'V2' }))
    await assertFails(updateDoc(task, { construction: false }))
    await assertFails(setDoc(doc(as('boss@example.com').firestore(), 'crm_tasks/fake'), { ...kept, title: 'Made up' }))
  })
})
