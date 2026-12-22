import { readFileSync } from 'node:fs'
import { assertFails, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { collection, doc, getDoc, getDocs, setDoc } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const ADMIN = 'boss@example.com'
const SERVER_ONLY = ['mkt_campaigns', 'mkt_budgets', 'mkt_spend', 'mkt_spend_slots', 'mkt_bill_links', 'mkt_reallocations', 'work_reports', 'workflows', 'workflows/w1/versions', 'workflow_runs', 'crm_tasks/t1/history']

let env
beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park', firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') } })
})
afterAll(async () => { await env?.cleanup() })
beforeEach(async () => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async context => {
    await setDoc(doc(context.firestore(), `allowlist/${ADMIN}`), { role: 'admin' })
    for (const path of SERVER_ONLY) await setDoc(doc(context.firestore(), `${path}/x1`), { name: 'row' })
  })
})

describe('marketing and tasks records', () => {
  it('are closed to every client, an admin included', async () => {
    const db = env.authenticatedContext(ADMIN, { email: ADMIN, email_verified: true }).firestore()
    for (const path of SERVER_ONLY) {
      await assertFails(getDoc(doc(db, `${path}/x1`)))
      await assertFails(getDocs(collection(db, path)))
      await assertFails(setDoc(doc(db, `${path}/x2`), { name: 'row' }))
    }
  })
})
