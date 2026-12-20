import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { deleteField, doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

// updateOk and the `created` stamp: rows without created stay editable, created stays client-immutable.
const ADMIN = 'boss@example.com'
const MGR = 'manager@example.com'
const EXEC = 'exec@example.com'
const EXEC2 = 'exec2@example.com'
const ACC = 'accounts@example.com'
const HR = 'hr@example.com'
const CREATED = new Date('2026-01-01')

let env
const as = email => env.authenticatedContext(email, { email, email_verified: true }).firestore()
const seed = fn => env.withSecurityRulesDisabled(async ctx => fn(ctx.firestore()))
const task = (extra = {}) => ({ title: 'T', status: 'Open', execEmail: EXEC, ...extra })
const visit = (extra = {}) => ({ lead: 'L', status: 'Scheduled', execEmail: EXEC, ...extra })

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park-created', firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') } })
})
afterAll(async () => { await env?.cleanup() })
beforeEach(async () => {
  await env.clearFirestore()
  await seed(async db => {
    await setDoc(doc(db, `allowlist/${ADMIN}`), { role: 'admin' })
    for (const [email, role] of [[MGR, 'manager'], [EXEC, 'executive'], [EXEC2, 'executive'], [ACC, 'accounts'], [HR, 'hr']]) await setDoc(doc(db, `allowlist/${email}`), { role })
    await setDoc(doc(db, 'crm_tasks/bare'), task())
    await setDoc(doc(db, 'crm_visits/bare'), visit())
    await setDoc(doc(db, 'crm_tasks/stamped'), task({ created: CREATED }))
    await setDoc(doc(db, 'crm_visits/stamped'), visit({ created: CREATED }))
    await setDoc(doc(db, 'crm_tasks/nullstamp'), task({ created: null }))
    await setDoc(doc(db, 'crm_units/v-12'), { unitNo: 'V-12', plotArea: 200, status: 'Available', created: CREATED })
  })
})

describe('AC1 rows without created: same writers as before', () => {
  for (const path of ['crm_tasks/bare', 'crm_visits/bare']) {
    it(`${path}: admin, manager and the owning executive can update`, async () => {
      await assertSucceeds(updateDoc(doc(as(ADMIN), path), { status: 'Rescheduled' }))
      await assertSucceeds(updateDoc(doc(as(MGR), path), { status: 'Rescheduled' }))
      await assertSucceeds(updateDoc(doc(as(EXEC), path), { status: 'Rescheduled' }))
    })
    it(`${path}: another executive, accounts and HR still cannot update`, async () => {
      await assertFails(updateDoc(doc(as(EXEC2), path), { status: 'Rescheduled' }))
      await assertFails(updateDoc(doc(as(ACC), path), { status: 'Rescheduled' }))
      await assertFails(updateDoc(doc(as(HR), path), { status: 'Rescheduled' }))
    })
    it(`${path}: the owner cannot hand the row to someone else (ownsTarget on the new data)`, async () => {
      await assertFails(updateDoc(doc(as(EXEC), path), { execEmail: EXEC2 }))
    })
  }
  it('a full-document set (no merge) on a bare row, still without created, is allowed', async () => {
    await assertSucceeds(setDoc(doc(as(EXEC), 'crm_tasks/bare'), task({ status: 'Done' })))
  })
})

describe('AC1 a client can never add, change or remove created', () => {
  for (const path of ['crm_tasks/bare', 'crm_visits/bare']) {
    it(`${path}: adding created (date or server time) is refused`, async () => {
      await assertFails(updateDoc(doc(as(EXEC), path), { created: CREATED }))
      await assertFails(updateDoc(doc(as(ADMIN), path), { created: serverTimestamp() }))
    })
  }
  // BUG: firestore.rules:87 compares `after.get('created', null) == before.get('created', null)`. A missing field
  // and a field set to null both read as null, so on a row with no created a client may ADD `created: null`.
  // Fix: `!after.diff(before).affectedKeys().hasAny(['created']) && customOk(after) && restampOk(before, after)`.
  it('adding created: null to a row without created is refused', async () => {
    await assertFails(updateDoc(doc(as(ADMIN), 'crm_tasks/bare'), { created: null }))
  })
  // Same root cause (firestore.rules:87): a row stored with created: null may have the field REMOVED by a client.
  it('removing a stored created: null is refused', async () => {
    await assertFails(updateDoc(doc(as(ADMIN), 'crm_tasks/nullstamp'), { created: deleteField() }))
  })
  for (const path of ['crm_tasks/stamped', 'crm_visits/stamped']) {
    it(`${path}: changing, nulling or removing created is refused for every writer`, async () => {
      for (const email of [ADMIN, MGR, EXEC]) {
        await assertFails(updateDoc(doc(as(email), path), { created: new Date('2030-01-01') }))
        await assertFails(updateDoc(doc(as(email), path), { created: serverTimestamp() }))
        await assertFails(updateDoc(doc(as(email), path), { created: null }))
        await assertFails(updateDoc(doc(as(email), path), { created: deleteField() }))
      }
    })
    it(`${path}: a full set without created (drops it) is refused`, async () => {
      await assertFails(setDoc(doc(as(EXEC), path), path.startsWith('crm_tasks') ? task({ status: 'Done' }) : visit({ status: 'Completed' })))
    })
  }
  it('created of a different type (string) on a stamped row is refused', async () => {
    await assertFails(updateDoc(doc(as(ADMIN), 'crm_tasks/stamped'), { created: '2026-01-01' }))
  })
})

describe('AC1 rows with created: unchanged behaviour', () => {
  for (const path of ['crm_tasks/stamped', 'crm_visits/stamped']) {
    it(`${path}: normal updates by admin, manager and owner succeed`, async () => {
      await assertSucceeds(updateDoc(doc(as(ADMIN), path), { status: 'Rescheduled' }))
      await assertSucceeds(updateDoc(doc(as(MGR), path), { status: 'Rescheduled' }))
      await assertSucceeds(updateDoc(doc(as(EXEC), path), { status: 'Rescheduled' }))
    })
    it(`${path}: writing created back with the same value is allowed`, async () => {
      await assertSucceeds(updateDoc(doc(as(EXEC), path), { created: CREATED, status: 'Rescheduled' }))
    })
    it(`${path}: another executive still cannot update`, async () => {
      await assertFails(updateDoc(doc(as(EXEC2), path), { status: 'Rescheduled' }))
    })
  }
  it('other collections using updateOk keep working: admin updates a stamped unit', async () => {
    await assertSucceeds(updateDoc(doc(as(ADMIN), 'crm_units/v-12'), { plotArea: 210 }))
    await assertFails(updateDoc(doc(as(ADMIN), 'crm_units/v-12'), { created: new Date('2030-01-01') }))
  })
  it('creates still require created == request.time (createOk unchanged)', async () => {
    await assertSucceeds(setDoc(doc(as(EXEC), 'crm_tasks/new1'), task({ created: serverTimestamp() })))
    await assertFails(setDoc(doc(as(EXEC), 'crm_tasks/new2'), task()))
    await assertFails(setDoc(doc(as(EXEC), 'crm_tasks/new3'), task({ created: CREATED })))
  })
})
