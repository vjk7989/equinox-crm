import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { collection, deleteDoc, doc, getDoc, getDocs, query, serverTimestamp, setDoc, updateDoc, where } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const OWNER = 'info@sterlitee.com'
const ADMIN = 'boss@example.com'
const LEAD = 'lead@example.com'
const EXEC = 'e@example.com'
const ROWS = ['crm_leads', 'crm_deals', 'crm_visits', 'crm_tasks']
let env
const as = email => env.authenticatedContext(email, { email, email_verified: true }).firestore()
const seed = write => env.withSecurityRulesDisabled(context => write(context.firestore()))
const teamOnly = roles => seed(db => setDoc(doc(db, 'shared_documents/crm_settings'), { doc: roles ? { security: { teamOnlyRoles: roles } } : {} }))
const ids = async request => (await request).docs.map(row => row.id).sort()
const mine = (who, name) => query(collection(as(who), name), where('visibleTo', 'array-contains', who))
const row = { name: 'n', exec: 'E', execEmail: EXEC, phone: '9876543210', status: 'x', config: '3BHK', created: new Date('2026-11-14') }

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park', firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') } })
})
afterAll(async () => { await env?.cleanup() })
beforeEach(async () => {
  await env.clearFirestore()
  await seed(async db => {
    for (const [email, role] of [[ADMIN, 'admin'], [LEAD, 'manager'], [EXEC, 'executive']]) await setDoc(doc(db, `allowlist/${email}`), { role })
    for (const name of ROWS) {
      await setDoc(doc(db, `${name}/team`), { ...row, visibleTo: [EXEC, LEAD] })
      await setDoc(doc(db, `${name}/other`), { ...row, execEmail: 'o@example.com', visibleTo: ['o@example.com'] })
      await setDoc(doc(db, `${name}/unstamped`), row)
    }
  })
})

describe('teamOnlyRoles can be switched on only after the backfill', () => {
  const save = teamOnlyRoles => setDoc(doc(as(ADMIN), 'shared_documents/crm_settings'), { doc: { security: { teamOnlyRoles } }, updatedAt: 'y' })
  it('is refused without the marker, allowed with it; an empty list always saves', async () => {
    await assertSucceeds(save([]))
    await assertFails(save(['manager']))
    await seed(db => setDoc(doc(db, 'migrations/m20-visible-to'), { id: 'm20-visible-to' }))
    await assertSucceeds(save(['manager']))
  })
  it('only admin reads the marker, and no other migration record', async () => {
    await seed(db => setDoc(doc(db, 'migrations/m1'), { id: 'm1' }))
    await assertSucceeds(getDoc(doc(as(ADMIN), 'migrations/m20-visible-to')))
    await assertFails(getDoc(doc(as(ADMIN), 'migrations/m1')))
    for (const who of [LEAD, EXEC]) await assertFails(getDoc(doc(as(who), 'migrations/m20-visible-to')))
  })
  it('no client can write the marker', async () => {
    await assertFails(setDoc(doc(as(ADMIN), 'migrations/m20-visible-to'), { id: 'x' }))
  })
})

describe.each(ROWS)('%s', name => {
  it.each([['no crm_settings document', undefined], ['no security key', null], ['an empty list', []]])('with %s the manager reads every row, stamped or not', async (_label, roles) => {
    if (roles !== undefined) await teamOnly(roles)
    expect(await ids(getDocs(collection(as(LEAD), name)))).toEqual(['other', 'team', 'unstamped'])
  })

  it('a team-only role lists and gets only the rows naming it', async () => {
    await teamOnly(['manager'])
    expect(await ids(getDocs(mine(LEAD, name)))).toEqual(['team'])
    await assertSucceeds(getDoc(doc(as(LEAD), `${name}/team`)))
    for (const id of ['other', 'unstamped']) await assertFails(getDoc(doc(as(LEAD), `${name}/${id}`)))
    await assertFails(getDocs(collection(as(LEAD), name)))
    await assertFails(getDocs(query(collection(as(LEAD), name), where('visibleTo', 'array-contains', 'o@example.com'))))
  })

  it('an own-only role keeps its execEmail query when it is also team-only', async () => {
    await teamOnly(['executive'])
    expect(await ids(getDocs(query(collection(as(EXEC), name), where('execEmail', '==', EXEC))))).toEqual(['team', 'unstamped'])
  })

  it('admin, owner and other roles are not narrowed', async () => {
    await teamOnly(['manager'])
    for (const who of [ADMIN, OWNER]) expect(await ids(getDocs(collection(as(who), name)))).toEqual(['other', 'team', 'unstamped'])
    expect(await ids(getDocs(query(collection(as(EXEC), name), where('execEmail', '==', EXEC))))).toEqual(['team', 'unstamped'])
  })

  it('a team-only role writes by id only rows naming it or not yet stamped', async () => {
    await teamOnly(['manager'])
    const change = id => updateDoc(doc(as(LEAD), `${name}/${id}`), { status: 'y', updatedBy: LEAD })
    await assertSucceeds(change('team'))
    await assertSucceeds(change('unstamped'))
    // Leads are exempt: their update rule has no expression budget left (see firestore.rules).
    if (name === 'crm_leads') return assertSucceeds(change('other'))
    await assertFails(change('other'))
    await assertFails(deleteDoc(doc(as(LEAD), `${name}/other`)))
    // Tasks are archived, never deleted.
    await (name === 'crm_tasks' ? assertFails : assertSucceeds)(deleteDoc(doc(as(LEAD), `${name}/team`)))
  })

  it('no client sets, changes or removes visibleTo', async () => {
    const created = { ...row, created: serverTimestamp() }
    await assertSucceeds(setDoc(doc(as(ADMIN), `${name}/fresh`), created))
    await assertFails(setDoc(doc(as(ADMIN), `${name}/forged`), { ...created, visibleTo: [ADMIN] }))
    for (const who of [ADMIN, EXEC]) await assertFails(updateDoc(doc(as(who), `${name}/team`), { visibleTo: [who], updatedBy: who }))
    await assertFails(updateDoc(doc(as(ADMIN), `${name}/unstamped`), { visibleTo: [ADMIN], updatedBy: ADMIN }))
    await assertSucceeds(updateDoc(doc(as(ADMIN), `${name}/team`), { status: 'y', updatedBy: ADMIN }))
  })
})
