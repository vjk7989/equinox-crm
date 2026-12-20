import { readFileSync } from 'node:fs'
import { assertFails, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { doc, setDoc } from 'firebase/firestore'
import { deleteObject, getBytes, ref, uploadBytes } from 'firebase/storage'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const ADMIN = 'boss@example.com'
const SEEDED = ['crm-customers/C1/kyc/0/pan/f.pdf', 'crm-documents/B1/receipt-R1.pdf']
let env
const storageOf = (email, claims = {}) => env.authenticatedContext(email, { email, email_verified: true, ...claims }).storage()

describe.skipIf(!process.env.FIREBASE_STORAGE_EMULATOR_HOST)('storage.rules Phase 4 paths', () => {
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
      for (const path of SEEDED) await ctx.storage().ref(path).put(new Uint8Array(10), { contentType: 'application/pdf' })
    })
  })

  it('no client reads or writes KYC files or documents, admin included', async () => {
    for (const storage of [storageOf(ADMIN), storageOf('C1@buyer.com', { portalCustomerId: 'C1' })]) {
      for (const path of SEEDED) {
        await assertFails(getBytes(ref(storage, path)))
        await assertFails(deleteObject(ref(storage, path)))
      }
      await assertFails(uploadBytes(ref(storage, 'crm-customers/C1/kyc/0/aadhaar/new.pdf'), new Uint8Array(5), { contentType: 'application/pdf' }))
      await assertFails(uploadBytes(ref(storage, 'crm-documents/B1/new.pdf'), new Uint8Array(5), { contentType: 'application/pdf' }))
    }
  })
  it('unauthenticated callers get nothing either', async () => {
    const storage = env.unauthenticatedContext().storage()
    for (const path of SEEDED) await assertFails(getBytes(ref(storage, path)))
  })
})
