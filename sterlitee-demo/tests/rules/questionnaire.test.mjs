import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { deleteDoc, doc, getDoc, setDoc, updateDoc } from 'firebase/firestore'
import { getBytes, ref, uploadBytes } from 'firebase/storage'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const PROJECT_ID = 'demo-regal-park'
const ADMIN = 'info@sterlitee.com'
const CRM_ADMIN = 'boss@example.com'
const MANAGER = 'manager@example.com'
const PATH = 'questionnaire/R1/sales.sources/u1-price.xlsx'

describe('questionnaire rules (firestore + storage)', () => {
  let env
  const as = email => env.authenticatedContext(email, { email, email_verified: true })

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
      await setDoc(doc(context.firestore(), 'allowlist', CRM_ADMIN), { role: 'admin' })
      await setDoc(doc(context.firestore(), 'allowlist', MANAGER), { role: 'manager' })
      await setDoc(doc(context.firestore(), 'questionnaire_responses', 'R1'), { moduleId: 'sales', answers: {}, editKeyHash: 'x' })
    })
  })

  it('only CRM admins read responses', async () => {
    await assertSucceeds(getDoc(doc(as(CRM_ADMIN).firestore(), 'questionnaire_responses', 'R1')))
    await assertSucceeds(getDoc(doc(as(ADMIN).firestore(), 'questionnaire_responses', 'R1')))
    await assertFails(getDoc(doc(as(MANAGER).firestore(), 'questionnaire_responses', 'R1')))
    await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'questionnaire_responses', 'R1')))
  })

  it('admins may flip locked only; nobody else writes anything', async () => {
    for (const admin of [as(CRM_ADMIN), as(ADMIN)]) {
      await assertSucceeds(updateDoc(doc(admin.firestore(), 'questionnaire_responses', 'R1'), { locked: true }))
      await assertFails(updateDoc(doc(admin.firestore(), 'questionnaire_responses', 'R1'), { answers: { a: 1 } }))
      await assertFails(updateDoc(doc(admin.firestore(), 'questionnaire_responses', 'R1'), { locked: false, editKeyHash: 'y' }))
      await assertFails(setDoc(doc(admin.firestore(), 'questionnaire_responses', 'R2'), { moduleId: 'sales' }))
      await assertFails(deleteDoc(doc(admin.firestore(), 'questionnaire_responses', 'R1')))
    }
    for (const db of [as(MANAGER).firestore(), env.unauthenticatedContext().firestore()]) {
      await assertFails(setDoc(doc(db, 'questionnaire_responses', 'R2'), { moduleId: 'sales' }))
      await assertFails(updateDoc(doc(db, 'questionnaire_responses', 'R1'), { locked: true }))
    }
  })

  describe.skipIf(!process.env.FIREBASE_STORAGE_EMULATOR_HOST)('storage', () => {
    beforeEach(async () => {
      await env.clearStorage()
      await env.withSecurityRulesDisabled(context => uploadBytes(ref(context.storage(), PATH), new Uint8Array(8), { contentType: 'application/pdf' }))
    })

    it('only CRM admins read uploads', async () => {
      await assertSucceeds(getBytes(ref(as(CRM_ADMIN).storage(), PATH)))
      await assertFails(getBytes(ref(as(MANAGER).storage(), PATH)))
      await assertFails(getBytes(ref(env.unauthenticatedContext().storage(), PATH)))
    })

    it('no client writes, even admins', async () => {
      const put = storage => uploadBytes(ref(storage, 'questionnaire/R1/sales.sources/new.pdf'), new Uint8Array(8), { contentType: 'application/pdf' })
      await assertFails(put(as(CRM_ADMIN).storage()))
      await assertFails(put(as(ADMIN).storage()))
      await assertFails(put(env.unauthenticatedContext().storage()))
    })
  })
})
