import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { doc, setDoc, updateDoc } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const OWNER = 'info@sterlitee.com'
const ADMIN = 'boss@example.com'
const MANAGER = 'manager@example.com'
let env
const as = email => env.authenticatedContext(email, { email, email_verified: true }).firestore()

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park', firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') } })
})
afterAll(async () => { await env?.cleanup() })
beforeEach(async () => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore()
    for (const [email, role] of [[ADMIN, 'admin'], [MANAGER, 'manager']]) await setDoc(doc(db, `allowlist/${email}`), { role })
    await setDoc(doc(db, 'crm_leads/NOCFG'), { name: 'Pandurangan', config: '', exec: 'E', execEmail: 'e@example.com', phone: '9876543210', created: new Date('2026-01-01') })
    await setDoc(doc(db, 'crm_leads/L1'), { name: 'P', config: '3BHK', exec: 'E', execEmail: 'e@example.com', phone: '9876543210', status: 'Negotiation', created: new Date('2026-01-01'), score: 40, scoreBand: 'warm' })
  })
})

// The exact field set the client sends for the bulk "Assign to" with a reason: planChanges adds updatedBy.
describe('bulk assign with a reason, as the client writes it', () => {
  it.each([ADMIN, OWNER, MANAGER])('%s', async who => {
    await assertSucceeds(updateDoc(doc(as(who), 'crm_leads/L1'), { exec: 'Sudeep', execEmail: 'sudeep@example.com', reassignReason: 'attended by sudeep- 3-3.5 cr budget, need to check on 55-56 or 59-60', updatedBy: who }))
  })
})

// Imported leads carry config '' (m1-leads-clean); an update that leaves config alone must not be blocked by it.
describe('lead with an empty config (imported)', () => {
  const change = who => ({ exec: 'Sudeep', execEmail: 'sudeep@example.com', reassignReason: 'attended by sudeep', updatedBy: who })
  it.each([ADMIN, MANAGER])('%s can reassign with a reason', async who => {
    await assertSucceeds(updateDoc(doc(as(who), 'crm_leads/NOCFG'), change(who)))
  })
  it('can change status', async () => {
    await assertSucceeds(updateDoc(doc(as(ADMIN), 'crm_leads/NOCFG'), { status: 'Negotiation', updatedBy: ADMIN }))
  })
  it('still cannot blank config on a lead that has one, or set it empty', async () => {
    await assertFails(updateDoc(doc(as(ADMIN), 'crm_leads/L1'), { config: '', updatedBy: ADMIN }))
    await assertFails(updateDoc(doc(as(ADMIN), 'crm_leads/NOCFG'), { config: 5, updatedBy: ADMIN }))
  })
})
