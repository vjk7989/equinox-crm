import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const OWNER = 'info@sterlitee.com'
const ADMIN = 'boss@example.com'
const MANAGER = 'manager@example.com'
const EXEC = 'exec@example.com'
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
    for (const [email, role] of [[ADMIN, 'admin'], [MANAGER, 'manager'], [EXEC, 'executive']]) await setDoc(doc(db, `allowlist/${email}`), { role })
    await setDoc(doc(db, 'crm_leads/L1'), { config: '3BHK', exec: 'E', execEmail: EXEC, phone: '9876543210', created: new Date('2026-01-01'), score: 40, scoreBand: 'warm' })
  })
})

const lead = (extra = {}) => ({ config: '3BHK', exec: 'E', execEmail: EXEC, phone: '9876543210', created: serverTimestamp(), ...extra })

describe('score fields are server-only', () => {
  it.each([ADMIN, OWNER, MANAGER, EXEC])('%s cannot write score or scoreBand', async who => {
    await assertFails(updateDoc(doc(as(who), 'crm_leads/L1'), { score: 99 }))
    await assertFails(updateDoc(doc(as(who), 'crm_leads/L1'), { scoreBand: 'hot' }))
  })
  it('nobody can create a lead with a score', async () => {
    await assertFails(setDoc(doc(as(ADMIN), 'crm_leads/N1'), lead({ score: 10 })))
    await assertFails(setDoc(doc(as(MANAGER), 'crm_leads/N2'), lead({ scoreBand: 'hot' })))
  })
  it('editing other fields of a scored lead still works', async () => {
    await assertSucceeds(updateDoc(doc(as(MANAGER), 'crm_leads/L1'), { city: 'Hosur' }))
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_leads/L1'), { city: 'Hosur' }))
  })
})

describe('pin and reassignment reason are for bulk-assign roles', () => {
  it.each([ADMIN, OWNER, MANAGER])('%s may pin a band and give a reason', async who => {
    await assertSucceeds(updateDoc(doc(as(who), 'crm_leads/L1'), { scoreBandPin: 'hot' }))
    await assertSucceeds(updateDoc(doc(as(who), 'crm_leads/L1'), { reassignReason: 'on leave' }))
  })
  it('an own-records executive may not', async () => {
    await assertFails(updateDoc(doc(as(EXEC), 'crm_leads/L1'), { scoreBandPin: 'hot' }))
    await assertFails(updateDoc(doc(as(EXEC), 'crm_leads/L1'), { reassignReason: 'x' }))
    await assertFails(setDoc(doc(as(EXEC), 'crm_leads/N3'), lead({ reassignReason: 'x' })))
  })
  it('a manager can reassign with a reason in one write', async () => {
    await assertSucceeds(updateDoc(doc(as(MANAGER), 'crm_leads/L1'), { exec: 'F', execEmail: 'f@example.com', reassignReason: 'workload' }))
  })
})

describe('registrations are server-only', () => {
  it.each([ADMIN, OWNER, MANAGER, EXEC])('%s cannot write registrations', async who => {
    await assertFails(updateDoc(doc(as(who), 'crm_leads/L1'), { registrations: [{ at: 'x' }] }))
  })
  it('nobody can create a lead with registrations', async () => {
    await assertFails(setDoc(doc(as(ADMIN), 'crm_leads/N9'), lead({ registrations: [] })))
  })
})

describe('reassignment reason length and lead write needs read access', () => {
  it('a reason of 300 characters is fine, 301 or a non-string is not', async () => {
    await assertSucceeds(updateDoc(doc(as(MANAGER), 'crm_leads/L1'), { reassignReason: 'x'.repeat(300) }))
    await assertFails(updateDoc(doc(as(MANAGER), 'crm_leads/L1'), { reassignReason: 'x'.repeat(301) }))
    await assertFails(updateDoc(doc(as(MANAGER), 'crm_leads/L1'), { reassignReason: 5 }))
  })
  it('a manager the admin removed from CRM reads cannot edit leads', async () => {
    await env.withSecurityRulesDisabled(async context => { await setDoc(doc(context.firestore(), 'shared_documents/crm_settings'), { doc: { permissions: { crmReadRoles: ['admin', 'executive'] } } }) })
    await assertFails(updateDoc(doc(as(MANAGER), 'crm_leads/L1'), { city: 'Hosur' }))
  })
})
