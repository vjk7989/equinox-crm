import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { doc, setDoc } from 'firebase/firestore'
import { deleteObject, getBytes, ref, uploadBytes } from 'firebase/storage'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

// OA1 5b edge cases: custom/<entity>/<recordId>/<fieldId>/<file>.
const OWNER = 'info@sterlitee.com'
const ADMIN = 'boss@example.com'
const MGR = 'manager@example.com'
const EXEC = 'exec@example.com'
const EXEC2 = 'exec2@example.com'
const ACC = 'accounts@example.com'
const HR = 'hr@example.com'
const MB = 1024 * 1024
const PATH = 'custom/leads/L1/f1/brief.pdf'
let env
const storageOf = (email, verified = true) => env.authenticatedContext(email, { email, email_verified: verified }).storage()
const upload = (email, path, size = 1024) => uploadBytes(ref(storageOf(email), path), new Uint8Array(size), { contentType: 'application/pdf' })
const read = (email, path = PATH) => getBytes(ref(storageOf(email), path))
const seedDb = fn => env.withSecurityRulesDisabled(async ctx => fn(ctx.firestore()))
const putFile = path => env.withSecurityRulesDisabled(ctx => ctx.storage().ref(path).put(new Uint8Array(10), { contentType: 'application/pdf' }))

describe.skipIf(!process.env.FIREBASE_STORAGE_EMULATOR_HOST)('storage.rules custom-field files (oa1c)', () => {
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
    await seedDb(async db => {
      for (const [email, role] of [[ADMIN, 'admin'], [MGR, 'manager'], [EXEC, 'executive'], [EXEC2, 'executive'], [ACC, 'accounts'], [HR, 'hr']]) await setDoc(doc(db, `allowlist/${email}`), { role })
      await setDoc(doc(db, 'crm_leads/L1'), { execEmail: EXEC })
      await setDoc(doc(db, 'crm_leads/L2'), { execEmail: EXEC2 })
      await setDoc(doc(db, 'crm_leads/NOEXEC'), {})
      await setDoc(doc(db, 'crm_payments/P1'), { execEmail: EXEC })
    })
    await putFile(PATH)
    await putFile('custom/leads/L2/f1/other.pdf')
    await putFile('custom/payments/P1/f1/receipt.pdf')
  })

  describe('read', () => {
    it('owner, admin, manager and the assigned exec read', async () => {
      for (const who of [OWNER, ADMIN, MGR, EXEC]) await assertSucceeds(read(who))
    })
    it('an exec cannot read another exec\'s file, nor a file on an unassigned record', async () => {
      await assertFails(read(EXEC, 'custom/leads/L2/f1/other.pdf'))
      await assertFails(read(EXEC2))
      await putFile('custom/leads/NOEXEC/f1/a.pdf')
      await assertFails(read(EXEC, 'custom/leads/NOEXEC/f1/a.pdf'))
    })
    it('unlisted and unverified users are denied', async () => {
      await assertFails(read('stranger@example.com'))
      await assertFails(getBytes(ref(storageOf(EXEC, false), PATH)))
      await assertFails(getBytes(ref(env.unauthenticatedContext().storage(), PATH)))
    })
    it('a role that cannot read the lead (not in crmReadRoles) cannot read its file', async () => {
      await assertFails(read(HR))
    })
    it('narrowing crmReadRoles in settings also narrows file reads', async () => {
      await seedDb(db => setDoc(doc(db, 'shared_documents/crm_settings'), { doc: { permissions: { crmReadRoles: ['admin', 'manager'] } } }))
      await assertFails(read(EXEC))
    })
    it('payment files follow payment read access (admin/accounts/manager only)', async () => {
      await assertSucceeds(read(ACC, 'custom/payments/P1/f1/receipt.pdf'))
      await assertFails(read(EXEC, 'custom/payments/P1/f1/receipt.pdf'))
    })
    it('ownOnlyRoles from settings is honoured (manager made own-only)', async () => {
      await seedDb(db => setDoc(doc(db, 'shared_documents/crm_settings'), { doc: { permissions: { ownOnlyRoles: ['executive', 'manager'] } } }))
      await assertFails(read(MGR))
      await assertFails(read(EXEC2))
    })
    it('a file left behind after its record is deleted is not readable', async () => {
      await seedDb(async db => { const { deleteDoc } = await import('firebase/firestore'); await deleteDoc(doc(db, 'crm_leads/L1')) })
      await assertFails(read(MGR))
    })
  })

  describe('upload', () => {
    it('10 MB exactly is accepted and 10 MB + 1 refused, for manager and admin', async () => {
      for (const who of [MGR, ADMIN]) {
        await assertSucceeds(upload(who, `custom/leads/L1/f1/${who}-ok.pdf`, 10 * MB))
        await assertFails(upload(who, `custom/leads/L1/f1/${who}-big.pdf`, 10 * MB + 1))
      }
    })
    it('an empty file is accepted', async () => {
      await assertSucceeds(upload(MGR, 'custom/leads/L1/f1/empty.pdf', 0))
    })
    it('accounts, hr and an exec on another exec\'s record cannot upload', async () => {
      await assertFails(upload(ACC, 'custom/leads/L1/f1/a.pdf'))
      await assertFails(upload(HR, 'custom/leads/L1/f1/h.pdf'))
      await assertFails(upload(EXEC, 'custom/leads/L2/f1/x.pdf'))
    })
    it('overwriting an existing file obeys the same checks', async () => {
      await assertSucceeds(upload(EXEC, PATH, 2048))
      await assertFails(upload(EXEC2, PATH, 2048))
      await assertFails(upload(EXEC, PATH, 10 * MB + 1))
    })
    it('wrong path depth is refused', async () => {
      for (const path of ['custom/leads/L1/brief.pdf', 'custom/leads/L1/f1/sub/brief.pdf', 'custom/leads/brief.pdf', 'custom/L1/f1/brief.pdf', 'custom/brief.pdf']) await assertFails(upload(ADMIN, path))
    })
    it('entities outside the record list are refused, even when a doc exists', async () => {
      await seedDb(db => setDoc(doc(db, 'crm_calls/C1'), { execEmail: EXEC }))
      await assertFails(upload(ADMIN, 'custom/calls/C1/f1/a.pdf'))
      await assertFails(upload(ADMIN, 'custom/customers/L1/f1/a.pdf'))
      await assertFails(upload(ADMIN, 'custom/LEADS/L1/f1/a.pdf'))
    })
    it('a missing record is refused even for the owner', async () => {
      await assertFails(upload(OWNER, 'custom/leads/NOPE/f1/a.pdf'))
    })
  })

  describe('delete', () => {
    it('the assigned exec deletes; another exec and accounts do not', async () => {
      await assertFails(deleteObject(ref(storageOf(EXEC2), PATH)))
      await assertFails(deleteObject(ref(storageOf(ACC), PATH)))
      await assertSucceeds(deleteObject(ref(storageOf(EXEC), PATH)))
    })
  })
})
