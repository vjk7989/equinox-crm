import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { collection, deleteDoc, doc, getDoc, getDocs, setDoc, updateDoc } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const OWNER = 'info@sterlitee.com'
const ADMIN = 'boss@example.com'
const MGR_IN = 'mgr-in@example.com'
const MGR_OUT = 'mgr-out@example.com'
const EXEC = 'exec@example.com'
const GRE = 'gre@example.com'
const STRANGER = 'nobody@example.com'
const UNVERIFIED = 'unverified@example.com'

const MARKETING_READ = ['meta_leads/a', 'meta_ad_stats/a', 'wa_outbox/a', 'wa_stats/a', 'wa_optouts/a']
const STAFF_READ = ['wa_templates/a']
const ALL = [...MARKETING_READ, ...STAFF_READ, 'wa_messages/m1', 'wa_messages/m2', 'integrations/whatsapp']

let env
const as = email => env.authenticatedContext(email, { email, email_verified: true }).firestore()
const anon = () => env.unauthenticatedContext().firestore()
const unverified = () => env.authenticatedContext(UNVERIFIED, { email: UNVERIFIED, email_verified: false }).firestore()
const setSettings = data => env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), 'shared_documents/crm_settings'), data))

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park-w01edge', firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') } })
})
afterAll(async () => { await env?.cleanup() })

beforeEach(async () => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore()
    await setDoc(doc(db, `allowlist/${ADMIN}`), { role: 'admin' })
    await setDoc(doc(db, `allowlist/${MGR_IN}`), { role: 'marketing' })
    await setDoc(doc(db, `allowlist/${MGR_OUT}`), { role: 'manager' })
    await setDoc(doc(db, `allowlist/${EXEC}`), { role: 'executive' })
    await setDoc(doc(db, `allowlist/${GRE}`), { role: 'gre-desk' })
    await setDoc(doc(db, `allowlist/${UNVERIFIED}`), { role: 'marketing' })
    await setDoc(doc(db, 'shared_documents/crm_settings'), { doc: { permissions: { marketingRoles: ['marketing'] } } })
    await setDoc(doc(db, 'crm_leads/L1'), { execEmail: EXEC })
    for (const path of [...MARKETING_READ, ...STAFF_READ, 'integrations/whatsapp']) await setDoc(doc(db, path), { x: 1 })
    await setDoc(doc(db, 'wa_messages/m1'), { leadId: 'L1' })
    await setDoc(doc(db, 'wa_messages/m2'), { leadId: '' })
  })
})

describe('W0.1 rules matrix: marketing-read collections', () => {
  for (const path of MARKETING_READ) {
    it(`${path}: read only for admin, owner and a role in marketingRoles`, async () => {
      await assertFails(getDoc(doc(anon(), path)))
      await assertFails(getDoc(doc(unverified(), path)))
      await assertFails(getDoc(doc(as(STRANGER), path)))
      await assertFails(getDoc(doc(as(EXEC), path)))
      await assertFails(getDoc(doc(as(GRE), path)))
      await assertFails(getDoc(doc(as(MGR_OUT), path)))
      await assertSucceeds(getDoc(doc(as(MGR_IN), path)))
      await assertSucceeds(getDoc(doc(as(ADMIN), path)))
      await assertSucceeds(getDoc(doc(as(OWNER), path)))
    })
    it(`${path}: list queries follow the same gate`, async () => {
      const name = path.split('/')[0]
      await assertSucceeds(getDocs(collection(as(MGR_IN), name)))
      await assertFails(getDocs(collection(as(MGR_OUT), name)))
      await assertFails(getDocs(collection(as(EXEC), name)))
      await assertFails(getDocs(collection(anon(), name)))
    })
  }
})

describe('W0.1 rules matrix: wa_messages', () => {
  it('marketing and admin read any message; manager outside the list only via a readable lead', async () => {
    for (const path of ['wa_messages/m1', 'wa_messages/m2']) {
      await assertSucceeds(getDoc(doc(as(MGR_IN), path)))
      await assertSucceeds(getDoc(doc(as(ADMIN), path)))
      await assertFails(getDoc(doc(anon(), path)))
      await assertFails(getDoc(doc(as(GRE), path)))
      await assertFails(getDoc(doc(as(STRANGER), path)))
    }
    await assertSucceeds(getDoc(doc(as(MGR_OUT), 'wa_messages/m1')))
    await assertFails(getDoc(doc(as(MGR_OUT), 'wa_messages/m2')))
  })
  it('a message pointing at a missing lead is not readable by a non-marketing role', async () => {
    await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), 'wa_messages/m3'), { leadId: 'GONE' }))
    await assertFails(getDoc(doc(as(EXEC), 'wa_messages/m3')))
    await assertFails(getDoc(doc(as(MGR_OUT), 'wa_messages/m3')))
    await assertSucceeds(getDoc(doc(as(MGR_IN), 'wa_messages/m3')))
  })
  it('a message with no leadId field is not readable by an executive', async () => {
    await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), 'wa_messages/m4'), { body: 'hi' }))
    await assertFails(getDoc(doc(as(EXEC), 'wa_messages/m4')))
  })
})

describe('W0.1 rules matrix: integrations/whatsapp', () => {
  it('integrations/whatsapp: admin and owner read, nobody else', async () => {
    await assertSucceeds(getDoc(doc(as(ADMIN), 'integrations/whatsapp')))
    await assertSucceeds(getDoc(doc(as(OWNER), 'integrations/whatsapp')))
    for (const db of [anon(), unverified(), as(STRANGER), as(EXEC), as(GRE), as(MGR_OUT), as(MGR_IN)]) await assertFails(getDoc(doc(db, 'integrations/whatsapp')))
  })
})

describe('rules: wa_templates are readable by signed-in CRM staff', () => {
  it('executive and marketing read; signed-out, unverified, unlisted and gre-desk do not', async () => {
    await assertSucceeds(getDoc(doc(as(EXEC), 'wa_templates/a')))
    await assertSucceeds(getDoc(doc(as(MGR_OUT), 'wa_templates/a')))
    await assertSucceeds(getDoc(doc(as(MGR_IN), 'wa_templates/a')))
    await assertFails(getDoc(doc(anon(), 'wa_templates/a')))
    await assertFails(getDoc(doc(unverified(), 'wa_templates/a')))
    await assertFails(getDoc(doc(as(STRANGER), 'wa_templates/a')))
    await assertFails(getDoc(doc(as(GRE), 'wa_templates/a')))
    await assertSucceeds(getDocs(collection(as(EXEC), 'wa_templates')))
  })
  it('an executive still cannot read the queue, stats or opt-outs; one listed in marketingRoles can', async () => {
    for (const path of ['wa_outbox/a', 'wa_stats/a', 'wa_optouts/a']) await assertFails(getDoc(doc(as(EXEC), path)))
    await assertFails(getDocs(collection(as(EXEC), 'wa_outbox')))
    await setSettings({ doc: { permissions: { marketingRoles: ['executive'] } } })
    for (const path of ['wa_outbox/a', 'wa_stats/a', 'wa_optouts/a']) await assertSucceeds(getDoc(doc(as(EXEC), path)))
    await assertSucceeds(getDocs(collection(as(EXEC), 'wa_outbox')))
  })
})
describe('W0.1 rules matrix: every client write refused', () => {
  const writers = () => [['anon', anon()], ['unverified', unverified()], ['stranger', as(STRANGER)], ['executive', as(EXEC)], ['gre', as(GRE)], ['manager out', as(MGR_OUT)], ['marketing in', as(MGR_IN)], ['admin', as(ADMIN)], ['owner', as(OWNER)]]
  for (const path of ALL) {
    it(`${path}: create, update and delete fail for every caller`, async () => {
      for (const [, db] of writers()) {
        await assertFails(setDoc(doc(db, path), { y: 2 }))
        await assertFails(updateDoc(doc(db, path), { y: 3 }))
        await assertFails(deleteDoc(doc(db, path)))
      }
    })
  }
  it('creating a new doc in each collection fails for admin and marketing', async () => {
    for (const name of ['meta_leads', 'meta_ad_stats', 'wa_templates', 'wa_messages', 'wa_outbox', 'wa_stats', 'wa_optouts']) {
      await assertFails(setDoc(doc(as(ADMIN), `${name}/fresh`), { leadId: 'L1' }))
      await assertFails(setDoc(doc(as(MGR_IN), `${name}/fresh`), { leadId: 'L1' }))
    }
  })
})

describe('W0.1 rules: marketingRoles missing or malformed', () => {
  const managerDenied = async () => {
    await assertFails(getDoc(doc(as(MGR_IN), 'meta_leads/a')))
    await assertFails(getDoc(doc(as(MGR_IN), 'wa_outbox/a')))
    await assertSucceeds(getDoc(doc(as(ADMIN), 'meta_leads/a')))
    await assertSucceeds(getDoc(doc(as(OWNER), 'meta_leads/a')))
  }
  it('crm_settings doc absent: admin only', async () => {
    await env.withSecurityRulesDisabled(c => deleteDoc(doc(c.firestore(), 'shared_documents/crm_settings')))
    await managerDenied()
  })
  it('permissions block absent: admin only', async () => {
    await setSettings({ doc: {} })
    await managerDenied()
  })
  it('doc field absent: admin only', async () => {
    await setSettings({ other: 1 })
    await managerDenied()
  })
  it('marketingRoles empty list: admin only', async () => {
    await setSettings({ doc: { permissions: { marketingRoles: [] } } })
    await managerDenied()
  })
  it('marketingRoles a string: admin only (no substring match)', async () => {
    await setSettings({ doc: { permissions: { marketingRoles: 'marketing' } } })
    await managerDenied()
  })
  it('marketingRoles a number or null: admin only', async () => {
    await setSettings({ doc: { permissions: { marketingRoles: 5 } } })
    await managerDenied()
    await setSettings({ doc: { permissions: { marketingRoles: null } } })
    await managerDenied()
  })
  // Rules `in` on a map tests keys, so a map-shaped value must not grant access; the client sanitizer never writes one.
  it('marketingRoles a map keyed by role: admin only', async () => {
    await setSettings({ doc: { permissions: { marketingRoles: { marketing: true } } } })
    await managerDenied()
  })
  it('permissions or doc of the wrong type: admin only', async () => {
    await setSettings({ doc: { permissions: 'marketing' } })
    await managerDenied()
    await setSettings({ doc: 'marketing' })
    await managerDenied()
  })
  it('role ids are matched exactly (case and spaces)', async () => {
    await setSettings({ doc: { permissions: { marketingRoles: ['Marketing', ' marketing '] } } })
    await managerDenied()
  })
  it('gre-desk listed in marketingRoles is still refused (not a listed staff role)', async () => {
    await setSettings({ doc: { permissions: { marketingRoles: ['gre-desk'] } } })
    await assertFails(getDoc(doc(as(GRE), 'meta_leads/a')))
    await assertFails(getDoc(doc(as(GRE), 'wa_messages/m2')))
  })
  it('a signed-in user not on the allowlist is refused even if marketingRoles lists an empty role', async () => {
    await setSettings({ doc: { permissions: { marketingRoles: [''] } } })
    await assertFails(getDoc(doc(as(STRANGER), 'meta_leads/a')))
  })
  it('an allowlist doc without a role is refused even if marketingRoles lists an empty role', async () => {
    await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), `allowlist/${STRANGER}`), { name: 'x' }))
    await setSettings({ doc: { permissions: { marketingRoles: [''] } } })
    await assertFails(getDoc(doc(as(STRANGER), 'meta_leads/a')))
  })
  it('marketingRoles is admin-editable: admin writes crm_settings, a marketing role cannot', async () => {
    await assertSucceeds(setDoc(doc(as(ADMIN), 'shared_documents/crm_settings'), { doc: { permissions: { marketingRoles: ['manager'] } } }))
    await assertSucceeds(getDoc(doc(as(MGR_OUT), 'meta_leads/a')))
    await assertFails(setDoc(doc(as(MGR_IN), 'shared_documents/crm_settings'), { doc: { permissions: { marketingRoles: ['marketing', 'executive'] } } }))
    await assertFails(setDoc(doc(as(EXEC), 'shared_documents/crm_settings'), { doc: { permissions: { marketingRoles: ['executive'] } } }))
  })
})
