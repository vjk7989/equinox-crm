import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { doc, setDoc } from 'firebase/firestore'
import { deleteObject, getBytes, ref, uploadBytes } from 'firebase/storage'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const ADMIN = 'boss@example.com'
const EXEC = 'exec@example.com'
const MB = 1024 * 1024
let env
const storageOf = email => env.authenticatedContext(email, { email, email_verified: true }).storage()
const upload = (email, path, size = 1024, contentType = 'image/png') => uploadBytes(ref(storageOf(email), path), new Uint8Array(size), { contentType })

describe.skipIf(!process.env.FIREBASE_STORAGE_EMULATOR_HOST)('storage.rules Phase 3 paths', () => {
  beforeAll(async () => {
    env = await initializeTestEnvironment({
      projectId: 'demo-regal-park',
      firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') },
      storage: { rules: readFileSync(new URL('../../storage.rules', import.meta.url), 'utf8') },
    })
  })
  afterAll(async () => { await env?.cleanup() })
  beforeEach(async () => {
    await env.clearFirestore()
    await env.clearStorage()
    await env.withSecurityRulesDisabled(async ctx => {
      await setDoc(doc(ctx.firestore(), `allowlist/${ADMIN}`), { role: 'admin' })
      await setDoc(doc(ctx.firestore(), `allowlist/${EXEC}`), { role: 'executive' })
      await ctx.storage().ref('villa-types/t1/plan.png').put(new Uint8Array(10), { contentType: 'image/png' })
      await ctx.storage().ref('cost-sheets/v-1/sheet.pdf').put(new Uint8Array(10), { contentType: 'application/pdf' })
    })
  })

  it('villa-types: staff read; only admin writes images or PDFs up to 15 MB', async () => {
    await assertSucceeds(getBytes(ref(storageOf(EXEC), 'villa-types/t1/plan.png')))
    await assertSucceeds(upload(ADMIN, 'villa-types/t1/new.png', 15 * MB))
    await assertSucceeds(upload(ADMIN, 'villa-types/t1/brochure.pdf', 1024, 'application/pdf'))
    await assertFails(upload(ADMIN, 'villa-types/t1/big.png', 15 * MB + 1))
    await assertFails(upload(ADMIN, 'villa-types/t1/x.txt', 1024, 'text/plain'))
    await assertFails(upload(EXEC, 'villa-types/t1/y.png'))
  })
  it('villa-types: only admin deletes', async () => {
    await assertFails(deleteObject(ref(storageOf(EXEC), 'villa-types/t1/plan.png')))
    await assertSucceeds(deleteObject(ref(storageOf(ADMIN), 'villa-types/t1/plan.png')))
  })
  it('cost-sheets: staff read, nobody writes', async () => {
    await assertSucceeds(getBytes(ref(storageOf(EXEC), 'cost-sheets/v-1/sheet.pdf')))
    await assertFails(upload(ADMIN, 'cost-sheets/v-1/new.pdf', 1024, 'application/pdf'))
    await assertFails(deleteObject(ref(storageOf(ADMIN), 'cost-sheets/v-1/sheet.pdf')))
  })
})
