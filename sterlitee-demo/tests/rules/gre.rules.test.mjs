import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { addDoc, collection, doc, getDoc, getDocs, setDoc, updateDoc } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

// GRE desk: the gre-desk role gets no generic staff reads; gre_* collections are server-written.
const RULES = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8')
const DESK = 'desk@example.com'
const ADMIN = 'boss@example.com'
const EXEC = 'exec@example.com'
const EXEC2 = 'exec2@example.com'
let env
const as = email => env.authenticatedContext(email, { email, email_verified: true }).firestore()
const seed = fn => env.withSecurityRulesDisabled(async ctx => fn(ctx.firestore()))

beforeAll(async () => { env = await initializeTestEnvironment({ projectId: 'demo-regal-park-gre', firestore: { rules: RULES } }) })
afterAll(async () => { await env?.cleanup() })
beforeEach(async () => {
  await env.clearFirestore()
  await seed(async db => {
    for (const [e, role] of [[DESK, 'gre-desk'], [ADMIN, 'admin'], [EXEC, 'executive'], [EXEC2, 'executive']]) await setDoc(doc(db, `allowlist/${e}`), { role, name: role })
    for (const id of ['access', 'crm_settings', 'dashboard_summary']) await setDoc(doc(db, `shared_documents/${id}`), { doc: {} })
    await setDoc(doc(db, 'crm_leads/l1'), { name: 'A', execEmail: EXEC })
    await setDoc(doc(db, 'crm_visits/v1'), { leadId: 'l1', execEmail: EXEC })
    await setDoc(doc(db, 'lead_activities/a1'), { leadId: 'l1' })
    await setDoc(doc(db, 'crm_units/u1'), { unitNo: 'V-1' })
    await setDoc(doc(db, 'hr_employees/e1'), { email: EXEC })
    await setDoc(doc(db, 'gre_checkins/c1'), { execEmail: EXEC })
    await setDoc(doc(db, 'crm_channel_partners/p1'), { name: 'P' })
    await setDoc(doc(db, 'gre_counters/n'), { n: 1 })
    await setDoc(doc(db, 'gre_requests/r'), { entryId: 'c1' })
    await setDoc(doc(db, 'notifications/n1'), { to: DESK })
  })
})

describe('gre-desk is denied the staff data', () => {
  for (const path of ['shared_documents/access', 'shared_documents/crm_settings', 'shared_documents/dashboard_summary', 'crm_leads/l1', 'crm_visits/v1', 'lead_activities/a1', 'crm_units/u1', 'hr_employees/e1', 'gre_checkins/c1', 'crm_channel_partners/p1', 'gre_counters/n', 'gre_requests/r'])
    it(`cannot read ${path}`, async () => { await assertFails(getDoc(doc(as(DESK), path))) })
  it('cannot create lead_activities', async () => {
    await assertFails(addDoc(collection(as(DESK), 'lead_activities'), { leadId: 'l1', text: 'x', by: DESK }))
  })
  it('cannot write gre collections', async () => {
    await assertFails(setDoc(doc(as(DESK), 'gre_checkins/c2'), { execEmail: DESK }))
    await assertFails(setDoc(doc(as(DESK), 'gre_counters/n'), { n: 2 }))
  })
  it('reads its own allowlist doc only', async () => {
    await assertSucceeds(getDoc(doc(as(DESK), `allowlist/${DESK}`)))
    await assertFails(getDoc(doc(as(DESK), `allowlist/${ADMIN}`)))
  })
})

describe('gre_checkins and crm_channel_partners for staff', () => {
  it('admin reads all; an executive reads only own check-ins', async () => {
    await assertSucceeds(getDoc(doc(as(ADMIN), 'gre_checkins/c1')))
    await assertSucceeds(getDoc(doc(as(EXEC), 'gre_checkins/c1')))
    await assertFails(getDoc(doc(as(EXEC2), 'gre_checkins/c1')))
  })
  it('staff read channel partners', async () => {
    await assertSucceeds(getDoc(doc(as(EXEC), 'crm_channel_partners/p1')))
    await assertSucceeds(getDocs(collection(as(ADMIN), 'crm_channel_partners')))
  })
  it('nobody writes gre collections from the client', async () => {
    for (const who of [ADMIN, EXEC]) {
      await assertFails(setDoc(doc(as(who), 'gre_checkins/c9'), { execEmail: who }))
      await assertFails(updateDoc(doc(as(who), 'gre_checkins/c1'), { x: 1 }))
      await assertFails(setDoc(doc(as(who), 'crm_channel_partners/p9'), { name: 'x' }))
      await assertFails(getDoc(doc(as(who), 'gre_counters/n')))
      await assertFails(setDoc(doc(as(who), 'gre_requests/r2'), { entryId: 'c1' }))
    }
  })
})
