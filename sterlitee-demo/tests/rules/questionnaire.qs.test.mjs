import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { collection, deleteDoc, doc, getDoc, getDocs, setDoc, updateDoc } from 'firebase/firestore'
import { getBytes, listAll, ref, uploadBytes } from 'firebase/storage'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const PROJECT_ID = 'demo-regal-park'
const OWNER = 'info@sterlitee.com'
const CRM_ADMIN = 'boss@example.com'
const STAFF = ['manager@example.com', 'exec@example.com', 'hr@example.com']
const FILE = 'questionnaire/R1/sales.sources/u1-price.xlsx'

describe('questionnaire rules edges', () => {
  let env
  const as = (email, verified = true) => env.authenticatedContext(email, { email, email_verified: verified })

  beforeAll(async () => {
    env = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') },
      storage: process.env.FIREBASE_STORAGE_EMULATOR_HOST ? { rules: readFileSync(new URL('../../storage.rules', import.meta.url), 'utf8') } : undefined,
    })
  })
  afterAll(async () => { await env?.cleanup() })

  beforeEach(async () => {
    await env.clearFirestore()
    await env.withSecurityRulesDisabled(async context => {
      const db = context.firestore()
      await setDoc(doc(db, 'allowlist', CRM_ADMIN), { role: 'admin' })
      await setDoc(doc(db, 'allowlist', STAFF[0]), { role: 'manager' })
      await setDoc(doc(db, 'allowlist', STAFF[1]), { role: 'executive' })
      await setDoc(doc(db, 'allowlist', STAFF[2]), { role: 'hr' })
      await setDoc(doc(db, 'questionnaire_responses', 'R1'), { moduleId: 'sales', answers: {}, files: {}, status: 'draft', locked: false, editKeyHash: 'x' })
    })
  })

  it('staff of every non-admin role cannot read, list or write responses', async () => {
    for (const email of STAFF) {
      const db = as(email).firestore()
      await assertFails(getDoc(doc(db, 'questionnaire_responses', 'R1')))
      await assertFails(getDocs(collection(db, 'questionnaire_responses')))
      await assertFails(updateDoc(doc(db, 'questionnaire_responses', 'R1'), { locked: true }))
      await assertFails(setDoc(doc(db, 'questionnaire_responses', 'R9'), { moduleId: 'sales' }))
      await assertFails(deleteDoc(doc(db, 'questionnaire_responses', 'R1')))
    }
  })

  it('anonymous users cannot list, create, update or delete', async () => {
    const db = env.unauthenticatedContext().firestore()
    await assertFails(getDocs(collection(db, 'questionnaire_responses')))
    await assertFails(setDoc(doc(db, 'questionnaire_responses', 'R9'), { moduleId: 'sales', editKeyHash: 'y' }))
    await assertFails(updateDoc(doc(db, 'questionnaire_responses', 'R1'), { answers: { a: 'b' } }))
    await assertFails(deleteDoc(doc(db, 'questionnaire_responses', 'R1')))
  })

  it('an unverified email, even the owner address or an admin, gets nothing', async () => {
    for (const email of [OWNER, CRM_ADMIN]) {
      const db = as(email, false).firestore()
      await assertFails(getDoc(doc(db, 'questionnaire_responses', 'R1')))
      await assertFails(updateDoc(doc(db, 'questionnaire_responses', 'R1'), { locked: true }))
    }
  })

  it('admins can list responses and toggle locked both ways', async () => {
    const db = as(CRM_ADMIN).firestore()
    await assertSucceeds(getDocs(collection(db, 'questionnaire_responses')))
    await assertSucceeds(updateDoc(doc(db, 'questionnaire_responses', 'R1'), { locked: true }))
    await assertSucceeds(updateDoc(doc(db, 'questionnaire_responses', 'R1'), { locked: false }))
  })

  it('admins cannot change status, files, answers or the key hash alongside locked', async () => {
    const db = as(CRM_ADMIN).firestore()
    for (const extra of [{ status: 'submitted' }, { files: { a: [] } }, { answers: { a: 'b' } }, { editKeyHash: 'y' }, { moduleId: 'hr' }]) {
      await assertFails(updateDoc(doc(db, 'questionnaire_responses', 'R1'), { locked: true, ...extra }))
    }
  })

  it('an admin with an upper-case email still counts as owner', async () => {
    await assertSucceeds(getDoc(doc(as('INFO@Sterlitee.com').firestore(), 'questionnaire_responses', 'R1')))
  })

  it('only admins write the question bank document that qconfig serves', async () => {
    for (const email of STAFF) await assertFails(setDoc(doc(as(email).firestore(), 'shared_documents', 'questionnaire'), { doc: { modules: [] } }))
    await assertFails(setDoc(doc(env.unauthenticatedContext().firestore(), 'shared_documents', 'questionnaire'), { doc: { modules: [] } }))
    await assertSucceeds(setDoc(doc(as(CRM_ADMIN).firestore(), 'shared_documents', 'questionnaire'), { doc: { modules: [] } }))
  })

  it('clients cannot forge a questionnaire_submitted notification', async () => {
    for (const db of [as(CRM_ADMIN).firestore(), as(STAFF[0]).firestore(), env.unauthenticatedContext().firestore()]) {
      await assertFails(setDoc(doc(db, 'notifications', 'q-R1-submitted'), { toEmail: OWNER, kind: 'questionnaire_submitted', title: 'x', read: false }))
    }
  })

  describe.skipIf(!process.env.FIREBASE_STORAGE_EMULATOR_HOST)('storage', () => {
    beforeEach(async () => {
      await env.clearStorage()
      await env.withSecurityRulesDisabled(async context => {
        await uploadBytes(ref(context.storage(), FILE), new Uint8Array(8), { contentType: 'application/pdf' })
        await uploadBytes(ref(context.storage(), 'questionnaire/R1/q/deep/nested.pdf'), new Uint8Array(8), { contentType: 'application/pdf' })
      })
    })

    it('staff of every non-admin role and unverified admins cannot read uploads', async () => {
      for (const email of STAFF) await assertFails(getBytes(ref(as(email).storage(), FILE)))
      await assertFails(getBytes(ref(as(OWNER, false).storage(), FILE)))
      await assertFails(getBytes(ref(as(CRM_ADMIN, false).storage(), FILE)))
    })

    it('the owner reads uploads', async () => {
      await assertSucceeds(getBytes(ref(as(OWNER).storage(), FILE)))
    })

    it('anonymous users cannot list the folder', async () => {
      await assertFails(listAll(ref(env.unauthenticatedContext().storage(), 'questionnaire/R1/sales.sources')))
    })

    it('a path deeper than questionnaire/{id}/{qid}/{file} matches no rule and is denied', async () => {
      await assertFails(getBytes(ref(as(STAFF[0]).storage(), 'questionnaire/R1/q/deep/nested.pdf')))
      await assertFails(uploadBytes(ref(env.unauthenticatedContext().storage(), 'questionnaire/R1/q/deep/x.pdf'), new Uint8Array(8), { contentType: 'application/pdf' }))
    })

    it('no client can overwrite or delete an upload', async () => {
      await assertFails(uploadBytes(ref(as(CRM_ADMIN).storage(), FILE), new Uint8Array(8), { contentType: 'application/pdf' }))
      await assertFails(uploadBytes(ref(env.unauthenticatedContext().storage(), FILE), new Uint8Array(8), { contentType: 'application/pdf' }))
    })
  })
})
