import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { doc, setDoc } from 'firebase/firestore'
import { deleteObject, getBytes, ref, uploadBytes } from 'firebase/storage'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const PROJECT_ID = 'demo-regal-park'
const MEMBER = 'member@example.com'
const STRANGER = 'stranger@example.com'
const MB = 1024 * 1024
const PATH = 'call-recordings/L1/a.mp3'

// `npm run test:rules` starts only the firestore emulator; these need `--only firestore,storage`.
describe.skipIf(!process.env.FIREBASE_STORAGE_EMULATOR_HOST)('storage.rules call-recordings', () => {
  let env

  const storageOf = (email, emailVerified = true) =>
    env.authenticatedContext(email, { email, email_verified: emailVerified }).storage()
  const upload = (storage, path, size, contentType) => uploadBytes(ref(storage, path), new Uint8Array(size), { contentType })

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
    await env.withSecurityRulesDisabled(context => setDoc(doc(context.firestore(), 'allowlist', MEMBER), { role: 'member' }))
  })

  it('listed user uploads audio/mpeg under 20 MB', async () => {
    await assertSucceeds(upload(storageOf(MEMBER), PATH, 1024, 'audio/mpeg'))
  })

  it('exactly 20 MB is accepted, 20 MB + 1 byte is denied', async () => {
    await assertSucceeds(upload(storageOf(MEMBER), 'call-recordings/L1/max.mp3', 20 * MB, 'audio/mpeg'))
    await assertFails(upload(storageOf(MEMBER), 'call-recordings/L1/over.mp3', 20 * MB + 1, 'audio/mpeg'))
  })

  it('non-audio content type is denied', async () => {
    await assertFails(upload(storageOf(MEMBER), 'call-recordings/L1/a.png', 1024, 'image/png'))
  })

  it('unlisted verified user is denied upload and read', async () => {
    await assertFails(upload(storageOf(STRANGER), PATH, 1024, 'audio/mpeg'))
    await env.withSecurityRulesDisabled(context => uploadBytes(ref(context.storage(), PATH), new Uint8Array(8), { contentType: 'audio/mpeg' }))
    await assertFails(getBytes(ref(storageOf(STRANGER), PATH)))
  })

  it('unverified allowlisted user is denied', async () => {
    await assertFails(upload(storageOf(MEMBER, false), PATH, 1024, 'audio/mpeg'))
  })

  it('unauthenticated is denied', async () => {
    await assertFails(upload(env.unauthenticatedContext().storage(), PATH, 1024, 'audio/mpeg'))
  })

  it('owner without allowlist doc uploads, mixed-case member email works', async () => {
    await assertSucceeds(upload(storageOf('info@sterlitee.com'), 'call-recordings/L2/o.mp3', 1024, 'audio/mpeg'))
    await assertSucceeds(upload(storageOf('Member@Example.com'), 'call-recordings/L2/m.mp3', 1024, 'audio/wav'))
  })

  it('listed user reads and deletes an existing recording', async () => {
    await env.withSecurityRulesDisabled(context => uploadBytes(ref(context.storage(), PATH), new Uint8Array(8), { contentType: 'audio/mpeg' }))
    await assertSucceeds(getBytes(ref(storageOf(MEMBER), PATH)))
    await assertSucceeds(deleteObject(ref(storageOf(MEMBER), PATH)))
  })

  it('paths outside call-recordings/{leadId}/{file} are denied', async () => {
    await assertFails(upload(storageOf(MEMBER), 'other/L1/a.mp3', 1024, 'audio/mpeg'))
    await assertFails(upload(storageOf(MEMBER), 'call-recordings/a.mp3', 1024, 'audio/mpeg'))
    await assertFails(upload(storageOf(MEMBER), 'call-recordings/L1/sub/a.mp3', 1024, 'audio/mpeg'))
  })
})
