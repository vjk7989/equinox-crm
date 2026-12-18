import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { collection, deleteDoc, doc, getDoc, getDocs, query, setDoc, updateDoc, where } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const PROJECT_ID = 'demo-regal-park'
const OWNER = 'info@sterlitee.com'
const ADMIN = 'boss@example.com'
const MANAGER = 'manager@example.com'
const EXEC = 'exec@example.com'
const OTHER = 'other@example.com'
const ACCOUNTS = 'acc@example.com'
const HR = 'hr@example.com'
const GONE = 'gone@example.com'

let env
const as = (email, verified = true) => env.authenticatedContext(email, { email, email_verified: verified }).firestore()

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: PROJECT_ID, firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') } })
})
afterAll(async () => { await env?.cleanup() })
beforeEach(async () => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore()
    for (const [email, role] of [[ADMIN, 'admin'], [MANAGER, 'manager'], [EXEC, 'executive'], [OTHER, 'executive'], [ACCOUNTS, 'accounts'], [HR, 'hr']]) {
      await setDoc(doc(db, `allowlist/${email}`), { role })
    }
    await setDoc(doc(db, 'integrations/mcube'), { webhookKey: 'k', nextIndex: 1 })
    await setDoc(doc(db, 'crm_calls/MC-1'), { execEmail: EXEC, status: 'completed', recordingUrl: 'https://r/a.wav' })
    await setDoc(doc(db, 'crm_calls/MC-2'), { execEmail: OTHER, status: 'missed' })
    await setDoc(doc(db, 'crm_calls/MC-3'), { status: 'missed' })
    await setDoc(doc(db, 'crm_calls/MC-4'), { execEmail: GONE, status: 'completed', recordingUrl: 'https://r/b.wav' })
  })
})

describe('crm_calls reads', () => {
  it('admin, owner and manager list every call', async () => {
    for (const email of [ADMIN, OWNER, MANAGER]) await assertSucceeds(getDocs(collection(as(email), 'crm_calls')))
  })

  it('an executive lists only with the execEmail filter (the query the Call logs page sends)', async () => {
    await assertSucceeds(getDocs(query(collection(as(EXEC), 'crm_calls'), where('execEmail', '==', EXEC))))
    await assertFails(getDocs(query(collection(as(EXEC), 'crm_calls'), where('execEmail', '==', OTHER))))
    await assertFails(getDocs(query(collection(as(EXEC), 'crm_calls'), where('status', '==', 'missed'))))
  })

  it('an executive signed in with a mixed-case email still reads their own call', async () => {
    await assertSucceeds(getDoc(doc(as('Exec@Example.com'), 'crm_calls/MC-1')))
  })

  it('an executive cannot read another executive\'s call or an unassigned call', async () => {
    await assertFails(getDoc(doc(as(EXEC), 'crm_calls/MC-2')))
    await assertFails(getDoc(doc(as(EXEC), 'crm_calls/MC-3')))
  })

  it('accounts and hr cannot read calls that are not theirs', async () => {
    for (const email of [ACCOUNTS, HR]) {
      await assertFails(getDoc(doc(as(email), 'crm_calls/MC-1')))
      await assertFails(getDocs(collection(as(email), 'crm_calls')))
    }
  })

  it('a deactivated user (removed from the allowlist) can no longer read their old calls or recordings', async () => {
    await assertFails(getDoc(doc(as(GONE), 'crm_calls/MC-4')))
    await assertFails(getDocs(query(collection(as(GONE), 'crm_calls'), where('execEmail', '==', GONE))))
  })

  it('an unverified account with the right email cannot read', async () => {
    await assertFails(getDoc(doc(as(EXEC, false), 'crm_calls/MC-1')))
  })
})

describe('crm_calls writes', () => {
  it('no client may create, update or delete, including the handling executive and the owner', async () => {
    for (const email of [OWNER, ADMIN, MANAGER, EXEC]) {
      const db = as(email)
      await assertFails(setDoc(doc(db, 'crm_calls/new'), { execEmail: email, status: 'completed' }))
      await assertFails(updateDoc(doc(db, 'crm_calls/MC-1'), { recordingUrl: '' }))
      await assertFails(deleteDoc(doc(db, 'crm_calls/MC-1')))
    }
    await assertFails(setDoc(doc(env.unauthenticatedContext().firestore(), 'crm_calls/x'), { status: 'x' }))
  })
})

describe('integrations/mcube', () => {
  it('only admin and owner read or write the webhook key', async () => {
    await assertSucceeds(getDoc(doc(as(ADMIN), 'integrations/mcube')))
    await assertSucceeds(getDoc(doc(as(OWNER), 'integrations/mcube')))
    for (const email of [MANAGER, EXEC, ACCOUNTS, HR, GONE]) {
      await assertFails(getDoc(doc(as(email), 'integrations/mcube')))
      await assertFails(setDoc(doc(as(email), 'integrations/mcube'), { webhookKey: 'mine' }, { merge: true }))
    }
  })

  it('a deactivated former admin is denied', async () => {
    await env.withSecurityRulesDisabled(async context => { await deleteDoc(doc(context.firestore(), `allowlist/${ADMIN}`)) })
    await assertFails(getDoc(doc(as(ADMIN), 'integrations/mcube')))
  })
})
