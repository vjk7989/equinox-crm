import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { doc, setDoc, updateDoc } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

// C2.1: a villa's updatedBy names the editor for the price-history trigger, so it can only be the signed-in user.
const RULES = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8')
const EXEC = 'exec@example.com'
const EXEC2 = 'exec2@example.com'

let env
const as = email => env.authenticatedContext(email, { email, email_verified: true }).firestore()

beforeAll(async () => { env = await initializeTestEnvironment({ projectId: 'demo-regal-park-c21', firestore: { rules: RULES } }) })
afterAll(async () => { await env?.cleanup() })
beforeEach(async () => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore()
    for (const email of [EXEC, EXEC2]) await setDoc(doc(db, `allowlist/${email}`), { role: 'executive' })
    await setDoc(doc(db, 'crm_units/v-1'), { unitNo: 'V-1', plotArea: 100, status: 'Available', created: new Date('2026-01-01'), execEmail: '' })
    await setDoc(doc(db, 'crm_units/v-2'), { unitNo: 'V-2', plotArea: 100, status: 'Available', created: new Date('2026-01-01'), execEmail: '', updatedBy: EXEC2 })
  })
})

describe('crm_units updatedBy', () => {
  it('an executive may update pricing naming themselves', async () => {
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_units/v-1'), { plotArea: 120, pricingReason: 'Survey', updatedBy: EXEC }))
  })
  it('naming someone else is denied', async () => {
    await assertFails(updateDoc(doc(as(EXEC), 'crm_units/v-1'), { plotArea: 120, updatedBy: EXEC2 }))
  })
  it('an update without updatedBy still works (older clients)', async () => {
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_units/v-1'), { plotArea: 120 }))
  })
  it('a leftover updatedBy from another person does not block an update that leaves it alone', async () => {
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_units/v-2'), { plotArea: 130 }))
  })
  it('changing a leftover updatedBy to another person is denied', async () => {
    await assertFails(updateDoc(doc(as(EXEC), 'crm_units/v-2'), { plotArea: 130, updatedBy: 'x@example.com' }))
  })
})
