import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { deleteField, doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

// OA1 edge cases (5a, 5b): server-only original-source fields, updatedBy stamp, custom map shape on every crm_* collection.
const OWNER = 'info@sterlitee.com'
const ADMIN = 'boss@example.com'
const MGR = 'mgr@example.com'
const ACC = 'acc@example.com'
const EXEC = 'exec@example.com'
const LOCKED = ['firstSource', 'firstSourceAt', 'medium', 'campaign', 'adName', 'term', 'landingPage', 'referrer', 'lastContactAt']
let env
const as = email => env.authenticatedContext(email, { email, email_verified: true }).firestore()
const seed = fn => env.withSecurityRulesDisabled(async ctx => fn(ctx.firestore()))
const base = { config: '3BHK', exec: 'E', execEmail: EXEC, phone: '9876543210', created: new Date('2026-01-01') }
const fresh = extra => ({ ...base, created: serverTimestamp(), ...extra })
// Refused by the rules, or already by the SDK (Firestore reserves __name__-style field names).
const refused = async write => {
  try { await assertFails(write()) } catch (error) { if (error?.code !== 'invalid-argument') throw error }
}
const keys = n => Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, 'v']))

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park', firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') } })
})
afterAll(async () => { await env?.cleanup() })
beforeEach(async () => {
  await env.clearFirestore()
  await seed(async db => {
    for (const [email, role] of [[ADMIN, 'admin'], [MGR, 'manager'], [ACC, 'accounts'], [EXEC, 'executive']]) await setDoc(doc(db, `allowlist/${email}`), { role })
    await setDoc(doc(db, 'crm_leads/full'), { ...base, ...Object.fromEntries(LOCKED.map(field => [field, 'orig'])) })
    await setDoc(doc(db, 'crm_leads/bare'), base)
  })
})

describe('5a: locked source fields, every role', () => {
  for (const who of [OWNER, ADMIN, MGR, EXEC]) {
    for (const field of LOCKED) {
      it(`${who} cannot add, change or delete ${field}`, async () => {
        await assertFails(updateDoc(doc(as(who), 'crm_leads/bare'), { [field]: 'x' }))
        await assertFails(updateDoc(doc(as(who), 'crm_leads/full'), { [field]: 'changed' }))
        await assertFails(updateDoc(doc(as(who), 'crm_leads/full'), { [field]: deleteField() }))
        await assertFails(updateDoc(doc(as(who), 'crm_leads/full'), { [field]: null }))
      })
    }
    it(`${who} cannot create a lead carrying any locked field, even empty`, async () => {
      for (const field of LOCKED) {
        await assertFails(setDoc(doc(as(who), `crm_leads/n-${field}`), fresh({ [field]: 'x' })))
        await assertFails(setDoc(doc(as(who), `crm_leads/e-${field}`), fresh({ [field]: '' })))
      }
    })
  }
  it('rewriting the same locked values with setDoc is not a change and is allowed', async () => {
    await assertSucceeds(setDoc(doc(as(ADMIN), 'crm_leads/full'), { ...base, ...Object.fromEntries(LOCKED.map(field => [field, 'orig'])), config: '4BHK' }))
  })
  it('a setDoc that silently drops the locked fields is refused', async () => {
    await assertFails(setDoc(doc(as(ADMIN), 'crm_leads/full'), { ...base, config: '4BHK' }))
  })
  it('an unrelated edit on a lead with locked fields still works for the exec', async () => {
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_leads/full'), { config: '2BHK', updatedBy: EXEC }))
  })
})

describe('5a: updatedBy', () => {
  it('create: only the signer\'s own email', async () => {
    await assertSucceeds(setDoc(doc(as(EXEC), 'crm_leads/c1'), fresh({ updatedBy: EXEC })))
    await assertFails(setDoc(doc(as(EXEC), 'crm_leads/c2'), fresh({ updatedBy: ADMIN })))
    await assertFails(setDoc(doc(as(EXEC), 'crm_leads/c3'), fresh({ updatedBy: '' })))
    await assertFails(setDoc(doc(as(EXEC), 'crm_leads/c4'), fresh({ updatedBy: null })))
  })
  it('update: empty, null, other user and admin spoofing an exec are refused', async () => {
    for (const updatedBy of ['', null, ADMIN, 'EXEC@EXAMPLE.COM ']) await assertFails(updateDoc(doc(as(EXEC), 'crm_leads/bare'), { config: '2BHK', updatedBy }))
    await assertFails(updateDoc(doc(as(ADMIN), 'crm_leads/bare'), { config: '2BHK', updatedBy: EXEC }))
    await assertSucceeds(updateDoc(doc(as(ADMIN), 'crm_leads/bare'), { config: '2BHK', updatedBy: ADMIN }))
  })
  it('applies to other crm_* collections too', async () => {
    await seed(db => setDoc(doc(db, 'crm_deals/d1'), { execEmail: EXEC, created: new Date('2026-01-01') }))
    await assertFails(updateDoc(doc(as(EXEC), 'crm_deals/d1'), { updatedBy: MGR }))
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_deals/d1'), { updatedBy: EXEC }))
  })
})

describe('5b: custom map on every crm_* collection', () => {
  const docs = {
    crm_leads: { who: EXEC, data: base },
    crm_deals: { who: EXEC, data: { execEmail: EXEC, created: new Date('2026-01-01') } },
    crm_visits: { who: EXEC, data: { execEmail: EXEC, created: new Date('2026-01-01') } },
    crm_tasks: { who: EXEC, data: { execEmail: EXEC, created: new Date('2026-01-01') } },
    crm_payments: { who: ACC, data: { execEmail: EXEC, created: new Date('2026-01-01') } },
  }
  beforeEach(async () => {
    await seed(async db => {
      for (const [col, { data }] of Object.entries(docs)) await setDoc(doc(db, `${col}/r1`), data)
      await setDoc(doc(db, 'crm_units/a1'), { unitNo: 'A 1', plotArea: 200, execEmail: '', created: new Date('2026-01-01') })
    })
  })
  const targets = [...Object.entries(docs).map(([col, { who }]) => [`${col}/r1`, who]), ['crm_units/a1', MGR]]
  for (const [path, who] of targets) {
    it(`${path}: 100 keys ok, 101 refused, empty map ok`, async () => {
      await assertSucceeds(updateDoc(doc(as(who), path), { custom: {}, updatedBy: who }))
      await assertSucceeds(updateDoc(doc(as(who), path), { custom: keys(100), updatedBy: who }))
      await assertFails(updateDoc(doc(as(who), path), { custom: keys(101), updatedBy: who }))
    })
    it(`${path}: custom as list, string, number, bool or null is refused`, async () => {
      for (const custom of [['a'], 'x', 1, true, null]) await assertFails(updateDoc(doc(as(who), path), { custom, updatedBy: who }))
    })
    it(`${path}: removing custom entirely is allowed`, async () => {
      await seed(db => updateDoc(doc(db, path), { custom: { a: 1 } }))
      await assertSucceeds(updateDoc(doc(as(who), path), { custom: deleteField(), updatedBy: who }))
    })
  }
  it('create with 101 keys or a list is refused on deals/visits/tasks', async () => {
    for (const col of ['crm_deals', 'crm_visits', 'crm_tasks']) {
      await assertFails(setDoc(doc(as(EXEC), `${col}/new`), { execEmail: EXEC, created: serverTimestamp(), custom: keys(101) }))
      await assertFails(setDoc(doc(as(EXEC), `${col}/new`), { execEmail: EXEC, created: serverTimestamp(), custom: [] }))
      await assertSucceeds(setDoc(doc(as(EXEC), `${col}/new`), { execEmail: EXEC, created: serverTimestamp(), custom: keys(100) }))
    }
  })
  it('a lead already at 100 keys may change a key but not gain a 101st by field path', async () => {
    await seed(db => setDoc(doc(db, 'crm_leads/r1'), { ...base, custom: keys(100) }))
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_leads/r1'), { 'custom.k99': 'v2', updatedBy: EXEC }))
    await assertFails(updateDoc(doc(as(EXEC), 'crm_leads/r1'), { 'custom.k100': 'v', updatedBy: EXEC }))
  })
  it('a lead custom change without updatedBy is refused', async () => {
    await assertFails(updateDoc(doc(as(EXEC), 'crm_leads/r1'), { 'custom.k1': 'v' }))
  })
  it('a legacy row already over 100 keys can only shrink', async () => {
    await seed(db => setDoc(doc(db, 'crm_leads/r1'), { ...base, custom: keys(101) }))
    await assertFails(updateDoc(doc(as(EXEC), 'crm_leads/r1'), { config: '2BHK' }))
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_leads/r1'), { 'custom.k100': deleteField(), updatedBy: EXEC }))
  })
  // Reserved names: the rules list and the server list (functions/src/crm/customFieldsLib.ts RESERVED) must agree.
  for (const key of ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable', 'toLocaleString', '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__']) {
    it(`reserved key ${key} is refused (map and field path)`, async () => {
      await refused(() => updateDoc(doc(as(ADMIN), 'crm_leads/bare'), { custom: { [key]: 'x' }, updatedBy: ADMIN }))
      await refused(() => updateDoc(doc(as(ADMIN), 'crm_leads/bare'), { [`custom.${key}`]: 'x', updatedBy: ADMIN }))
    })
  }
})
