import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { doc, setDoc } from 'firebase/firestore'
import { deleteObject, getBytes, ref, uploadBytes } from 'firebase/storage'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const PROJECT_ID = 'demo-regal-park'
const OWNER = 'info@sterlitee.com'
const HR = 'hr@example.com'
const ADMIN = 'boss@example.com'
const EMP = 'emp@example.com'
const STRANGER = 'stranger@example.com'
const MB = 1024 * 1024
const PATH = 'hr/notices/N1/policy.pdf'

describe.skipIf(!process.env.FIREBASE_STORAGE_EMULATOR_HOST)('storage.rules hr/notices', () => {
  let env

  const storageOf = email => env.authenticatedContext(email, { email, email_verified: true }).storage()
  const upload = (email, path = PATH, size = 1024, contentType = 'application/pdf') => uploadBytes(ref(storageOf(email), path), new Uint8Array(size), { contentType })

  beforeAll(async () => {
    env = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') },
      storage: { rules: readFileSync(new URL('../../storage.rules', import.meta.url), 'utf8') },
    })
  })

  afterAll(async () => {
    await env?.cleanup()
  })

  beforeEach(async () => {
    await env.clearFirestore()
    await env.clearStorage()
    await env.withSecurityRulesDisabled(async context => {
      for (const [email, role] of [[HR, 'hr'], [ADMIN, 'admin'], [EMP, 'sales']]) await setDoc(doc(context.firestore(), 'allowlist', email), { role })
    })
  })

  it('HR, admin and owner upload a PDF', async () => {
    for (const email of [HR, ADMIN, OWNER]) await assertSucceeds(upload(email, `hr/notices/N1/${email}.pdf`))
  })

  it('size: exactly 10 MB ok, 10 MB + 1 byte denied', async () => {
    await assertSucceeds(upload(HR, 'hr/notices/N1/max.pdf', 10 * MB))
    await assertFails(upload(HR, 'hr/notices/N1/over.pdf', 10 * MB + 1))
  })

  it.each(['image/png', 'application/msword', 'text/html', 'application/pdfx'])('content type %s is denied', async contentType => {
    await assertFails(upload(HR, 'hr/notices/N1/x.pdf', 1024, contentType))
  })

  it('staff cannot upload or delete', async () => {
    await assertFails(upload(EMP))
    await env.withSecurityRulesDisabled(context => uploadBytes(ref(context.storage(), PATH), new Uint8Array(8), { contentType: 'application/pdf' }))
    await assertFails(deleteObject(ref(storageOf(EMP), PATH)))
    await assertSucceeds(deleteObject(ref(storageOf(HR), PATH)))
  })

  it('listed users read; unlisted and signed-out do not', async () => {
    await env.withSecurityRulesDisabled(context => uploadBytes(ref(context.storage(), PATH), new Uint8Array(8), { contentType: 'application/pdf' }))
    await assertSucceeds(getBytes(ref(storageOf(EMP), PATH)))
    await assertFails(getBytes(ref(storageOf(STRANGER), PATH)))
    await assertFails(getBytes(ref(env.unauthenticatedContext().storage(), PATH)))
  })
})
