// The record arrays left in shared_documents hold people, so only admins reach them; the app's start must not ask for them.
import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { collection, doc, documentId, getDoc, getDocs, onSnapshot, query, setDoc, where } from 'firebase/firestore'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DOCUMENT_IDS } from '../../src/config'
import { isRecordId } from '../../src/data/records'

const OLD = ['leads', 'deals', 'visits', 'tasks', 'payments', 'inventory', 'cp_empanelments']
// What useSharedDocuments loads, in this release and in the one before it.
const SYNCED = DOCUMENT_IDS.filter(id => !isRecordId(id))
const STAFF = { admin: 'boss@example.com', manager: 'mani@example.com', executive: 'esha@example.com', accounts: 'anu@example.com', hr: 'hema@example.com', custom: 'cara@example.com' }
let env
const as = email => env.authenticatedContext(email, { email, email_verified: true }).firestore()

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park', firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') } })
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async inside => {
    for (const [role, email] of Object.entries(STAFF)) await setDoc(doc(inside.firestore(), `allowlist/${email}`), { role })
    await setDoc(doc(inside.firestore(), 'allowlist/gita@example.com'), { role: 'gre-desk' })
    for (const id of [...OLD, ...SYNCED]) await setDoc(doc(inside.firestore(), `shared_documents/${id}`), { doc: {}, updatedAt: 'x' })
  })
})
afterAll(async () => { await env?.cleanup() })

describe.each(Object.entries(STAFF))('%s', (role, email) => {
  const allowed = role === 'admin' ? assertSucceeds : assertFails
  it('reaches the old record arrays only as admin', async () => {
    for (const id of OLD) {
      const ref = doc(as(email), `shared_documents/${id}`)
      await allowed(getDoc(ref))
      await allowed(setDoc(ref, { doc: {}, updatedAt: 'y' }))
      await allowed(new Promise((resolve, reject) => { const off = onSnapshot(ref, () => { off(); resolve() }, reject) }))
    }
  })
  it('still loads everything the app asks for at start', async () => {
    const found = await assertSucceeds(getDocs(query(collection(as(email), 'shared_documents'), where(documentId(), 'in', [...SYNCED]))))
    expect(found.size).toBe(SYNCED.length)
    await assertSucceeds(getDoc(doc(as(email), 'shared_documents/crm_settings')))
  })
  it('cannot list the whole collection unless admin', async () => {
    await allowed(getDocs(collection(as(email), 'shared_documents')))
    await allowed(getDocs(query(collection(as(email), 'shared_documents'), where(documentId(), 'in', ['access', 'leads']))))
  })
})

describe('the front desk and outsiders', () => {
  it('reach none of them', async () => {
    for (const email of ['gita@example.com', 'out@example.com']) for (const id of OLD) await assertFails(getDoc(doc(as(email), `shared_documents/${id}`)))
  })
})
