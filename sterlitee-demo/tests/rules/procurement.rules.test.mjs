// R9: the purchasing collections are closed to every browser; vendor files are for admins and the roles that buy.
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { collection, deleteDoc, doc, getDoc, getDocs, setDoc } from 'firebase/firestore'
import { getBytes, ref, uploadBytes } from 'firebase/storage'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, it } from 'vitest'

const PEOPLE = [['boss@example.com', 'admin'], ['b@example.com', 'accounts'], ['m@example.com', 'manager']]
const CLOSED = ['procurement_settings', 'proc_items', 'requisitions', 'rfqs', 'quotes', 'purchase_orders', 'grns', 'stock_moves', 'stock_levels', 'stock_keys', 'vendor_kyc']
const PDF = { contentType: 'application/pdf' }
let env
const as = who => env.authenticatedContext(who, { email: who, email_verified: true })

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park', firestore: { rules: readFileSync('firestore.rules', 'utf8') }, storage: { rules: readFileSync('storage.rules', 'utf8') } })
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async inside => {
    for (const [email, role] of PEOPLE) await setDoc(doc(inside.firestore(), `allowlist/${email}`), { role })
    for (const name of CLOSED) await setDoc(doc(inside.firestore(), `${name}/x`), { a: 1 })
    await setDoc(doc(inside.firestore(), 'procurement_settings/main'), { buyRoles: ['accounts'] })
  })
})
afterAll(async () => { await env?.cleanup() })

describe('purchasing from a browser', () => {
  it.each(CLOSED)('%s is closed, admin included', async name => {
    for (const [who] of PEOPLE) {
      const db = as(who).firestore()
      await assertFails(getDoc(doc(db, `${name}/x`)))
      await assertFails(getDocs(collection(db, name)))
      await assertFails(setDoc(doc(db, `${name}/new`), { a: 1 }))
      await assertFails(deleteDoc(doc(db, `${name}/x`)))
    }
  })
  it('vendor files are added once and read by admins and buyers only', async () => {
    for (const who of ['boss@example.com', 'b@example.com']) {
      const file = ref(as(who).storage(), `vendors/v1/${who}.pdf`)
      await assertSucceeds(uploadBytes(file, new Uint8Array([1]), PDF))
      await assertSucceeds(getBytes(file))
      await assertFails(uploadBytes(file, new Uint8Array([2]), PDF))
    }
    const other = as('m@example.com').storage()
    await assertFails(uploadBytes(ref(other, 'vendors/v1/m.pdf'), new Uint8Array([1]), PDF))
    await assertFails(getBytes(ref(other, 'vendors/v1/boss@example.com.pdf')))
    await assertFails(uploadBytes(ref(as('b@example.com').storage(), 'vendors/v1/a.txt'), new Uint8Array([1]), { contentType: 'text/plain' }))
  })
})
