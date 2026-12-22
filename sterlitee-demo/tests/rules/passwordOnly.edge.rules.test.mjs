import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { addDoc, collection, doc, getDoc, setDoc, updateDoc } from 'firebase/firestore'
import { getBytes, ref, uploadBytes } from 'firebase/storage'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const PROJECT_ID = 'demo-regal-park'
const OWNER = 'info@sterlitee.com'
const ADMIN = 'boss@example.com'
const MEMBER = 'member@example.com'
const PEOPLE = [OWNER, ADMIN, MEMBER]
const AUDIO = 'call-recordings/L1/a.mp3'
const withStorage = !!process.env.FIREBASE_STORAGE_EMULATOR_HOST
const rules = name => readFileSync(new URL(`../../${name}`, import.meta.url), 'utf8')

let env
const session = (email, provider, claims = {}) => env.authenticatedContext(email, { email, email_verified: true, firebase: { sign_in_provider: provider }, ...claims })
const blocked = email => session(email, 'google.com', { passwordOnly: true })

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: rules('firestore.rules') },
    ...(withStorage ? { storage: { rules: rules('storage.rules') } } : {}),
  })
})
afterAll(async () => { await env?.cleanup() })
beforeEach(async () => {
  await env.clearFirestore()
  if (withStorage) await env.clearStorage()
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore()
    await setDoc(doc(db, 'allowlist', ADMIN), { role: 'admin' })
    await setDoc(doc(db, 'allowlist', MEMBER), { role: 'member' })
    await setDoc(doc(db, 'shared_documents', 'access'), { version: 1 })
    await setDoc(doc(db, 'activity_log', 'e1'), { email: MEMBER, event: 'login' })
    for (const email of PEOPLE) {
      await setDoc(doc(db, 'notifications', email), { toEmail: email, read: false })
      await setDoc(doc(db, 'hr_employees', email), { email })
      await setDoc(doc(db, 'hr_private', email), { email })
    }
  })
})

const READS = email => [`allowlist/${email}`, `notifications/${email}`, `hr_employees/${email}`, `hr_private/${email}`]

describe('firestore.rules and the passwordOnly claim', () => {
  it.each(PEOPLE)('%s: a blocked Google token reads and writes nothing', async email => {
    const db = blocked(email).firestore()
    for (const path of [...READS(email), 'shared_documents/access', 'activity_log/e1']) await assertFails(getDoc(doc(db, path)))
    await assertFails(updateDoc(doc(db, `notifications/${email}`), { read: true }))
    await assertFails(addDoc(collection(db, 'activity_log'), { email, event: 'login' }))
    await assertFails(setDoc(doc(db, `hr_presence/${email}_2026-12-22`), { email, date: '2026-12-22', firstPing: 1, lastPing: 1 }))
    await assertFails(setDoc(doc(db, 'allowlist/new@example.com'), { role: 'admin' }))
  })

  it.each(PEOPLE.flatMap(email => [
    [email, 'google.com', {}],
    [email, 'google.com', { passwordOnly: false }],
    [email, 'password', { passwordOnly: true }],
    [email, 'custom', { passwordOnly: true }],
  ]))('%s signed in with %s and %o keeps access', async (email, provider, claims) => {
    const db = session(email, provider, claims).firestore()
    for (const path of READS(email)) await assertSucceeds(getDoc(doc(db, path)))
    await assertSucceeds(updateDoc(doc(db, `notifications/${email}`), { read: true }))
    await assertSucceeds(addDoc(collection(db, 'activity_log'), { email, event: 'login' }))
    const write = setDoc(doc(db, 'allowlist/new@example.com'), { role: 'member' })
    await (email === MEMBER ? assertFails(write) : assertSucceeds(write))
  })

  it('usernames stay closed to every client session', async () => {
    for (const provider of ['google.com', 'custom']) await assertFails(getDoc(doc(session(OWNER, provider).firestore(), 'usernames/boss')))
  })
})

describe.skipIf(!withStorage)('storage.rules and the passwordOnly claim', () => {
  const upload = context => uploadBytes(ref(context.storage(), AUDIO), new Uint8Array(16), { contentType: 'audio/mpeg' })

  it.each(PEOPLE)('%s: a blocked Google token cannot upload or read', async email => {
    await assertFails(upload(blocked(email)))
    await env.withSecurityRulesDisabled(upload)
    await assertFails(getBytes(ref(blocked(email).storage(), AUDIO)))
  })

  it.each([['google.com', {}], ['google.com', { passwordOnly: false }], ['password', { passwordOnly: true }], ['custom', { passwordOnly: true }]])('%s with %o keeps access', async (provider, claims) => {
    for (const email of PEOPLE) {
      await assertSucceeds(upload(session(email, provider, claims)))
      await assertSucceeds(getBytes(ref(session(email, provider, claims).storage(), AUDIO)))
    }
  })
})
