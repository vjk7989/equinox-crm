import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { collection, deleteDoc, doc, getDoc, getDocs, setDoc, updateDoc } from 'firebase/firestore'
import { deleteObject, getMetadata, ref, uploadBytes } from 'firebase/storage'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const PROJECT_ID = 'demo-regal-park'
const OWNER = 'info@sterlitee.com'
const ADMIN = 'boss@example.com'
const ACCOUNTS = 'acc@example.com'
const EXEC = 'exec@example.com'
const AUDITOR = 'auditor@example.com'
const DESK_ROLES = ['crm_partners', 'attribution_log']
const SERVER_ONLY = ['partner_keys', 'partner_registrations', 'partner_access_log', 'partner_logins', 'lead_partners', 'agency_contracts', 'agency_targets', 'agency_claims']

let env
const claims = (email, extra = {}) => ({ email, email_verified: true, ...extra })
const as = (email, extra) => env.authenticatedContext(email, claims(email, extra)).firestore()
const files = (email, extra) => env.authenticatedContext(email, claims(email, extra)).storage()
const settings = doc_ => env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), 'shared_documents/crm_settings'), { doc: doc_ }))
const pdf = () => new Uint8Array([37, 80, 68, 70])
const upload = (email, name, type = 'application/pdf', extra) => uploadBytes(ref(files(email, extra), `partners/p1/${name}`), pdf(), { contentType: type })

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') },
    storage: { rules: readFileSync(new URL('../../storage.rules', import.meta.url), 'utf8') },
  })
})
afterAll(async () => { await env?.cleanup() })
beforeEach(async () => {
  await env.clearFirestore()
  await env.clearStorage()
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore()
    for (const [email, role] of [[ADMIN, 'admin'], [ACCOUNTS, 'accounts'], [EXEC, 'executive'], [AUDITOR, 'auditor']]) await setDoc(doc(db, `allowlist/${email}`), { role })
    for (const c of [...DESK_ROLES, ...SERVER_ONLY]) await setDoc(doc(db, `${c}/x1`), { name: 'row' })
    await uploadBytes(ref(context.storage(), 'partners/p1/seed.pdf'), pdf(), { contentType: 'application/pdf' })
  })
})

const reads = async (email, allowed, extra) => {
  const check = allowed ? assertSucceeds : assertFails
  for (const c of DESK_ROLES) {
    await check(getDoc(doc(as(email, extra), `${c}/x1`)))
    await check(getDocs(collection(as(email, extra), c)))
  }
  await check(getMetadata(ref(files(email, extra), 'partners/p1/seed.pdf')))
}

describe('partner registry: the commission permission', () => {
  it('default settings: admin, owner and accounts read; others cannot', async () => {
    for (const email of [ADMIN, OWNER, ACCOUNTS]) await reads(email, true)
    for (const email of [EXEC, AUDITOR]) await reads(email, false)
  })
  it('needs both a finance role and the commission list, as the server does', async () => {
    await settings({ permissions: { financeRoles: ['accounts', 'auditor'] }, finance: { roles: { commission: ['auditor', 'executive'] } } })
    await reads(AUDITOR, true)
    await reads(ACCOUNTS, false)
    await reads(EXEC, false)
    await reads(ADMIN, true)
  })
  it('nobody writes the records from the client', async () => {
    for (const c of DESK_ROLES) {
      for (const email of [ADMIN, OWNER, ACCOUNTS]) {
        await assertFails(setDoc(doc(as(email), `${c}/new`), { a: 1 }))
        await assertFails(updateDoc(doc(as(email), `${c}/x1`), { a: 1 }))
        await assertFails(deleteDoc(doc(as(email), `${c}/x1`)))
      }
    }
  })
  it('server-only collections are closed to everyone', async () => {
    for (const c of SERVER_ONLY) {
      for (const email of [ADMIN, OWNER, ACCOUNTS]) {
        await assertFails(getDoc(doc(as(email), `${c}/x1`)))
        await assertFails(setDoc(doc(as(email), `${c}/new`), { a: 1 }))
      }
    }
  })
  it('portal tokens are refused, even with a staff email', async () => {
    for (const extra of [{ portalPartnerId: 'p1' }, { portalCustomerId: 'c1' }]) {
      await reads(ADMIN, false, extra)
      await assertFails(upload(ADMIN, 'portal.pdf', 'application/pdf', extra))
      await assertFails(setDoc(doc(as(ADMIN, extra), 'activity_log/a1'), { email: ADMIN }))
      await assertFails(getDoc(doc(as(ADMIN, extra), `allowlist/${ADMIN}`)))
    }
  })
})

describe('partner files', () => {
  it('the desk adds new files of the allowed types only', async () => {
    await assertSucceeds(upload(ACCOUNTS, 'a.pdf'))
    await assertSucceeds(upload(ADMIN, 'b.jpg', 'image/jpeg'))
    await assertFails(upload(ACCOUNTS, 'c.html', 'text/html'))
    await assertFails(upload(EXEC, 'd.pdf'))
  })
  it('a stored file is never replaced or deleted', async () => {
    await assertFails(upload(ADMIN, 'seed.pdf'))
    await assertFails(deleteObject(ref(files(ADMIN), 'partners/p1/seed.pdf')))
  })
})
