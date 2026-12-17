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
const PEER = 'peer@example.com'
const MGR = 'mgr@example.com'
const ACCOUNTS = 'accounts@example.com'
const CUSTOM = 'recruiter@example.com'
const MB = 1024 * 1024

describe.skipIf(!process.env.FIREBASE_STORAGE_EMULATOR_HOST)('storage.rules hr/**', () => {
  let env

  const storageOf = email => env.authenticatedContext(email, { email, email_verified: true }).storage()
  const upload = (email, path, size = 1024, contentType = 'application/pdf') => uploadBytes(ref(storageOf(email), path), new Uint8Array(size), { contentType })
  const serverPut = path => env.withSecurityRulesDisabled(context => uploadBytes(ref(context.storage(), path), new Uint8Array(8), { contentType: 'application/pdf' }))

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
      const db = context.firestore()
      for (const [email, role] of [[HR, 'hr'], [ADMIN, 'admin'], [EMP, 'sales'], [PEER, 'sales'], [MGR, 'sales'], [ACCOUNTS, 'accounts'], [CUSTOM, 'recruiter']]) {
        await setDoc(doc(db, 'allowlist', email), { role })
      }
      await setDoc(doc(db, 'hr_employees/E1'), { email: EMP, managerEmail: MGR })
    })
  })

  describe('hr/{empId}/documents', () => {
    it('HR, admin and owner upload', async () => {
      for (const email of [HR, ADMIN, OWNER]) await assertSucceeds(upload(email, `hr/E1/documents/${email}.pdf`))
    })

    it('size limit: exactly 10 MB ok, 10 MB + 1 byte denied', async () => {
      await assertSucceeds(upload(HR, 'hr/E1/documents/max.pdf', 10 * MB))
      await assertFails(upload(HR, 'hr/E1/documents/over.pdf', 10 * MB + 1))
    })

    it.each([['employee', EMP], ['manager', MGR], ['accounts', ACCOUNTS], ['custom role with HR page', CUSTOM]])('%s cannot upload', async (_label, email) => {
      await assertFails(upload(email, 'hr/E1/documents/a.pdf'))
    })

    it('self and HR read; peer, manager and custom role do not', async () => {
      await serverPut('hr/E1/documents/id.pdf')
      await assertSucceeds(getBytes(ref(storageOf(EMP), 'hr/E1/documents/id.pdf')))
      await assertSucceeds(getBytes(ref(storageOf(HR), 'hr/E1/documents/id.pdf')))
      for (const email of [PEER, MGR, CUSTOM]) await assertFails(getBytes(ref(storageOf(email), 'hr/E1/documents/id.pdf')))
    })

    it('employee cannot delete own document; HR can', async () => {
      await serverPut('hr/E1/documents/id.pdf')
      await assertFails(deleteObject(ref(storageOf(EMP), 'hr/E1/documents/id.pdf')))
      await assertSucceeds(deleteObject(ref(storageOf(HR), 'hr/E1/documents/id.pdf')))
    })
  })

  describe.each(['letters', 'payslips'])('hr/{empId}/%s (server-only write)', folder => {
    it('nobody uploads from the client, not even HR or owner', async () => {
      for (const email of [HR, ADMIN, OWNER, EMP]) await assertFails(upload(email, `hr/E1/${folder}/x.pdf`))
    })

    it('self and HR read; others do not', async () => {
      await serverPut(`hr/E1/${folder}/x.pdf`)
      await assertSucceeds(getBytes(ref(storageOf(EMP), `hr/E1/${folder}/x.pdf`)))
      await assertSucceeds(getBytes(ref(storageOf(HR), `hr/E1/${folder}/x.pdf`)))
      for (const email of [PEER, ACCOUNTS, CUSTOM]) await assertFails(getBytes(ref(storageOf(email), `hr/E1/${folder}/x.pdf`)))
    })

    it('HR cannot delete server files', async () => {
      await serverPut(`hr/E1/${folder}/x.pdf`)
      await assertFails(deleteObject(ref(storageOf(HR), `hr/E1/${folder}/x.pdf`)))
    })
  })

  describe('hr/candidates', () => {
    it('HR uploads and reads; custom role and employees cannot', async () => {
      await assertSucceeds(upload(HR, 'hr/candidates/C1/cv.pdf'))
      await assertSucceeds(getBytes(ref(storageOf(HR), 'hr/candidates/C1/cv.pdf')))
      await assertFails(upload(CUSTOM, 'hr/candidates/C1/cv2.pdf'))
      await assertFails(getBytes(ref(storageOf(CUSTOM), 'hr/candidates/C1/cv.pdf')))
      await assertFails(getBytes(ref(storageOf(EMP), 'hr/candidates/C1/cv.pdf')))
      await assertFails(upload(HR, 'hr/candidates/C1/big.pdf', 10 * MB + 1))
    })
  })

  it('unknown hr subfolders are denied', async () => {
    await assertFails(upload(HR, 'hr/E1/other/x.pdf'))
  })
})
