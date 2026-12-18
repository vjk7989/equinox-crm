import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const ADMIN = 'boss@example.com'
const EXEC = 'exec@example.com'
let env
const as = email => env.authenticatedContext(email, { email, email_verified: true }).firestore()
const seed = fn => env.withSecurityRulesDisabled(async ctx => fn(ctx.firestore()))
const base = { config: '3BHK', exec: 'E', execEmail: EXEC, phone: '9876543210', created: new Date('2026-01-01') }

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park', firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') } })
})
afterAll(async () => { await env?.cleanup() })
beforeEach(async () => {
  await env.clearFirestore()
  await seed(async db => {
    await setDoc(doc(db, `allowlist/${ADMIN}`), { role: 'admin' })
    await setDoc(doc(db, `allowlist/${EXEC}`), { role: 'executive' })
    await setDoc(doc(db, 'crm_leads/src'), { ...base, firstSource: 'Google', medium: 'cpc', campaign: 'launch', landingPage: '/lp' })
    await setDoc(doc(db, 'crm_leads/bare'), base)
  })
})

describe('original-source fields are server-only', () => {
  for (const field of ['firstSource', 'firstSourceAt', 'medium', 'campaign', 'adName', 'term', 'landingPage', 'referrer']) {
    it(`exec cannot change or add ${field}`, async () => {
      await assertFails(updateDoc(doc(as(EXEC), 'crm_leads/src'), { [field]: 'x' }))
      await assertFails(updateDoc(doc(as(EXEC), 'crm_leads/bare'), { [field]: 'x' }))
    })
  }
  it('admin cannot change firstSource either', async () => {
    await assertFails(updateDoc(doc(as(ADMIN), 'crm_leads/src'), { firstSource: 'Meta' }))
  })
  it('a client cannot create a lead carrying them', async () => {
    await assertFails(setDoc(doc(as(EXEC), 'crm_leads/new'), { ...base, created: serverTimestamp(), firstSource: 'Google' }))
    await assertSucceeds(setDoc(doc(as(EXEC), 'crm_leads/new2'), { ...base, created: serverTimestamp() }))
  })
  it('other fields on the same lead stay editable', async () => {
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_leads/src'), { config: '4BHK' }))
  })
})

describe('custom values and updatedBy', () => {
  const big = n => Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, 'v']))
  it('accepts a custom map up to 100 keys on leads, refuses more or a non-map', async () => {
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_leads/bare'), { custom: big(100), updatedBy: EXEC }))
    await assertFails(updateDoc(doc(as(EXEC), 'crm_leads/bare'), { custom: big(101), updatedBy: EXEC }))
    await assertFails(updateDoc(doc(as(EXEC), 'crm_leads/bare'), { custom: 'x', updatedBy: EXEC }))
    await assertFails(setDoc(doc(as(EXEC), 'crm_leads/new'), { ...base, created: serverTimestamp(), custom: big(101) }))
  })
  it('applies the same limit to deals', async () => {
    await seed(db => setDoc(doc(db, 'crm_deals/d1'), { execEmail: EXEC, created: new Date('2026-01-01') }))
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_deals/d1'), { custom: big(5) }))
    await assertFails(updateDoc(doc(as(EXEC), 'crm_deals/d1'), { custom: big(101), updatedBy: EXEC }))
  })
  it('a field-path update of one custom key is accepted, reserved keys and the 101st key are not', async () => {
    await seed(db => setDoc(doc(db, 'crm_leads/cf'), { ...base, custom: big(100) }))
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_leads/cf'), { 'custom.k5': 'changed', updatedBy: EXEC }))
    await assertFails(updateDoc(doc(as(EXEC), 'crm_leads/cf'), { 'custom.extra': 'x', updatedBy: EXEC }))
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_leads/bare'), { 'custom.fundingSource': 'self', updatedBy: EXEC }))
    await assertFails(updateDoc(doc(as(EXEC), 'crm_leads/bare'), { 'custom.constructor': 'x', updatedBy: EXEC }))
  })
  it('changing custom needs updatedBy to be the editor, even when another user is stamped', async () => {
    await seed(db => setDoc(doc(db, 'crm_leads/stale2'), { ...base, updatedBy: ADMIN, custom: { a: 'x' } }))
    await assertFails(updateDoc(doc(as(EXEC), 'crm_leads/stale2'), { 'custom.a': 'y' }))
    await assertFails(updateDoc(doc(as(EXEC), 'crm_leads/stale2'), { custom: { a: 'y' } }))
    await assertFails(updateDoc(doc(as(EXEC), 'crm_leads/stale2'), { 'custom.a': 'y', updatedBy: 'system:revert' }))
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_leads/stale2'), { 'custom.a': 'y', updatedBy: EXEC }))
    await assertFails(updateDoc(doc(as(EXEC), 'crm_leads/bare'), { 'custom.a': 'y' }))
  })
  it('updatedBy must be the signed-in user', async () => {
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_leads/bare'), { config: '2BHK', updatedBy: EXEC }))
    await assertFails(updateDoc(doc(as(EXEC), 'crm_leads/bare'), { config: '2BHK', updatedBy: ADMIN }))
  })
  it('a stale updatedBy of another user does not block an unrelated edit', async () => {
    await seed(db => setDoc(doc(db, 'crm_leads/stale'), { ...base, updatedBy: ADMIN }))
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_leads/stale'), { config: '2BHK' }))
  })
  it('lastContactAt is server-only', async () => {
    await assertFails(updateDoc(doc(as(EXEC), 'crm_leads/bare'), { lastContactAt: '2026-01-01' }))
  })
})
