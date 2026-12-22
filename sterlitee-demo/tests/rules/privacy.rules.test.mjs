import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { collection, deleteDoc, doc, getDoc, getDocs, setDoc, updateDoc } from 'firebase/firestore'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const ADMIN = 'boss@example.com'
const MANAGER = 'm@example.com'
const EXEC = 'e@example.com'
const HR = 'hr@example.com'
const OWNER = 'info@sterlitee.com'
const PEOPLE = [[ADMIN, 'admin'], [MANAGER, 'manager'], [EXEC, 'executive'], [HR, 'hr']]
let env

const context = (who, extra = {}) => (who ? env.authenticatedContext(who, { email: who, email_verified: true, ...extra }) : env.unauthenticatedContext())
const as = (who, extra) => context(who, extra).firestore()
const seed = write => env.withSecurityRulesDisabled(inside => write(inside.firestore(), inside.storage()))
const lead = (extra = {}) => ({ name: 'A', phone: '9876543210', exec: 'E', execEmail: EXEC, teamEmails: [EXEC], status: 'fresh', config: '3BHK', created: new Date('2026-11-14'), ...extra })

const CLOSED = ['privacy_settings', 'privacy_requests', 'privacy_consents', 'privacy_log']

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park', firestore: { rules: readFileSync('firestore.rules', 'utf8') } })
})
afterAll(async () => { await env?.cleanup() })
beforeEach(async () => {
  await env.clearFirestore()
  await seed(async db => {
    for (const [email, role] of PEOPLE) await setDoc(doc(db, `allowlist/${email}`), { role })
    await setDoc(doc(db, 'crm_leads/l'), lead())
    await setDoc(doc(db, 'crm_leads/erased'), lead({ name: 'Erased', phone: '', updatedBy: 'privacy@erase', erasedAt: '2026-12-01T00:00:00.000Z', eraseMark: '2026-12-01T00:00:00.000Z' }))
    for (const name of CLOSED) await setDoc(doc(db, `${name}/x`), { a: 1 })
  })
})

describe('server-only collections', () => {
  it.each(CLOSED)('%s is closed to every browser', async name => {
    for (const who of [OWNER, ADMIN, MANAGER, EXEC, HR]) {
      await assertFails(getDoc(doc(as(who), `${name}/x`)))
      await assertFails(getDocs(collection(as(who), name)))
      await assertFails(setDoc(doc(as(who), `${name}/new`), { a: 1 }))
    }
    await assertFails(updateDoc(doc(as(ADMIN), `${name}/x`), { a: 2 }))
    await assertFails(deleteDoc(doc(as(ADMIN), `${name}/x`)))
    await assertFails(setDoc(doc(as(ADMIN), `${name}/x/sub/y`), { a: 1 }))
  })
})

describe('erase marks on leads', () => {
  const edit = (who, id, fields) => updateDoc(doc(as(who), `crm_leads/${id}`), fields)
  it('no browser sets or changes the erase and merge marks', async () => {
    for (const who of [OWNER, ADMIN, MANAGER, EXEC]) {
      for (const field of ['erasedAt', 'eraseMark', 'movedRecords', 'filledInto']) {
        await assertFails(edit(who, 'l', { [field]: 'x', updatedBy: who }))
        // On an erased lead updatedBy already holds the server's mark, so leaving it alone must not help.
        await assertFails(edit(who, 'erased', { [field]: 'y' }))
        await assertFails(setDoc(doc(as(who), 'crm_leads/new'), lead({ execEmail: who, [field]: 'x' })))
      }
    }
  })
  it('an erased lead can still be worked on', async () => {
    await assertSucceeds(edit(MANAGER, 'erased', { status: 'follow-up' }))
    await assertSucceeds(edit(EXEC, 'l', { status: 'follow-up' }))
  })
})
