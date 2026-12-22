import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { collection, collectionGroup, deleteDoc, deleteField, doc, getDoc, getDocs, query, serverTimestamp, setDoc, Timestamp, updateDoc, where, writeBatch } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const OWNER = 'info@sterlitee.com'
const ADMIN = 'boss@example.com'
const MANAGER = 'manager@example.com'
const EXEC = 'e@example.com'
const EXEC2 = 'e2@example.com'
const ACCOUNTS = 'a@example.com'
const DESK = 'desk@example.com'
const NOBODY = 'stranger@example.com'
const BUYER = 'buyer@example.com'
const BOTH = ['lead_settings', 'templates']
let env
const as = (email, claims = {}) => env.authenticatedContext(email, { email, email_verified: true, ...claims }).firestore()
const seed = write => env.withSecurityRulesDisabled(context => write(context.firestore()))
const settings = value => seed(db => setDoc(doc(db, 'shared_documents/crm_settings'), { doc: value, updatedAt: 'x' }))
const save = (who, id, body = {}) => setDoc(doc(as(who), `shared_documents/${id}`), { doc: body, updatedAt: 'y' })

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park', firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') } })
})
afterAll(async () => { await env?.cleanup() })
beforeEach(async () => {
  await env.clearFirestore()
  await seed(async db => {
    for (const [email, role] of [[ADMIN, 'admin'], [MANAGER, 'manager'], [EXEC, 'executive'], [EXEC2, 'executive'], [ACCOUNTS, 'accounts'], [DESK, 'gre-desk']]) await setDoc(doc(db, `allowlist/${email}`), { role })
  })
})

describe('settingsRoles: junk settings give the defaults', () => {
  const JUNK = [['string', 'x'], ['number', 7], ['null', null], ['list', []], ['boolean', true]]
  const defaultsHold = async () => {
    for (const id of BOTH) {
      await assertSucceeds(save(ADMIN, id))
      await assertFails(save(EXEC, id))
      await assertSucceeds(save(MANAGER, id))
    }
  }
  it.each(JUNK)('security is a %s', async (_label, value) => { await settings({ security: value }); await defaultsHold() })
  it.each(JUNK)('settingsRoles is a %s', async (_label, value) => { await settings({ security: { settingsRoles: value } }); await defaultsHold() })
  it.each([['string', 'manager'], ['number', 7], ['null', null], ['map', { a: 1 }]])('settingsRoles.templates is a %s', async (_label, value) => {
    await settings({ security: { settingsRoles: { templates: value } } })
    await defaultsHold()
  })
  it.each([['string', 'x'], ['number', 7], ['null', null], ['map', { a: 1 }]])('settingsRoles.leadStatuses is a %s', async (_label, value) => {
    await settings({ security: { settingsRoles: { leadStatuses: value } } })
    await defaultsHold()
  })
})

describe('settingsRoles: edges', () => {
  it('empty lists leave admin and owner only', async () => {
    await settings({ security: { settingsRoles: { templates: [], leadStatuses: [] } } })
    for (const id of BOTH) {
      for (const who of [ADMIN, OWNER]) await assertSucceeds(save(who, id))
      for (const who of [MANAGER, EXEC, ACCOUNTS]) await assertFails(save(who, id))
    }
  })
  it('signed-out, strangers, buyers and unverified staff never write, whatever the lists say', async () => {
    await settings({ security: { settingsRoles: { templates: ['', 'manager', 'gre-desk'], leadStatuses: [''] } } })
    for (const id of BOTH) {
      await assertFails(setDoc(doc(env.unauthenticatedContext().firestore(), `shared_documents/${id}`), { doc: {} }))
      await assertFails(save(NOBODY, id))
      await assertFails(save(DESK, id))
      await assertFails(setDoc(doc(as(BUYER, { portalCustomerId: 'C1' }), `shared_documents/${id}`), { doc: {} }))
      await assertFails(setDoc(doc(as(MANAGER, { email_verified: false }), `shared_documents/${id}`), { doc: {} }))
    }
  })
  it('a role on the list cannot raise itself through crm_settings', async () => {
    await assertFails(save(MANAGER, 'crm_settings', { security: { settingsRoles: { templates: ['executive'] } } }))
  })
})

describe('lead_activities', () => {
  const NOTE = 'lead_activities/n'
  const old = { lead_id: 'L1', at: '2026-12-01T00:00:00Z', kind: 'note', author_email: EXEC, author_name: 'E', body: 'first', meta: null, edited_at: null }
  const entry = (body, by, at = 'now') => ({ body, at, by })
  const edit = (who, body, history, extra = {}) => updateDoc(doc(as(who), NOTE), { body, edited_at: 'now', history, ...extra })
  const voidNote = who => updateDoc(doc(as(who), NOTE), { voidedAt: serverTimestamp(), voidedBy: who })
  beforeEach(() => seed(db => setDoc(doc(db, NOTE), old)))

  it('a note cannot be created under another person\'s name', async () => {
    await assertSucceeds(setDoc(doc(as(EXEC), 'lead_activities/mine'), old))
    await assertFails(setDoc(doc(as(EXEC2), 'lead_activities/forged'), old))
  })
  it('an edit cannot change the author, creation time, lead or kind along the way', async () => {
    for (const extra of [{ author_email: ADMIN }, { author_name: 'Z' }, { at: '2020-01-01T00:00:00Z' }, { lead_id: 'L2' }, { kind: 'call' }, { meta: { a: 1 } }]) await assertFails(edit(EXEC, 'second', [entry('first', EXEC)], extra))
  })
  it('older history cannot be dropped, reordered, rewritten or padded', async () => {
    await assertSucceeds(edit(EXEC, 'second', [entry('first', EXEC)]))
    await assertSucceeds(edit(EXEC, 'third', [entry('first', EXEC), entry('second', EXEC)]))
    const [one, two, three] = ['first', 'second', 'third'].map(body => entry(body, EXEC))
    for (const history of [[three], [two, three], [two, one, three], [entry('changed', EXEC), two, three], [one, two, three, three], [one, two], []]) await assertFails(edit(EXEC, 'fourth', history))
    await assertFails(updateDoc(doc(as(EXEC), NOTE), { history: deleteField() }))
    await assertFails(setDoc(doc(as(EXEC), NOTE), { ...old, body: 'fresh' }))
    await assertSucceeds(edit(EXEC, 'fourth', [one, two, three]))
  })
  it('history alone, or an entry with extra keys or another time, is refused', async () => {
    await assertFails(updateDoc(doc(as(EXEC), NOTE), { history: [entry('first', EXEC)] }))
    await assertFails(edit(EXEC, 'second', [{ ...entry('first', EXEC), note: 'x' }]))
    await assertFails(edit(EXEC, 'second', [entry('first', EXEC, 'later')]))
  })
  it('admin edits another person\'s note under the admin\'s own name; colleagues cannot', async () => {
    await assertFails(edit(ADMIN, 'second', [entry('first', EXEC)]))
    await assertSucceeds(edit(ADMIN, 'second', [entry('first', ADMIN)]))
    for (const who of [EXEC2, MANAGER]) await assertFails(edit(who, 'third', [entry('first', ADMIN), entry('second', who)]))
  })
  it('body limit: 4000 passes, 4001 and non-text fail; an old note without a body still edits', async () => {
    await assertFails(edit(EXEC, 'x'.repeat(4001), [entry('first', EXEC)]))
    await assertFails(edit(EXEC, 5, [entry('first', EXEC)]))
    await assertSucceeds(edit(EXEC, 'x'.repeat(4000), [entry('first', EXEC)]))
    const { body: _body, ...bare } = old
    await seed(db => setDoc(doc(db, NOTE), bare))
    await assertSucceeds(edit(EXEC, 'second', [entry('', EXEC)]))
  })
  it('void: author or admin only, server time only, nothing smuggled in', async () => {
    for (const who of [EXEC2, MANAGER, ACCOUNTS, DESK, NOBODY]) await assertFails(voidNote(who))
    await assertFails(updateDoc(doc(as(EXEC), NOTE), { voidedAt: Timestamp.now(), voidedBy: EXEC }))
    await assertFails(updateDoc(doc(as(EXEC), NOTE), { voidedAt: serverTimestamp() }))
    await assertFails(updateDoc(doc(as(EXEC), NOTE), { voidedAt: serverTimestamp(), voidedBy: EXEC, history: [] }))
    await assertSucceeds(voidNote(ADMIN))
  })
  it('a voided note is frozen: no second void, un-void, edit or delete, for anyone', async () => {
    await assertSucceeds(voidNote(EXEC))
    for (const who of [EXEC, ADMIN, OWNER]) {
      await assertFails(voidNote(who))
      await assertFails(updateDoc(doc(as(who), NOTE), { voidedAt: deleteField(), voidedBy: deleteField() }))
      await assertFails(edit(who, 'second', [entry('first', who)]))
      await assertFails(setDoc(doc(as(who), NOTE), old))
      await assertFails(deleteDoc(doc(as(who), NOTE)))
    }
    await assertSucceeds(getDoc(doc(as(MANAGER), NOTE)))
  })
  it('delete and re-create in one batch does not reset a note', async () => {
    const db = as(EXEC)
    await assertFails(writeBatch(db).delete(doc(db, NOTE)).set(doc(db, NOTE), { ...old, body: 'new' }).commit())
  })
})

describe('server-only collections', () => {
  const PATHS = ['settings_audit/a', 'export_log/a', 'export_limits/a', `user_sessions/${EXEC}/devices/d1`, `user_sessions/${MANAGER}/devices/d1`]
  const EVERYONE = [OWNER, ADMIN, MANAGER, EXEC, ACCOUNTS, DESK, NOBODY]
  beforeEach(() => seed(async db => { for (const path of PATHS) await setDoc(doc(db, path), { by: EXEC, count: 1 }) }))

  it.each(PATHS)('no client creates, updates or deletes %s', async path => {
    for (const who of EVERYONE) {
      await assertFails(updateDoc(doc(as(who), path), { count: 0 }))
      await assertFails(deleteDoc(doc(as(who), path)))
      await assertFails(setDoc(doc(as(who), `${path}-new`), { by: who }))
    }
  })
  it('audit logs list for admin and owner only; counters for nobody', async () => {
    for (const name of ['settings_audit', 'export_log']) {
      for (const who of [ADMIN, OWNER]) expect((await getDocs(collection(as(who), name))).size).toBe(1)
      for (const who of [MANAGER, EXEC, ACCOUNTS, DESK, NOBODY]) {
        await assertFails(getDocs(collection(as(who), name)))
        await assertFails(getDocs(query(collection(as(who), name), where('by', '==', who))))
      }
      await assertFails(getDocs(collection(as(BUYER, { portalCustomerId: 'C1' }), name)))
    }
    for (const who of EVERYONE) await assertFails(getDocs(collection(as(who), 'export_limits')))
  })
  it('collection-group queries open nothing to staff', async () => {
    for (const name of ['devices', 'settings_audit', 'export_log', 'export_limits']) for (const who of [MANAGER, EXEC, ACCOUNTS, DESK, NOBODY]) {
      await assertFails(getDocs(collectionGroup(as(who), name)))
      await assertFails(getDocs(query(collectionGroup(as(who), name), where('by', '==', who))))
    }
  })
  it('sessions: another person, an unverified or signed-out caller read nothing', async () => {
    await assertFails(getDocs(collection(as(MANAGER), `user_sessions/${EXEC}/devices`)))
    await assertFails(getDocs(collection(as(EXEC, { email_verified: false }), `user_sessions/${EXEC}/devices`)))
    await assertFails(getDocs(collection(env.unauthenticatedContext().firestore(), `user_sessions/${EXEC}/devices`)))
    await assertSucceeds(getDocs(collection(as(OWNER), `user_sessions/${EXEC}/devices`)))
  })
})
