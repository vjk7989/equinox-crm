import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { deleteDoc, doc, getDoc, setDoc, updateDoc } from 'firebase/firestore'
import { deleteObject, getBytes, ref, uploadBytes } from 'firebase/storage'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const OWNER = 'info@sterlitee.com'
const ADMIN = 'boss@example.com'
const MKT = 'mkt@example.com'
const EXEC = 'exec@example.com'
const GRE = 'gre@example.com'
const SERVER_ONLY = ['wa_bot_sessions/s', 'mail_outbox/o', 'mail_stats/2026-12-20', 'mail_optouts/k']
const MB = 1024 * 1024

let env
const as = email => env.authenticatedContext(email, { email, email_verified: true }).firestore()
const storageOf = email => env.authenticatedContext(email, { email, email_verified: true }).storage()
const upload = (email, name, size, contentType) => uploadBytes(ref(storageOf(email), `wa-bot/${name}`), new Uint8Array(size), { contentType })

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-regal-park',
    firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') },
    ...(process.env.FIREBASE_STORAGE_EMULATOR_HOST ? { storage: { rules: readFileSync(new URL('../../storage.rules', import.meta.url), 'utf8') } } : {}),
  })
})
afterAll(async () => { await env?.cleanup() })

beforeEach(async () => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore()
    for (const [email, role] of [[ADMIN, 'admin'], [MKT, 'manager'], [EXEC, 'executive'], [GRE, 'gre-desk']]) await setDoc(doc(db, `allowlist/${email}`), { role })
    await setDoc(doc(db, 'shared_documents/crm_settings'), { doc: { permissions: { marketingRoles: ['manager'] } } })
    for (const path of SERVER_ONLY) await setDoc(doc(db, path), { x: 1 })
    await setDoc(doc(db, 'integrations/mail'), { unsubscribeKey: 'secret' })
  })
})

describe('bot and mail collections (firestore.rules)', () => {
  for (const path of SERVER_ONLY) {
    it(`${path}: admin, owner and marketing read; staff and signed-out do not`, async () => {
      await assertSucceeds(getDoc(doc(as(ADMIN), path)))
      await assertSucceeds(getDoc(doc(as(OWNER), path)))
      await assertSucceeds(getDoc(doc(as(MKT), path)))
      await assertFails(getDoc(doc(as(EXEC), path)))
      await assertFails(getDoc(doc(as(GRE), path)))
      await assertFails(getDoc(doc(as('stranger@example.com'), path)))
      await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), path)))
    })
    it(`${path}: no client can create, update or delete, admin and owner included`, async () => {
      for (const email of [ADMIN, OWNER, MKT, EXEC]) {
        await assertFails(setDoc(doc(as(email), path), { y: 2 }))
        await assertFails(updateDoc(doc(as(email), path), { y: 2 }))
        await assertFails(deleteDoc(doc(as(email), path)))
        await assertFails(setDoc(doc(as(email), `${path.split('/')[0]}/brand-new`), { y: 2 }))
      }
    })
  }
  it('marketing role absent from settings means admin and owner only', async () => {
    await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), 'shared_documents/crm_settings'), { doc: {} }))
    for (const path of SERVER_ONLY) {
      await assertFails(getDoc(doc(as(MKT), path)))
      await assertSucceeds(getDoc(doc(as(ADMIN), path)))
    }
  })
  it('integrations/mail (the unsubscribe key) is unreadable and unwritable for everyone', async () => {
    for (const email of [ADMIN, OWNER, MKT, EXEC]) {
      await assertFails(getDoc(doc(as(email), 'integrations/mail')))
      await assertFails(setDoc(doc(as(email), 'integrations/mail'), { unsubscribeKey: 'x' }))
    }
    await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'integrations/mail')))
  })
})

describe.skipIf(!process.env.FIREBASE_STORAGE_EMULATOR_HOST)('wa-bot storage (storage.rules)', () => {
  beforeEach(async () => {
    await env.clearStorage()
    await env.withSecurityRulesDisabled(c => c.storage().ref('wa-bot/existing.png').put(new Uint8Array(10), { contentType: 'image/png' }))
  })

  it('admin, owner and marketing write allowed types within the size caps', async () => {
    for (const email of [ADMIN, OWNER, MKT]) {
      await assertSucceeds(upload(email, `${email}-a.png`, 1024, 'image/png'))
      await assertSucceeds(upload(email, `${email}-b.jpg`, 5 * MB, 'image/jpeg'))
      await assertSucceeds(upload(email, `${email}-c.mp4`, 16 * MB, 'video/mp4'))
      await assertSucceeds(upload(email, `${email}-d.pdf`, 20 * MB, 'application/pdf'))
    }
  })
  it('refuses over-size files and other types', async () => {
    await assertFails(upload(ADMIN, 'big.png', 5 * MB + 1, 'image/jpeg'))
    await assertFails(upload(ADMIN, 'big.mp4', 16 * MB + 1, 'video/mp4'))
    await assertFails(upload(ADMIN, 'big.pdf', 100 * MB + 1, 'application/pdf'))
    await assertFails(upload(ADMIN, 'x.svg', 100, 'image/svg+xml'))
    await assertFails(upload(ADMIN, 'x.html', 100, 'text/html'))
    await assertFails(upload(MKT, 'x.exe', 100, 'application/octet-stream'))
  })
  it('staff read but cannot write or delete; signed-out cannot read', async () => {
    await assertSucceeds(getBytes(ref(storageOf(EXEC), 'wa-bot/existing.png')))
    await assertFails(upload(EXEC, 'e.png', 100, 'image/png'))
    await assertFails(upload(GRE, 'e.png', 100, 'image/png'))
    await assertFails(deleteObject(ref(storageOf(EXEC), 'wa-bot/existing.png')))
    await assertFails(getBytes(ref(env.unauthenticatedContext().storage(), 'wa-bot/existing.png')))
    await assertFails(getBytes(ref(storageOf(GRE), 'wa-bot/existing.png')))
  })
  it('marketing can delete', async () => {
    await assertSucceeds(deleteObject(ref(storageOf(MKT), 'wa-bot/existing.png')))
  })
})
