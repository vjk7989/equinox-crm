// R8: the legal collections and files are closed to every browser; everything goes through the callables.
import { assertFails, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { collection, deleteDoc, doc, getDoc, getDocs, setDoc } from 'firebase/firestore'
import { getBytes, ref, uploadBytes } from 'firebase/storage'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, it } from 'vitest'

const PEOPLE = [['boss@example.com', 'admin'], ['m@example.com', 'manager'], ['info@sterlitee.com', 'admin']]
const CLOSED = ['legal_settings', 'legal_docs', 'legal_access_log', 'legal_obligations', 'legal_cases', 'legal_reminders']
let env
const as = who => env.authenticatedContext(who, { email: who, email_verified: true })

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park', firestore: { rules: readFileSync('firestore.rules', 'utf8') }, storage: { rules: readFileSync('storage.rules', 'utf8') } })
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async inside => {
    for (const [email, role] of PEOPLE) await setDoc(doc(inside.firestore(), `allowlist/${email}`), { role })
    for (const name of CLOSED) await setDoc(doc(inside.firestore(), `${name}/x`), { a: 1 })
    await uploadBytes(ref(inside.storage(), 'legal/d1/v1.pdf'), new Uint8Array([1]), { contentType: 'application/pdf' })
  })
})
afterAll(async () => { await env?.cleanup() })

describe('the legal register from a browser', () => {
  it.each(CLOSED)('%s is closed, admin included', async name => {
    for (const [who] of PEOPLE) {
      const db = as(who).firestore()
      await assertFails(getDoc(doc(db, `${name}/x`)))
      await assertFails(getDocs(collection(db, name)))
      await assertFails(setDoc(doc(db, `${name}/new`), { a: 1 }))
      await assertFails(deleteDoc(doc(db, `${name}/x`)))
    }
  })
  it('its files cannot be read, replaced or added', async () => {
    for (const [who] of PEOPLE) {
      const storage = as(who).storage()
      await assertFails(getBytes(ref(storage, 'legal/d1/v1.pdf')))
      await assertFails(uploadBytes(ref(storage, 'legal/d1/v2.pdf'), new Uint8Array([1]), { contentType: 'application/pdf' }))
    }
  })
})
