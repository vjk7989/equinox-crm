import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { doc, setDoc } from 'firebase/firestore'
import { getBytes, ref, uploadBytes } from 'firebase/storage'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const EXEC = 'exec@example.com'
const EXEC2 = 'exec2@example.com'
const MGR = 'manager@example.com'
const ACC = 'accounts@example.com'
const MB = 1024 * 1024
const PATH = 'custom/leads/L1/f1/brief.pdf'
let env
const storageOf = email => env.authenticatedContext(email, { email, email_verified: true }).storage()
const upload = (email, path, size = 1024) => uploadBytes(ref(storageOf(email), path), new Uint8Array(size), { contentType: 'application/pdf' })

describe.skipIf(!process.env.FIREBASE_STORAGE_EMULATOR_HOST)('storage.rules custom-field files', () => {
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
      const db = ctx.firestore()
      for (const [email, role] of [[EXEC, 'executive'], [EXEC2, 'executive'], [MGR, 'manager'], [ACC, 'accounts']]) await setDoc(doc(db, `allowlist/${email}`), { role })
      await setDoc(doc(db, 'crm_leads/L1'), { execEmail: EXEC })
      await ctx.storage().ref(PATH).put(new Uint8Array(10), { contentType: 'application/pdf' })
    })
  })

  it('the owner and a manager read; another exec is denied', async () => {
    await assertSucceeds(getBytes(ref(storageOf(EXEC), PATH)))
    await assertSucceeds(getBytes(ref(storageOf(MGR), PATH)))
    await assertFails(getBytes(ref(storageOf(EXEC2), PATH)))
  })
  it('uploads: own record up to 10 MB only; accounts cannot upload', async () => {
    await assertSucceeds(upload(EXEC, 'custom/leads/L1/f1/new.pdf', 10 * MB))
    await assertFails(upload(EXEC, 'custom/leads/L1/f1/big.pdf', 10 * MB + 1))
    await assertFails(upload(EXEC2, 'custom/leads/L1/f1/x.pdf'))
    await assertFails(upload(ACC, 'custom/leads/L1/f1/y.pdf'))
  })
  it('refuses paths for records that do not exist', async () => {
    await assertFails(upload(MGR, 'custom/leads/NOPE/f1/z.pdf'))
  })
})
