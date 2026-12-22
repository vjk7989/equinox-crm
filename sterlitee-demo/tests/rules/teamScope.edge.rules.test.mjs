import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { arrayUnion, collection, deleteDoc, deleteField, doc, getDoc, getDocs, limit, orderBy, query, serverTimestamp, setDoc, updateDoc, where } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const OWNER = 'info@sterlitee.com'
const ADMIN = 'boss@example.com'
const LEAD = 'lead@example.com'
const EXEC = 'e@example.com'
const OTHER = 'o@example.com'
const ACCOUNTS = 'a@example.com'
const HR = 'hr@example.com'
const ROWS = ['crm_leads', 'crm_deals', 'crm_visits', 'crm_tasks']
const SCOPED_WRITES = ROWS.slice(1)
let env
const as = (email, claims = {}) => env.authenticatedContext(email, { email, email_verified: true, ...claims }).firestore()
const seed = write => env.withSecurityRulesDisabled(context => write(context.firestore()))
const settings = value => seed(db => setDoc(doc(db, 'shared_documents/crm_settings'), { doc: value }))
const ids = async request => (await request).docs.map(row => row.id).sort()
const own = (who, name) => query(collection(as(who), name), where('execEmail', '==', who))
const team = (who, name) => query(collection(as(who), name), where('visibleTo', 'array-contains', who))
const row = { name: 'n', exec: 'E', execEmail: EXEC, phone: '9876543210', status: 'x', config: '3BHK', created: new Date('2026-11-14') }

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park', firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') } })
})
afterAll(async () => { await env?.cleanup() })
beforeEach(async () => {
  await env.clearFirestore()
  await seed(async db => {
    for (const [email, role] of [[ADMIN, 'admin'], [LEAD, 'manager'], [EXEC, 'executive'], [ACCOUNTS, 'accounts'], [HR, 'hr']]) await setDoc(doc(db, `allowlist/${email}`), { role })
    for (const name of ROWS) {
      await setDoc(doc(db, `${name}/team`), { ...row, visibleTo: [EXEC, LEAD] })
      await setDoc(doc(db, `${name}/other`), { ...row, execEmail: OTHER, visibleTo: [OTHER] })
      await setDoc(doc(db, `${name}/unstamped`), row)
    }
  })
})

const JUNK = [['string', 'manager'], ['number', 7], ['null', null]]
describe('junk security settings leave every role as it was', () => {
  const unchanged = async () => {
    for (const name of ROWS) {
      for (const who of [OWNER, ADMIN, LEAD, ACCOUNTS]) expect(await ids(getDocs(collection(as(who), name)))).toEqual(['other', 'team', 'unstamped'])
      expect(await ids(getDocs(own(EXEC, name)))).toEqual(['team', 'unstamped'])
      await assertFails(getDocs(collection(as(HR), name)))
      await assertSucceeds(updateDoc(doc(as(LEAD), `${name}/other`), { status: 'y', updatedBy: LEAD }))
      await assertSucceeds(updateDoc(doc(as(EXEC), `${name}/team`), { status: 'y', updatedBy: EXEC }))
    }
  }
  it.each([...JUNK, ['list', ['manager']]])('security is a %s', async (_label, value) => { await settings({ security: value }); await unchanged() })
  it.each([...JUNK, ['map', { manager: true }]])('teamOnlyRoles is a %s', async (_label, value) => { await settings({ security: { teamOnlyRoles: value } }); await unchanged() })
})

describe('switching team-only on', () => {
  const save = security => setDoc(doc(as(ADMIN), 'shared_documents/crm_settings'), { doc: { security }, updatedAt: 'y' })
  const marker = () => seed(db => setDoc(doc(db, 'migrations/m20-visible-to'), { id: 'm20-visible-to' }))
  it('no write shape turns it on without the marker, the owner included', async () => {
    await assertSucceeds(save({ teamOnlyRoles: [] }))
    const ref = who => doc(as(who), 'shared_documents/crm_settings')
    for (const who of [ADMIN, OWNER]) {
      await assertFails(updateDoc(ref(who), { 'doc.security.teamOnlyRoles': ['manager'] }))
      await assertFails(updateDoc(ref(who), { 'doc.security.teamOnlyRoles': arrayUnion('manager') }))
      await assertFails(setDoc(ref(who), { doc: { security: { teamOnlyRoles: ['manager'] } } }, { merge: true }))
    }
    for (const value of ['manager', { manager: true }, 1]) await assertFails(save({ teamOnlyRoles: value }))
  })
  it('another migration\'s marker does not count', async () => {
    await seed(db => setDoc(doc(db, 'migrations/m19-finance-seed'), { id: 'm19-finance-seed' }))
    await assertFails(save({ teamOnlyRoles: ['manager'] }))
  })
  it('settings still save without a security key, and with team-only already on', async () => {
    await assertSucceeds(setDoc(doc(as(ADMIN), 'shared_documents/crm_settings'), { doc: { lists: {} } }))
    await assertSucceeds(setDoc(doc(as(ADMIN), 'shared_documents/crm_settings'), { updatedAt: 'y' }))
    await marker()
    await assertSucceeds(save({ teamOnlyRoles: ['manager'] }))
    await assertSucceeds(updateDoc(doc(as(ADMIN), 'shared_documents/crm_settings'), { 'doc.lists': { a: [] } }))
  })
})

describe.each(ROWS)('team-only manager on %s', name => {
  beforeEach(() => settings({ security: { teamOnlyRoles: ['manager'] } }))
  it('no query shape reaches rows outside the team', async () => {
    const all = collection(as(LEAD), name)
    for (const shape of [query(all, where('execEmail', '==', OTHER)), query(all, where('execEmail', '==', EXEC)), query(all, orderBy('name'), limit(1)), query(all, where('visibleTo', 'array-contains-any', [LEAD, OTHER]))]) await assertFails(getDocs(shape))
  })
  it('a mixed-case sign-in address still matches', async () => {
    const mixed = env.authenticatedContext('u', { email: 'Lead@Example.com', email_verified: true }).firestore()
    expect(await ids(getDocs(query(collection(mixed, name), where('visibleTo', 'array-contains', LEAD))))).toEqual(['team'])
  })
  it('a junk or empty stamp hides the row instead of opening it', async () => {
    for (const visibleTo of [[], null, LEAD, 7]) {
      await seed(db => setDoc(doc(db, `${name}/junk`), { ...row, visibleTo }))
      await assertFails(getDoc(doc(as(LEAD), `${name}/junk`)))
    }
  })
  it('visibleTo cannot be dropped, emptied or extended through any write', async () => {
    const ref = doc(as(LEAD), `${name}/team`)
    for (const visibleTo of [deleteField(), [], arrayUnion(OTHER), null]) await assertFails(updateDoc(ref, { visibleTo, updatedBy: LEAD }))
    await assertFails(setDoc(ref, { ...row, updatedBy: LEAD }))
    await assertFails(setDoc(doc(as(LEAD), `${name}/new`), { ...row, created: serverTimestamp(), visibleTo: [] }))
  })
  it('the manager hands a team row to another person, and creates a row', async () => {
    await assertSucceeds(updateDoc(doc(as(LEAD), `${name}/team`), { exec: 'O', execEmail: OTHER, updatedBy: LEAD }))
    await assertSucceeds(setDoc(doc(as(LEAD), `${name}/new`), { ...row, created: serverTimestamp() }))
  })
  it('admin and owner are not limited even when their role is listed', async () => {
    await settings({ security: { teamOnlyRoles: ['admin', 'manager'] } })
    for (const who of [ADMIN, OWNER]) {
      expect(await ids(getDocs(collection(as(who), name)))).toEqual(['other', 'team', 'unstamped'])
      await assertSucceeds(updateDoc(doc(as(who), `${name}/other`), { status: 'y', updatedBy: who }))
    }
  })
  it('accounts is limited when listed; a role without CRM read gains nothing', async () => {
    await settings({ security: { teamOnlyRoles: ['accounts', 'hr'] } })
    await assertFails(getDocs(collection(as(ACCOUNTS), name)))
    expect(await ids(getDocs(team(ACCOUNTS, name)))).toEqual([])
    await assertFails(getDocs(team(HR, name)))
  })
  it('an executive who is team-only and no longer own-only reads by visibleTo', async () => {
    await settings({ permissions: { ownOnlyRoles: [] }, security: { teamOnlyRoles: ['executive'] } })
    expect(await ids(getDocs(team(EXEC, name)))).toEqual(['team'])
    await assertFails(getDocs(own(EXEC, name)))
  })
})

describe('team-only manager: writes by id', () => {
  beforeEach(() => settings({ security: { teamOnlyRoles: ['manager'] } }))
  it.each(SCOPED_WRITES)('%s: taking over a row outside the team is refused', async name => {
    await assertFails(updateDoc(doc(as(LEAD), `${name}/other`), { exec: 'L', execEmail: LEAD, updatedBy: LEAD }))
    // Tasks are archived, never deleted.
    await (name === 'crm_tasks' ? assertFails : assertSucceeds)(deleteDoc(doc(as(LEAD), `${name}/unstamped`)))
  })
  it('negotiation rounds follow the deal', async () => {
    const round = { price: 100, discount: 1, approver: 'A', by: LEAD, created: serverTimestamp() }
    await seed(async db => { for (const id of ['team', 'other']) await setDoc(doc(db, `crm_deals/${id}/negotiations/r`), { price: 1 }) })
    await assertSucceeds(getDocs(collection(as(LEAD), 'crm_deals/team/negotiations')))
    await assertFails(getDocs(collection(as(LEAD), 'crm_deals/other/negotiations')))
    await assertSucceeds(setDoc(doc(as(LEAD), 'crm_deals/team/negotiations/n'), round))
    await assertFails(setDoc(doc(as(LEAD), 'crm_deals/other/negotiations/n'), round))
  })
})

// Every settings branch the rules read is present, so each helper takes its longest path.
describe('expression limit: the heaviest real writes pass', () => {
  const custom = Object.fromEntries(Array.from({ length: 30 }, (_unused, index) => [`field${index}`, `v${index}`]))
  const FULL = {
    permissions: { ownOnlyRoles: ['executive'], crmReadRoles: ['admin', 'manager', 'accounts', 'executive'], marketingRoles: ['manager'] }, validation: { phoneLength: 10 },
    security: { teamOnlyRoles: ['accounts', 'manager'], settingsRoles: { templates: ['manager'], leadStatuses: ['manager'] } },
  }
  const heavy = who => ({ name: 'N', email: 'n@example.com', phone: '9123456780', config: '4BHK', status: 'Negotiation', budget: 5, custom, updatedBy: who })
  const cases = [['no settings', undefined], ['full settings, team-only on', FULL]]
  describe.each(cases)('%s', (_label, value) => {
    beforeEach(async () => { if (value) await settings(value) })
    it.each(['team', 'unstamped'])('executive saves a whole lead (%s)', async id => {
      await assertSucceeds(updateDoc(doc(as(EXEC), `crm_leads/${id}`), heavy(EXEC)))
    })
    it.each(['team', 'unstamped'])('manager saves, reassigns with a reason and pins a lead (%s)', async id => {
      await assertSucceeds(updateDoc(doc(as(LEAD), `crm_leads/${id}`), { ...heavy(LEAD), exec: 'O', execEmail: OTHER, reassignReason: 'x'.repeat(300), scoreBandPin: 'hot' }))
    })
    it('admin saves a whole lead, then archives it', async () => {
      await assertSucceeds(updateDoc(doc(as(ADMIN), 'crm_leads/team'), heavy(ADMIN)))
      await assertSucceeds(updateDoc(doc(as(ADMIN), 'crm_leads/team'), { archived: true, archivedAt: 'x', archivedBy: ADMIN, updatedBy: ADMIN }))
    })
    it.each([EXEC, LEAD])('%s saves a whole deal and task', async who => {
      for (const name of ['crm_deals', 'crm_tasks']) await assertSucceeds(updateDoc(doc(as(who), `${name}/team`), heavy(who)))
    })
    it.each([EXEC, LEAD])('%s checks in a visit with a location and other edits', async who => {
      await seed(db => updateDoc(doc(db, 'crm_visits/team'), { status: 'Scheduled' }))
      await assertSucceeds(updateDoc(doc(as(who), 'crm_visits/team'), { ...heavy(who), checkedInAt: serverTimestamp(), checkInBy: who, checkInLat: 17.4, checkInLng: 78.4 }))
    })
  })
})
