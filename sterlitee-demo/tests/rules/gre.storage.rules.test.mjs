import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { doc, setDoc } from 'firebase/firestore'
import { getBytes, ref, uploadBytes } from 'firebase/storage'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const DESK = 'desk@example.com'
const ADMIN = 'boss@example.com'
const EXEC = 'exec@example.com'
const EXEC2 = 'exec2@example.com'
let env
const storageOf = email => env.authenticatedContext(email, { email, email_verified: true }).storage()
const read = (email, path) => getBytes(ref(storageOf(email), path))

describe.skipIf(!process.env.FIREBASE_STORAGE_EMULATOR_HOST)('storage.rules GRE desk', () => {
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
      for (const [e, role] of [[DESK, 'gre-desk'], [ADMIN, 'admin'], [EXEC, 'executive'], [EXEC2, 'executive']]) await setDoc(doc(ctx.firestore(), `allowlist/${e}`), { role })
      await setDoc(doc(ctx.firestore(), 'gre_checkins/c1'), { execEmail: EXEC })
      await ctx.storage().ref('gre-portraits/c1/portrait.jpg').put(new Uint8Array(10), { contentType: 'image/jpeg' })
      await ctx.storage().ref('call-recordings/l1/a.mp3').put(new Uint8Array(10), { contentType: 'audio/mpeg' })
    })
  })

  it('gre-desk reads no portraits or recordings and writes nothing', async () => {
    await assertFails(read(DESK, 'gre-portraits/c1/portrait.jpg'))
    await assertFails(read(DESK, 'call-recordings/l1/a.mp3'))
    await assertFails(uploadBytes(ref(storageOf(DESK), 'call-recordings/l1/b.mp3'), new Uint8Array(10), { contentType: 'audio/mpeg' }))
    await assertFails(uploadBytes(ref(storageOf(DESK), 'gre-portraits/c1/portrait.jpg'), new Uint8Array(10), { contentType: 'image/jpeg' }))
  })
  it('admin reads all portraits; an executive only where the check-in is theirs', async () => {
    await assertSucceeds(read(ADMIN, 'gre-portraits/c1/portrait.jpg'))
    await assertSucceeds(read(EXEC, 'gre-portraits/c1/portrait.jpg'))
    await assertFails(read(EXEC2, 'gre-portraits/c1/portrait.jpg'))
  })
  it('nobody writes portraits from the client', async () => {
    for (const who of [ADMIN, EXEC]) await assertFails(uploadBytes(ref(storageOf(who), 'gre-portraits/c1/portrait.jpg'), new Uint8Array(10), { contentType: 'image/jpeg' }))
  })
})
