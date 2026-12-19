import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { collection, deleteDoc, doc, getDoc, getDocs, query, setDoc, updateDoc, where } from 'firebase/firestore'
import { deleteObject, getBytes, ref, updateMetadata, uploadBytes } from 'firebase/storage'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

// C2.2: issued cost sheets are written only by the issueCostSheet callable (admin SDK); staff read them.
const OWNER = 'info@sterlitee.com'
const ADMIN = 'boss@example.com'
const MANAGER = 'mgr@example.com'
const EXEC = 'exec@example.com'
const ACCOUNTS = 'acc@example.com'
const HR = 'hr@example.com'
const STRANGER = 'nobody@example.com'
const ROW = { unitId: 'v-1', version: 1, issuedAt: 1, issuedBy: EXEC, pdfPath: 'cost-sheets/v-1/v1.pdf', snapshot: { sheet: { grandTotal: 100 } } }
const PDF = 'cost-sheets/v-1/v1.pdf'

let env
const ctx = (email, verified = true) => env.authenticatedContext(email, { email, email_verified: verified })
const fs = (email, verified) => ctx(email, verified).firestore()
const st = (email, verified) => ctx(email, verified).storage()
const upload = (storage, path) => uploadBytes(ref(storage, path), new Uint8Array(16), { contentType: 'application/pdf' })

describe.skipIf(!process.env.FIREBASE_STORAGE_EMULATOR_HOST)('C2.2 cost_sheets and cost-sheets/ PDFs', () => {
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
    await env.withSecurityRulesDisabled(async admin => {
      const db = admin.firestore()
      for (const [email, role] of [[ADMIN, 'admin'], [MANAGER, 'manager'], [EXEC, 'executive'], [ACCOUNTS, 'accounts'], [HR, 'hr']]) await setDoc(doc(db, `allowlist/${email}`), { role })
      await setDoc(doc(db, 'cost_sheets/v-1_v1'), ROW)
      await admin.storage().ref(PDF).put(new Uint8Array(16), { contentType: 'application/pdf' })
    })
  })

  describe('firestore cost_sheets', () => {
    it('staff read a version and list a villa\'s versions', async () => {
      for (const email of [OWNER, ADMIN, MANAGER, EXEC, ACCOUNTS]) {
        await assertSucceeds(getDoc(doc(fs(email), 'cost_sheets/v-1_v1')))
        await assertSucceeds(getDocs(query(collection(fs(email), 'cost_sheets'), where('unitId', '==', 'v-1'))))
      }
    })
    it('a role outside the CRM read roles (HR) cannot read; the admin can narrow the roles', async () => {
      await assertFails(getDoc(doc(fs(HR), 'cost_sheets/v-1_v1')))
      await env.withSecurityRulesDisabled(async admin => { await setDoc(doc(admin.firestore(), 'shared_documents/crm_settings'), { doc: { permissions: { crmReadRoles: ['admin', 'manager'] } } }) })
      await assertFails(getDoc(doc(fs(EXEC), 'cost_sheets/v-1_v1')))
      await assertSucceeds(getDoc(doc(fs(MANAGER), 'cost_sheets/v-1_v1')))
      await assertSucceeds(getDoc(doc(fs(OWNER), 'cost_sheets/v-1_v1')))
    })
    it('strangers, unverified users and anonymous visitors cannot read', async () => {
      await assertFails(getDoc(doc(fs(STRANGER), 'cost_sheets/v-1_v1')))
      await assertFails(getDoc(doc(fs(EXEC, false), 'cost_sheets/v-1_v1')))
      await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'cost_sheets/v-1_v1')))
    })
    it('no client creates a version, not even the owner or an admin', async () => {
      for (const email of [OWNER, ADMIN, MANAGER, EXEC, ACCOUNTS, STRANGER]) await assertFails(setDoc(doc(fs(email), 'cost_sheets/v-1_v2'), { ...ROW, version: 2, issuedBy: email }))
    })
    it('no client updates a version (the snapshot is immutable)', async () => {
      for (const email of [OWNER, ADMIN, EXEC]) {
        await assertFails(updateDoc(doc(fs(email), 'cost_sheets/v-1_v1'), { 'snapshot.sheet.grandTotal': 1 }))
        await assertFails(setDoc(doc(fs(email), 'cost_sheets/v-1_v1'), ROW))
      }
    })
    it('no client deletes a version', async () => {
      for (const email of [OWNER, ADMIN, EXEC]) await assertFails(deleteDoc(doc(fs(email), 'cost_sheets/v-1_v1')))
    })
  })

  describe('storage cost-sheets/', () => {
    it('staff read the PDF', async () => {
      for (const email of [OWNER, ADMIN, MANAGER, EXEC, ACCOUNTS]) await assertSucceeds(getBytes(ref(st(email), PDF)))
    })
    it('a role outside the CRM read roles (HR) cannot read the PDF; the admin can narrow the roles', async () => {
      await assertFails(getBytes(ref(st(HR), PDF)))
      await env.withSecurityRulesDisabled(async admin => { await setDoc(doc(admin.firestore(), 'shared_documents/crm_settings'), { doc: { permissions: { crmReadRoles: ['admin', 'manager'] } } }) })
      await assertFails(getBytes(ref(st(EXEC), PDF)))
      await assertSucceeds(getBytes(ref(st(MANAGER), PDF)))
    })
    it('strangers, unverified users and anonymous visitors cannot read the PDF', async () => {
      await assertFails(getBytes(ref(st(STRANGER), PDF)))
      await assertFails(getBytes(ref(st(EXEC, false), PDF)))
      await assertFails(getBytes(ref(env.unauthenticatedContext().storage(), PDF)))
    })
    it('nobody uploads, overwrites, re-labels or deletes a PDF', async () => {
      for (const email of [OWNER, ADMIN, EXEC]) {
        await assertFails(upload(st(email), 'cost-sheets/v-1/v2.pdf'))
        await assertFails(upload(st(email), PDF))
        await assertFails(updateMetadata(ref(st(email), PDF), { customMetadata: { firebaseStorageDownloadTokens: 'mine' } }))
        await assertFails(deleteObject(ref(st(email), PDF)))
      }
    })
    it('deeper or traversal-looking paths are not writable either', async () => {
      await assertFails(upload(st(ADMIN), 'cost-sheets/v-1/sub/v1.pdf'))
      await assertFails(upload(st(ADMIN), 'cost-sheets/v1.pdf'))
      await assertFails(upload(st(ADMIN), 'cost-sheets/../v1.pdf'))
    })
  })
})
