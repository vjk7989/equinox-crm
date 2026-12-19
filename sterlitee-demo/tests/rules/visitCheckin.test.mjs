import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { addDoc, collection, deleteDoc, doc, getDocs, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const PROJECT_ID = 'demo-regal-park'
const OWNER = 'info@sterlitee.com'
const ADMIN = 'boss@example.com'
const MANAGER = 'manager@example.com'
const EXEC = 'exec@example.com'
const OTHER = 'other@example.com'
const ACCOUNTS = 'acc@example.com'
const STRANGER = 'nobody@example.com'

let env
const as = (email, verified = true) => env.authenticatedContext(email, { email, email_verified: verified }).firestore()

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: PROJECT_ID, firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') } })
})
afterAll(async () => { await env?.cleanup() })
beforeEach(async () => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore()
    for (const [email, role] of [[ADMIN, 'admin'], [MANAGER, 'manager'], [EXEC, 'executive'], [OTHER, 'executive']]) await setDoc(doc(db, `allowlist/${email}`), { role })
    await setDoc(doc(db, 'crm_visits/V1'), { lead: 'Asha', status: 'Scheduled', execEmail: EXEC, created: new Date('2026-01-01') })
    await setDoc(doc(db, 'crm_visits/V2'), { lead: 'Ravi', status: 'Scheduled', execEmail: EXEC, created: new Date('2026-01-01'), checkedInAt: new Date('2026-01-02'), checkInBy: EXEC })
  })
})

const stamp = (email, extra = {}) => ({ checkedInAt: serverTimestamp(), checkInBy: email, ...extra })

describe('visit check-in', () => {
  it('the assigned executive can check in', async () => {
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_visits/V1'), stamp(EXEC)))
  })
  it('accepts an optional location', async () => {
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_visits/V1'), stamp(EXEC, { checkInLat: 12.97, checkInLng: 77.59 })))
  })
  it('another executive cannot check in to it', async () => {
    await assertFails(updateDoc(doc(as(OTHER), 'crm_visits/V1'), stamp(OTHER)))
  })
  it('the time must be server time and the name the signed-in user', async () => {
    await assertFails(updateDoc(doc(as(EXEC), 'crm_visits/V1'), stamp(EXEC, { checkedInAt: new Date('2020-01-01') })))
    await assertFails(updateDoc(doc(as(EXEC), 'crm_visits/V1'), stamp(ADMIN)))
  })
  it('rejects an impossible location', async () => {
    await assertFails(updateDoc(doc(as(EXEC), 'crm_visits/V1'), stamp(EXEC, { checkInLat: 123 })))
    await assertFails(updateDoc(doc(as(EXEC), 'crm_visits/V1'), stamp(EXEC, { checkInLng: 'x' })))
  })
  it('a stamp is final: it cannot be changed, moved or cleared', async () => {
    await assertFails(updateDoc(doc(as(EXEC), 'crm_visits/V2'), stamp(EXEC)))
    await assertFails(updateDoc(doc(as(ADMIN), 'crm_visits/V2'), stamp(ADMIN)))
    await assertFails(updateDoc(doc(as(ADMIN), 'crm_visits/V2'), { checkedInAt: null }))
    await assertFails(updateDoc(doc(as(ADMIN), 'crm_visits/V2'), { checkInBy: ADMIN }))
  })
  it('other visit edits still work, also after check-in', async () => {
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_visits/V2'), { status: 'Completed', custom: { f1: 'good' } }))
  })
  it('a new visit cannot be created already checked in', async () => {
    await assertFails(setDoc(doc(as(EXEC), 'crm_visits/V3'), { lead: 'X', status: 'Scheduled', execEmail: EXEC, created: serverTimestamp(), checkedInAt: serverTimestamp(), checkInBy: EXEC }))
    await assertSucceeds(setDoc(doc(as(EXEC), 'crm_visits/V4'), { lead: 'X', status: 'Scheduled', execEmail: EXEC, created: serverTimestamp() }))
  })
})

describe('check-in only while the visit is open', () => {
  it('a completed, cancelled or no-show visit cannot be checked in; a rescheduled one can', async () => {
    await env.withSecurityRulesDisabled(async context => {
      const db = context.firestore()
      for (const [id, status] of [['C1', 'Completed'], ['C2', 'Cancelled'], ['C3', 'No-show'], ['C4', 'Rescheduled']]) await setDoc(doc(db, `crm_visits/${id}`), { lead: 'X', status, execEmail: EXEC, created: new Date('2026-01-01') })
    })
    for (const id of ['C1', 'C2', 'C3']) await assertFails(updateDoc(doc(as(EXEC), `crm_visits/${id}`), stamp(EXEC)))
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_visits/C4'), stamp(EXEC)))
  })
})
