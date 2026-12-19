import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { deleteField, doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

// OA2.10 edge cases for the crm_visits check-in stamp.
const ADMIN = 'boss@example.com'
const MANAGER = 'manager@example.com'
const EXEC = 'exec@example.com'
const ACCOUNTS = 'acc@example.com'

let env
const as = (email, verified = true) => env.authenticatedContext(email, { email, email_verified: verified }).firestore()

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park', firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') } })
})
afterAll(async () => { await env?.cleanup() })
beforeEach(async () => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore()
    for (const [email, role] of [[ADMIN, 'admin'], [MANAGER, 'manager'], [EXEC, 'executive'], [ACCOUNTS, 'accounts']]) await setDoc(doc(db, `allowlist/${email}`), { role })
    await setDoc(doc(db, 'crm_visits/V1'), { lead: 'Asha', status: 'Scheduled', execEmail: EXEC, created: new Date('2026-01-01') })
    await setDoc(doc(db, 'crm_visits/V2'), { lead: 'Ravi', status: 'Scheduled', execEmail: EXEC, created: new Date('2026-01-01'), checkedInAt: new Date('2026-01-02'), checkInBy: EXEC })
    await setDoc(doc(db, 'crm_visits/V3'), { lead: 'Done', status: 'Completed', execEmail: EXEC, created: new Date('2026-01-01') })
  })
})

const stamp = (email, extra = {}) => ({ checkedInAt: serverTimestamp(), checkInBy: email, ...extra })
const v1 = who => doc(as(who), 'crm_visits/V1')

describe('check-in location range', () => {
  it.each([[90, 180], [-90, -180], [0, 0], [12, 77]])('accepts lat %s, lng %s', async (lat, lng) => {
    await assertSucceeds(updateDoc(v1(EXEC), stamp(EXEC, { checkInLat: lat, checkInLng: lng })))
  })
  it('rejects lat 91 and lat -90.0001', async () => {
    await assertFails(updateDoc(v1(EXEC), stamp(EXEC, { checkInLat: 91, checkInLng: 0 })))
    await assertFails(updateDoc(v1(EXEC), stamp(EXEC, { checkInLat: -90.0001, checkInLng: 0 })))
  })
  it('rejects lng -181 and 180.5', async () => {
    await assertFails(updateDoc(v1(EXEC), stamp(EXEC, { checkInLat: 0, checkInLng: -181 })))
    await assertFails(updateDoc(v1(EXEC), stamp(EXEC, { checkInLat: 0, checkInLng: 180.5 })))
  })
  it('rejects NaN, Infinity, null and strings', async () => {
    await assertFails(updateDoc(v1(EXEC), stamp(EXEC, { checkInLat: Number.NaN, checkInLng: 0 })))
    await assertFails(updateDoc(v1(EXEC), stamp(EXEC, { checkInLat: 0, checkInLng: Number.NEGATIVE_INFINITY })))
    await assertFails(updateDoc(v1(EXEC), stamp(EXEC, { checkInLat: null })))
    await assertFails(updateDoc(v1(EXEC), stamp(EXEC, { checkInLat: '12.9' })))
  })
})

describe('check-in is once and final', () => {
  it('a location alone, without the stamp, is rejected', async () => {
    await assertFails(updateDoc(v1(EXEC), { checkInLat: 12, checkInLng: 77 }))
  })
  it('a location cannot be added after the check-in', async () => {
    await assertFails(updateDoc(doc(as(EXEC), 'crm_visits/V2'), { checkInLat: 12, checkInLng: 77 }))
  })
  it('a full overwrite that drops the stamp is rejected, also for admin', async () => {
    await assertFails(setDoc(doc(as(ADMIN), 'crm_visits/V2'), { lead: 'Ravi', status: 'Scheduled', execEmail: EXEC, created: new Date('2026-01-01') }))
    await assertFails(updateDoc(doc(as(ADMIN), 'crm_visits/V2'), { checkedInAt: deleteField(), checkInBy: deleteField() }))
  })
  it('checking in and completing in one write is allowed', async () => {
    await assertSucceeds(updateDoc(v1(EXEC), stamp(EXEC, { status: 'Completed' })))
  })
  it('the stamp needs both the time and the user', async () => {
    await assertFails(updateDoc(v1(EXEC), { checkedInAt: serverTimestamp() }))
    await assertFails(updateDoc(v1(EXEC), { checkInBy: EXEC }))
  })
  it('a manager checks in on an executive visit under their own name', async () => {
    await assertSucceeds(updateDoc(v1(MANAGER), stamp(MANAGER)))
  })
  it('accounts and unverified users cannot check in', async () => {
    await assertFails(updateDoc(v1(ACCOUNTS), stamp(ACCOUNTS)))
    await assertFails(updateDoc(doc(as(EXEC, false), 'crm_visits/V1'), stamp(EXEC)))
  })
  it('checkInBy in another letter case than the sign-in is rejected', async () => {
    await assertFails(updateDoc(v1(EXEC), stamp('Exec@Example.com')))
  })
  it('a visit cannot be created with only a location', async () => {
    await assertFails(setDoc(doc(as(EXEC), 'crm_visits/V9'), { lead: 'X', status: 'Scheduled', execEmail: EXEC, created: serverTimestamp(), checkInLat: 1, checkInLng: 1 }))
  })
})

describe('check-in only while open (server side)', () => {
  it('a completed visit cannot be checked in', async () => {
    await assertFails(updateDoc(doc(as(EXEC), 'crm_visits/V3'), stamp(EXEC)))
  })
})
