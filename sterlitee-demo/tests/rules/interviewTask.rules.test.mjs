// The row Recruitment writes for an interview, given to someone other than the writer.
import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { collection, doc, getDoc, getDocs, query, serverTimestamp, setDoc, updateDoc, where } from 'firebase/firestore'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { interviewTaskWrite } from '../../src/hr/interviews'

const WHO = { admin: 'boss@example.com', hr: 'hema@example.com', manager: 'mani@example.com', executive: 'esha@example.com', accounts: 'anu@example.com', 'gre-desk': 'gita@example.com', unlisted: 'out@example.com' }
let env, seq = 0
const as = (email, verified = true) => env.authenticatedContext(email, { email, email_verified: verified }).firestore()
const built = { id: 'T-1', title: 'Interview with Asha Rao (Technical round)', kind: 'meeting', leadId: '', lead: '', exec: 'Ira', start: '2026-12-24T05:00:00.000Z', end: '2026-12-24T05:45:00.000Z', status: 'Open', notes: '', calSync: '' }
// Ira is HR: a role that reads no CRM tasks.
const row = (by, over = {}) => ({ ...interviewTaskWrite(built, [{ name: 'Ira', email: WHO.hr }], by).fields, created: serverTimestamp(), ...over })
const make = (email, over, verified) => setDoc(doc(as(email, verified), `crm_tasks/T-${++seq}`), row(email, over))

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park', firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') } })
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async inside => {
    for (const [role, email] of Object.entries(WHO)) if (role !== 'unlisted') await setDoc(doc(inside.firestore(), `allowlist/${email}`), { role })
  })
})
afterAll(async () => { await env?.cleanup() })

describe('an interview task', () => {
  it('is made by HR and admin, and read by an interviewer outside sales', async () => {
    await assertSucceeds(make(WHO.admin))
    await assertSucceeds(setDoc(doc(as(WHO.hr), 'crm_tasks/from-hr'), row(WHO.hr)))
    await assertSucceeds(getDoc(doc(as(WHO.hr), 'crm_tasks/from-hr')))
    const mine = await assertSucceeds(getDocs(query(collection(as(WHO.hr), 'crm_tasks'), where('teamEmails', 'array-contains', WHO.hr))))
    expect(mine.size).toBeGreaterThan(0)
  })

  it('is refused to people who may not write candidates', async () => {
    // Accounts writes neither candidates nor tasks.
    for (const email of [WHO.accounts, WHO['gre-desk'], WHO.unlisted]) await assertFails(make(email))
    await assertFails(make(WHO.hr, {}, false))
  })

  it('lets HR make that row and no other', async () => {
    for (const over of [{ kind: 'call' }, { leadId: 'l1' }, { lead: 'Asha Rao' }, { extra: 1 }, { approvalRequired: true }, { visibleTo: [WHO.hr] },
      { teamEmails: [WHO.hr, WHO.accounts] }, { updatedBy: WHO.admin }, { created: new Date(0) }]) await assertFails(make(WHO.hr, over))
    const { updatedBy: _by, ...unsigned } = row(WHO.hr)
    await assertFails(setDoc(doc(as(WHO.hr), 'crm_tasks/unsigned'), unsigned))
    await assertFails(updateDoc(doc(as(WHO.hr), 'crm_tasks/from-hr'), { title: 'Changed', updatedBy: WHO.hr }))
  })
})
