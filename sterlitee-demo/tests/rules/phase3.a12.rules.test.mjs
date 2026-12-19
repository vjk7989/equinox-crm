import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { collection, doc, getDocs, query, setDoc, where } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

// A1.2: the Approvals inbox runs exactly these query shapes (src/crm/approvalsClient.ts inboxQueries). A query the
// rules cannot prove fails as a whole, so every shape must pass for every kind of user.
const RULES = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8')
const OWNER = 'info@sterlitee.com'
const ADMIN = 'boss@example.com'
const MGR = 'manager@example.com'
const EXEC = 'exec@example.com'
const NOROLE = 'norole@example.com'

let env
const ctx = tokenEmail => env.authenticatedContext(tokenEmail.toLowerCase(), { email: tokenEmail, email_verified: true }).firestore()
const seed = fn => env.withSecurityRulesDisabled(async c => fn(c.firestore()))
const lower = value => value.trim().toLowerCase()
// Mirrors inboxQueries(email, role): the role query is skipped when the user has no role.
const inboxQueries = (db, email, role) => {
  const approvals = collection(db, 'approvals')
  return [
    query(approvals, where('approverEmails', 'array-contains', lower(email))),
    ...(role ? [query(approvals, where('approverRoles', 'array-contains', lower(role)))] : []),
    query(approvals, where('requestedBy', '==', lower(email))),
  ]
}
const ids = async q => (await getDocs(q)).docs.map(d => d.id).sort()

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park-a12', firestore: { rules: RULES } })
})
afterAll(async () => { await env?.cleanup() })
beforeEach(async () => {
  await env.clearFirestore()
  await seed(async db => {
    await setDoc(doc(db, `allowlist/${ADMIN}`), { role: 'admin' })
    await setDoc(doc(db, `allowlist/${MGR}`), { role: 'manager' })
    await setDoc(doc(db, `allowlist/${EXEC}`), { role: 'executive' })
    await setDoc(doc(db, `allowlist/${NOROLE}`), {})
    const a = (id, extra) => setDoc(doc(db, `approvals/${id}`), { type: 'discount', subjectId: 'd1', amount: 5, requestedAmount: 5, status: 'pending', steps: [], log: [], approverEmails: [], approverRoles: [], requestedBy: 'someone@example.com', ...extra })
    await a('exec-asks', { requestedBy: EXEC, approverRoles: ['manager'] })
    await a('for-exec', { requestedBy: MGR, approverEmails: [EXEC] })
    await a('for-admin', { requestedBy: EXEC, approverRoles: ['admin'] })
    await a('for-norole', { requestedBy: ADMIN, approverEmails: [NOROLE] })
  })
})

describe('A1.2 inbox query shapes', () => {
  it.each([
    ['executive', EXEC, 'executive', ['exec-asks', 'for-admin', 'for-exec']],
    ['manager', MGR, 'manager', ['exec-asks', 'for-exec']],
    ['admin', ADMIN, 'admin', ['for-admin', 'for-norole']],
    ['owner (not on the allowlist)', OWNER, 'admin', ['for-admin']],
    ['user with no role', NOROLE, '', ['for-norole']],
  ])('%s: every inbox query is allowed and together they return the right docs', async (_name, email, role, expected) => {
    const db = ctx(email)
    const found = new Set()
    for (const q of inboxQueries(db, email, role)) for (const id of await assertSucceeds(ids(q))) found.add(id)
    expect([...found].sort()).toEqual(expected)
  })
  it('a capitalised token email with a mixed-case, padded client email still passes all three', async () => {
    const db = ctx('Exec@Example.COM')
    for (const q of inboxQueries(db, ' Exec@Example.COM ', ' Executive ')) await assertSucceeds(getDocs(q))
  })
  it('without lower-casing, the email queries are refused (why the client lower-cases)', async () => {
    const db = ctx('Exec@Example.COM')
    await assertFails(getDocs(query(collection(db, 'approvals'), where('requestedBy', '==', 'Exec@Example.COM'))))
    await assertFails(getDocs(query(collection(db, 'approvals'), where('approverEmails', 'array-contains', 'Exec@Example.COM'))))
  })
  it('a role query for a role the user does not hold is refused', async () => {
    await assertFails(getDocs(query(collection(ctx(EXEC), 'approvals'), where('approverRoles', 'array-contains', 'manager'))))
  })
  it('a user with no role asking for the empty role is allowed but finds nothing', async () => {
    expect(await assertSucceeds(ids(query(collection(ctx(NOROLE), 'approvals'), where('approverRoles', 'array-contains', ''))))).toEqual([])
  })
  it('someone not on the allowlist is refused every shape', async () => {
    for (const q of inboxQueries(ctx('stranger@example.com'), 'stranger@example.com', 'admin')) await assertFails(getDocs(q))
  })
})
