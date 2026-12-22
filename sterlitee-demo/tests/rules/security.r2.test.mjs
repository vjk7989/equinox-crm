import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { collection, deleteDoc, doc, getDoc, getDocs, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const OWNER = 'info@sterlitee.com'
const ADMIN = 'boss@example.com'
const MANAGER = 'manager@example.com'
const EXEC = 'e@example.com'
const ACCOUNTS = 'a@example.com'
const DESK = 'desk@example.com'
let env
const as = email => env.authenticatedContext(email, { email, email_verified: true }).firestore()
const seed = write => env.withSecurityRulesDisabled(context => write(context.firestore()))
const security = value => seed(db => setDoc(doc(db, 'shared_documents/crm_settings'), { doc: value ? { security: value } : {}, updatedAt: 'x' }))

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park', firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') } })
})
afterAll(async () => { await env?.cleanup() })
beforeEach(async () => {
  await env.clearFirestore()
  await seed(async db => {
    for (const [email, role] of [[ADMIN, 'admin'], [MANAGER, 'manager'], [EXEC, 'executive'], [ACCOUNTS, 'accounts'], [DESK, 'gre-desk']]) await setDoc(doc(db, `allowlist/${email}`), { role })
    await setDoc(doc(db, 'lead_activities/old'), { lead_id: 'L1', at: '2026-12-01T00:00:00Z', kind: 'note', author_email: EXEC, author_name: 'E', body: 'first', meta: null, edited_at: null })
  })
})

const write = (who, id) => setDoc(doc(as(who), `shared_documents/${id}`), { doc: {}, updatedAt: 'y' })

describe('settingsRoles on lead_settings and templates', () => {
  // The live document has no security key, so no document, no key and an empty key must all give the defaults.
  describe.each([['no crm_settings document', null], ['no security key', false], ['empty security key', {}]])('%s', (_label, value) => {
    beforeEach(async () => { if (value !== null) await security(value || undefined) })
    it('admin and owner write both', async () => {
      for (const who of [ADMIN, OWNER]) for (const id of ['lead_settings', 'templates']) await assertSucceeds(write(who, id))
    })
    // lead_settings too: the Templates page saves status and stage triggers there.
    it('manager writes both, executive neither', async () => {
      for (const id of ['lead_settings', 'templates']) {
        await assertSucceeds(write(MANAGER, id))
        await assertFails(write(EXEC, id))
      }
    })
    it('other staff and the desk write neither', async () => {
      for (const who of [ACCOUNTS, DESK]) for (const id of ['lead_settings', 'templates']) await assertFails(write(who, id))
    })
    it('other shared documents are unchanged', async () => {
      await assertSucceeds(write(EXEC, 'appearance'))
      await assertFails(write(EXEC, 'crm_settings'))
    })
  })

  it('admin-set lists replace the defaults', async () => {
    await security({ settingsRoles: { templates: ['accounts'], leadStatuses: [] } })
    await assertSucceeds(write(ACCOUNTS, 'templates'))
    await assertFails(write(MANAGER, 'templates'))
    await assertFails(write(MANAGER, 'lead_settings'))
    await assertFails(deleteDoc(doc(as(EXEC), 'shared_documents/templates')))
    await assertSucceeds(write(ADMIN, 'lead_settings'))
  })
  it('a statuses role writes lead_settings only, a templates role both', async () => {
    await security({ settingsRoles: { templates: ['executive'], leadStatuses: ['accounts'] } })
    await assertSucceeds(write(ACCOUNTS, 'lead_settings'))
    await assertFails(write(ACCOUNTS, 'templates'))
    for (const id of ['lead_settings', 'templates']) await assertSucceeds(write(EXEC, id))
    await assertFails(write(MANAGER, 'lead_settings'))
  })
})

describe('lead_activities: no delete, void or edit with history', () => {
  const note = who => doc(as(who), 'lead_activities/old')
  const edit = (who, body, history) => updateDoc(note(who), { body, edited_at: 'now', history })
  const entry = (body, by) => ({ body, at: 'now', by })

  it('nobody deletes, the author and admin included', async () => {
    for (const who of [EXEC, ADMIN, OWNER]) await assertFails(deleteDoc(note(who)))
  })
  it('a note written before this rule stays readable and editable', async () => {
    await assertSucceeds(getDoc(note(MANAGER)))
    await assertSucceeds(edit(EXEC, 'second', [entry('first', EXEC)]))
    await assertSucceeds(edit(ADMIN, 'third', [entry('first', EXEC), entry('second', ADMIN)]))
  })
  it('an edit must keep the previous text', async () => {
    await assertFails(updateDoc(note(EXEC), { body: 'second', edited_at: 'now' }))
    await assertFails(edit(EXEC, 'second', []))
    await assertFails(edit(EXEC, 'second', [entry('something else', EXEC)]))
    await assertFails(edit(EXEC, 'second', [entry('first', ADMIN)]))
    await assertSucceeds(edit(EXEC, 'second', [entry('first', EXEC)]))
    await assertFails(edit(EXEC, 'third', [entry('second', EXEC)]))
  })
  it('nothing else can be changed', async () => {
    await assertFails(updateDoc(note(EXEC), { author_email: ADMIN }))
    await assertFails(updateDoc(note(EXEC), { body: 'x'.repeat(4001), edited_at: 'now', history: [entry('first', EXEC)] }))
    await assertFails(updateDoc(note(MANAGER), { voidedAt: serverTimestamp(), voidedBy: MANAGER }))
  })
  it('a void is stamped once with the signed-in user and server time, then the note is frozen', async () => {
    await assertFails(updateDoc(note(EXEC), { voidedAt: serverTimestamp(), voidedBy: ADMIN }))
    await assertFails(updateDoc(note(EXEC), { voidedAt: new Date(2020, 0, 1), voidedBy: EXEC }))
    await assertFails(updateDoc(note(EXEC), { voidedBy: EXEC }))
    await assertFails(updateDoc(note(EXEC), { voidedAt: serverTimestamp(), voidedBy: EXEC, body: '' }))
    await assertSucceeds(updateDoc(note(EXEC), { voidedAt: serverTimestamp(), voidedBy: EXEC }))
    await assertFails(updateDoc(note(ADMIN), { voidedAt: serverTimestamp(), voidedBy: ADMIN }))
    await assertFails(edit(EXEC, 'second', [entry('first', EXEC)]))
  })
  it('create cannot forge void or history fields', async () => {
    const row = { lead_id: 'L1', at: 'now', kind: 'note', author_email: EXEC, author_name: 'E', body: 'n', meta: null, edited_at: null }
    await assertSucceeds(setDoc(doc(as(EXEC), 'lead_activities/new'), row))
    for (const extra of [{ voidedBy: ADMIN }, { voidedAt: serverTimestamp() }, { history: [] }]) await assertFails(setDoc(doc(as(EXEC), 'lead_activities/forged'), { ...row, ...extra }))
  })
})

describe('security records are written by the server only', () => {
  const session = who => `user_sessions/${who}/devices/d1`
  beforeEach(() => seed(async db => {
    for (const path of ['settings_audit/a', 'export_log/a', 'export_limits/a', session(EXEC), session(MANAGER)]) await setDoc(doc(db, path), { by: EXEC })
  }))

  it.each(['settings_audit/a', 'export_log/a'])('%s: admin reads, nobody writes', async path => {
    await assertSucceeds(getDoc(doc(as(ADMIN), path)))
    for (const who of [MANAGER, EXEC]) await assertFails(getDoc(doc(as(who), path)))
    for (const who of [OWNER, ADMIN, EXEC]) {
      await assertFails(setDoc(doc(as(who), path), { by: who }))
      await assertFails(deleteDoc(doc(as(who), path)))
    }
  })
  it('export alerts: only the recipient reads, no client creates one', async () => {
    await seed(db => setDoc(doc(db, 'notifications/export-1'), { toEmail: ADMIN, kind: 'export_alert', read: false }))
    await assertSucceeds(getDoc(doc(as(ADMIN), 'notifications/export-1')))
    await assertFails(getDoc(doc(as(EXEC), 'notifications/export-1')))
    await assertFails(setDoc(doc(as(ADMIN), 'notifications/export-2'), { toEmail: ADMIN, kind: 'export_alert', read: false }))
  })
  it('export counters are closed to every client', async () => {
    for (const who of [ADMIN, EXEC]) {
      await assertFails(getDoc(doc(as(who), 'export_limits/a')))
      await assertFails(setDoc(doc(as(who), 'export_limits/a'), { count: 0 }))
    }
  })
  it('sessions: own and admin read, nobody writes', async () => {
    await assertSucceeds(getDoc(doc(as(EXEC), session(EXEC))))
    await assertSucceeds(getDocs(collection(as(EXEC), `user_sessions/${EXEC}/devices`)))
    await assertSucceeds(getDoc(doc(as(DESK), `user_sessions/${DESK}/devices/d1`)))
    await assertSucceeds(getDocs(collection(as(ADMIN), `user_sessions/${EXEC}/devices`)))
    await assertFails(getDoc(doc(as(EXEC), session(MANAGER))))
    for (const who of [ADMIN, EXEC]) {
      await assertFails(setDoc(doc(as(who), session(EXEC)), { label: 'x' }))
      await assertFails(updateDoc(doc(as(who), session(EXEC)), { endedAt: null }))
      await assertFails(deleteDoc(doc(as(who), session(EXEC))))
    }
  })
})
