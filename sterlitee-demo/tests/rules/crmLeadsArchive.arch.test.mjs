import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { deleteDoc, deleteField, doc, serverTimestamp, setDoc, updateDoc, writeBatch } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

// Leads are archived, never deleted: delete is closed to everyone and only admin may touch archived/archivedAt/archivedBy.
const OWNER = 'info@sterlitee.com'
const ADMIN = 'boss@example.com'
const MGR = 'manager@example.com'
const EXEC = 'exec@example.com'
const EXEC2 = 'exec2@example.com'
const ACC = 'accounts@example.com'

let env
const as = email => env.authenticatedContext(email, { email, email_verified: true }).firestore()
const anon = () => env.unauthenticatedContext().firestore()
const seed = fn => env.withSecurityRulesDisabled(async ctx => fn(ctx.firestore()))
const BASE = { config: '3BHK', exec: 'E', execEmail: EXEC, phone: '9876543210', created: new Date('2026-01-01') }
const newLead = (extra = {}) => ({ config: '3BHK', exec: 'E', execEmail: EXEC, phone: '9876543210', created: serverTimestamp(), ...extra })
const ARCHIVE = { archived: true, archivedAt: '2026-12-19T00:00:00.000Z', archivedBy: ADMIN }

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park', firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') } })
})
afterAll(async () => { await env?.cleanup() })
beforeEach(async () => {
  await env.clearFirestore()
  await seed(async db => {
    await setDoc(doc(db, `allowlist/${ADMIN}`), { role: 'admin' })
    for (const [email, role] of [[MGR, 'manager'], [EXEC, 'executive'], [EXEC2, 'executive'], [ACC, 'accounts']]) await setDoc(doc(db, `allowlist/${email}`), { role })
    await setDoc(doc(db, 'crm_leads/live'), BASE)
    await setDoc(doc(db, 'crm_leads/gone'), { ...BASE, ...ARCHIVE })
    await setDoc(doc(db, 'crm_leads/gone1'), { ...BASE, archived: 1 })
    await setDoc(doc(db, 'crm_leads/goneStr'), { ...BASE, archived: 'true' })
    await setDoc(doc(db, 'crm_leads/goneNull'), { ...BASE, archived: null })
  })
})

describe('AC1: nobody can delete a crm_leads doc', () => {
  for (const [who, email] of [['owner', OWNER], ['admin', ADMIN], ['manager', MGR], ['executive (own lead)', EXEC], ['accounts', ACC]]) {
    it(`${who} cannot delete a live lead`, async () => { await assertFails(deleteDoc(doc(as(email), 'crm_leads/live'))) })
  }
  it('admin cannot delete an archived lead either', async () => { await assertFails(deleteDoc(doc(as(ADMIN), 'crm_leads/gone'))) })
  it('owner cannot delete an archived lead', async () => { await assertFails(deleteDoc(doc(as(OWNER), 'crm_leads/gone'))) })
  it('unauthenticated cannot delete', async () => { await assertFails(deleteDoc(doc(anon(), 'crm_leads/live'))) })
  it('deleting a doc that does not exist is still denied for admin', async () => { await assertFails(deleteDoc(doc(as(ADMIN), 'crm_leads/missing'))) })
  it('a batch that mixes an allowed update with a lead delete fails as a whole', async () => {
    const db = as(ADMIN)
    const batch = writeBatch(db)
    batch.update(doc(db, 'crm_leads/live'), { config: '4BHK' })
    batch.delete(doc(db, 'crm_leads/gone'))
    await assertFails(batch.commit())
  })
})

describe('AC2: only admin may set or clear archive fields on update', () => {
  it('admin archives a live lead (all three fields)', async () => { await assertSucceeds(updateDoc(doc(as(ADMIN), 'crm_leads/live'), ARCHIVE)) })
  it('owner archives a live lead', async () => { await assertSucceeds(updateDoc(doc(as(OWNER), 'crm_leads/live'), { ...ARCHIVE, archivedBy: OWNER })) })
  for (const [who, email] of [['manager', MGR], ['executive', EXEC]]) {
    it(`${who} cannot archive`, async () => { await assertFails(updateDoc(doc(as(email), 'crm_leads/live'), ARCHIVE)) })
    it(`${who} cannot set archived alone`, async () => { await assertFails(updateDoc(doc(as(email), 'crm_leads/live'), { archived: true })) })
    it(`${who} cannot set only archivedAt`, async () => { await assertFails(updateDoc(doc(as(email), 'crm_leads/live'), { archivedAt: '2026-12-19' })) })
    it(`${who} cannot set only archivedBy`, async () => { await assertFails(updateDoc(doc(as(email), 'crm_leads/live'), { archivedBy: email })) })
    it(`${who} cannot set archived: false on a lead that has none (key appears)`, async () => { await assertFails(updateDoc(doc(as(email), 'crm_leads/live'), { archived: false })) })
    it(`${who} cannot slip archived into a multi-field update`, async () => {
      await assertFails(updateDoc(doc(as(email), 'crm_leads/live'), { config: '4BHK', exec: 'E', archived: true }))
    })
    it(`${who} cannot restore (clear all three)`, async () => {
      await assertFails(updateDoc(doc(as(email), 'crm_leads/gone'), { archived: false, archivedAt: '', archivedBy: '' }))
    })
    it(`${who} cannot restore by deleting the fields`, async () => {
      await assertFails(updateDoc(doc(as(email), 'crm_leads/gone'), { archived: deleteField(), archivedAt: deleteField(), archivedBy: deleteField() }))
    })
    it(`${who} cannot flip archived from 1 to true`, async () => { await assertFails(updateDoc(doc(as(email), 'crm_leads/gone1'), { archived: true })) })
    it(`${who} cannot turn the string "true" into a boolean`, async () => { await assertFails(updateDoc(doc(as(email), 'crm_leads/goneStr'), { archived: true })) })
    it(`${who} cannot replace archived: null with false`, async () => { await assertFails(updateDoc(doc(as(email), 'crm_leads/goneNull'), { archived: false })) })
  }
  it('executive may rewrite archived with the identical value (no affected key)', async () => {
    await assertSucceeds(setDoc(doc(as(EXEC), 'crm_leads/gone'), { ...BASE, ...ARCHIVE, config: '4BHK' }))
  })
  it('executive may edit other fields of their own archived lead (rules only lock the archive keys)', async () => {
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_leads/gone'), { config: '4BHK' }))
  })
  it("executive cannot edit someone else's archived lead", async () => {
    await seed(db => setDoc(doc(db, 'crm_leads/theirsGone'), { ...BASE, execEmail: EXEC2, ...ARCHIVE }))
    await assertFails(updateDoc(doc(as(EXEC), 'crm_leads/theirsGone'), { config: '4BHK' }))
  })
  it('admin restores: clears all three fields', async () => {
    await assertSucceeds(updateDoc(doc(as(ADMIN), 'crm_leads/gone'), { archived: false, archivedAt: '', archivedBy: '' }))
  })
  it('admin restores by deleting the fields', async () => {
    await assertSucceeds(updateDoc(doc(as(ADMIN), 'crm_leads/gone'), { archived: deleteField(), archivedAt: deleteField(), archivedBy: deleteField() }))
  })
})

describe('AC2: only admin may put archive fields on create', () => {
  for (const key of ['archived', 'archivedAt', 'archivedBy']) {
    it(`executive cannot create with ${key}`, async () => { await assertFails(setDoc(doc(as(EXEC), 'crm_leads/n1'), newLead({ [key]: key === 'archived' ? true : 'x' }))) })
    it(`manager cannot create with ${key}`, async () => { await assertFails(setDoc(doc(as(MGR), 'crm_leads/n1'), newLead({ [key]: key === 'archived' ? true : 'x' }))) })
  }
  it('executive cannot create with archived: false (the key alone is enough)', async () => { await assertFails(setDoc(doc(as(EXEC), 'crm_leads/n1'), newLead({ archived: false }))) })
  it('executive cannot create with archived: null', async () => { await assertFails(setDoc(doc(as(EXEC), 'crm_leads/n1'), newLead({ archived: null }))) })
  it('executive can create a lead without archive fields', async () => { await assertSucceeds(setDoc(doc(as(EXEC), 'crm_leads/n1'), newLead())) })
  it('admin can create an already-archived lead', async () => { await assertSucceeds(setDoc(doc(as(ADMIN), 'crm_leads/n1'), newLead({ ...ARCHIVE }))) })
})

describe('AC6: admin can reassign an archived lead', () => {
  it('admin moves an archived lead to another executive without touching archive fields', async () => {
    await assertSucceeds(updateDoc(doc(as(ADMIN), 'crm_leads/gone'), { exec: 'E2', execEmail: EXEC2 }))
  })
  it('admin bulk-reassigns live and archived leads in one batch', async () => {
    const db = as(ADMIN)
    const batch = writeBatch(db)
    for (const id of ['live', 'gone', 'gone1']) batch.update(doc(db, `crm_leads/${id}`), { exec: 'E2', execEmail: EXEC2 })
    await assertSucceeds(batch.commit())
  })
  it('manager bulk reassign fails when one row also changes archived', async () => {
    const db = as(MGR)
    const batch = writeBatch(db)
    batch.update(doc(db, 'crm_leads/live'), { exec: 'E2', execEmail: EXEC2 })
    batch.update(doc(db, 'crm_leads/gone'), { exec: 'E2', execEmail: EXEC2, archived: false })
    await assertFails(batch.commit())
  })
})
