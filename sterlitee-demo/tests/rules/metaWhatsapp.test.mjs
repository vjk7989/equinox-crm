import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { doc, getDoc, setDoc } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const OWNER = 'info@sterlitee.com'
const ADMIN = 'boss@example.com'
const MKT = 'mkt@example.com'
const EXEC = 'exec@example.com'
const OTHER = 'other@example.com'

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
    await setDoc(doc(db, `allowlist/${ADMIN}`), { role: 'admin' })
    await setDoc(doc(db, `allowlist/${MKT}`), { role: 'manager' })
    await setDoc(doc(db, `allowlist/${EXEC}`), { role: 'executive' })
    await setDoc(doc(db, `allowlist/${OTHER}`), { role: 'executive' })
    await setDoc(doc(db, 'shared_documents/crm_settings'), { doc: { permissions: { marketingRoles: ['manager'] } } })
    await setDoc(doc(db, 'crm_leads/L1'), { execEmail: EXEC })
    for (const path of ['meta_leads/a', 'meta_ad_stats/a', 'wa_templates/a', 'wa_outbox/a', 'wa_stats/a', 'wa_optouts/a', 'integrations/whatsapp']) await setDoc(doc(db, path), { x: 1 })
    await setDoc(doc(db, 'wa_messages/m1'), { leadId: 'L1' })
    await setDoc(doc(db, 'wa_messages/m2'), { leadId: '' })
  })
})

describe('meta and whatsapp rules', () => {
  for (const path of ['meta_leads/a', 'meta_ad_stats/a', 'wa_outbox/a', 'wa_stats/a', 'wa_optouts/a']) {
    it(`${path} reads: admin, owner, marketing role yes; others no`, async () => {
      await assertSucceeds(getDoc(doc(as(ADMIN), path)))
      await assertSucceeds(getDoc(doc(as(OWNER), path)))
      await assertSucceeds(getDoc(doc(as(MKT), path)))
      await assertFails(getDoc(doc(as(EXEC), path)))
    })
  }
  it('marketing list absent means admin only', async () => {
    await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), 'shared_documents/crm_settings'), { doc: {} }))
    await assertFails(getDoc(doc(as(MKT), 'meta_leads/a')))
    await assertSucceeds(getDoc(doc(as(ADMIN), 'meta_leads/a')))
  })
  it('wa_messages: marketing, or whoever can read the linked lead', async () => {
    await assertSucceeds(getDoc(doc(as(MKT), 'wa_messages/m2')))
    await assertSucceeds(getDoc(doc(as(EXEC), 'wa_messages/m1')))
    await assertFails(getDoc(doc(as(OTHER), 'wa_messages/m1')))
    await assertFails(getDoc(doc(as(EXEC), 'wa_messages/m2')))
  })
  it('wa_templates: any signed-in CRM staff reads; signed-out and unlisted users do not', async () => {
    await assertSucceeds(getDoc(doc(as(EXEC), 'wa_templates/a')))
    await assertSucceeds(getDoc(doc(as(MKT), 'wa_templates/a')))
    await assertSucceeds(getDoc(doc(as(ADMIN), 'wa_templates/a')))
    await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'wa_templates/a')))
    await assertFails(getDoc(doc(as('stranger@example.com'), 'wa_templates/a')))
  })
  it('wa_outbox, wa_stats, wa_optouts: signed-out cannot read', async () => {
    for (const path of ['wa_outbox/a', 'wa_stats/a', 'wa_optouts/a']) await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), path)))
  })
  it('integrations/whatsapp is readable by admin only', async () => {
    await assertSucceeds(getDoc(doc(as(ADMIN), 'integrations/whatsapp')))
    await assertFails(getDoc(doc(as(MKT), 'integrations/whatsapp')))
  })
  it('every write is refused, admin included', async () => {
    for (const path of ['meta_leads/a', 'meta_ad_stats/a', 'wa_templates/a', 'wa_messages/m1', 'wa_outbox/a', 'wa_stats/a', 'wa_optouts/a', 'integrations/whatsapp', 'meta_leads/new']) {
      await assertFails(setDoc(doc(as(ADMIN), path), { y: 2 }))
      await assertFails(setDoc(doc(as(MKT), path), { y: 2 }))
    }
  })
})
