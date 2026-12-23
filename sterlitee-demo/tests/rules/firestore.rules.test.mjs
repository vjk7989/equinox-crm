import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { collection, deleteDoc, doc, getDoc, getDocs, setDoc, updateDoc } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const PROJECT_ID = 'demo-regal-park'
const OWNER = 'info@sterlitee.com'
const MEMBER = 'member@example.com'
const ADMIN = 'boss@example.com'
const OTHER = 'other@example.com'
const STRANGER = 'stranger@example.com'

let env

const verified = (email, uid = email) => env.authenticatedContext(uid, { email, email_verified: true }).firestore()
const unverified = email => env.authenticatedContext(email, { email, email_verified: false }).firestore()
const anonymous = () => env.unauthenticatedContext().firestore()

beforeAll(async () => {
  env = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') },
  })
})

afterAll(async () => {
  await env?.cleanup()
})

beforeEach(async () => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore()
    await setDoc(doc(db, 'allowlist', MEMBER), { role: 'member' })
    await setDoc(doc(db, 'allowlist', ADMIN), { role: 'admin' })
    await setDoc(doc(db, 'allowlist', OTHER), { role: 'member' })
    await setDoc(doc(db, 'shared_documents', 'leads'), { version: 1 })
    await setDoc(doc(db, 'shared_documents', 'access'), { version: 1 })
    await setDoc(doc(db, 'lead_activities', 'a1'), { lead_id: 'L1', author_email: MEMBER, body: 'hi' })
    await setDoc(doc(db, 'activity_log', 'e1'), { email: MEMBER, event: 'login' })
    await setDoc(doc(db, 'usernames', 'member'), { email: MEMBER })
    await setDoc(doc(db, 'shared_documents', 'rates'), { version: 1 })
    await setDoc(doc(db, 'integrations', 'whatsapp'), { token: 'x' })
    await setDoc(doc(db, 'calendar_sync', 'state'), { lastPulledAt: 1, links: {} })
  })
})

describe('unauthenticated', () => {
  it('is denied on every collection, read and write', async () => {
    const db = anonymous()
    await assertFails(getDoc(doc(db, 'shared_documents', 'leads')))
    await assertFails(setDoc(doc(db, 'shared_documents', 'leads'), { version: 2 }))
    await assertFails(getDoc(doc(db, 'lead_activities', 'a1')))
    await assertFails(setDoc(doc(db, 'lead_activities', 'a2'), { author_email: MEMBER }))
    await assertFails(setDoc(doc(db, 'activity_log', 'e2'), { email: MEMBER }))
    await assertFails(getDoc(doc(db, 'activity_log', 'e1')))
    await assertFails(getDoc(doc(db, 'allowlist', MEMBER)))
    await assertFails(setDoc(doc(db, 'allowlist', STRANGER), { role: 'admin' }))
  })
})

describe('unverified email', () => {
  it('is denied even when allowlisted', async () => {
    const db = unverified(MEMBER)
    await assertFails(getDoc(doc(db, 'shared_documents', 'leads')))
    await assertFails(setDoc(doc(db, 'lead_activities', 'a2'), { author_email: MEMBER }))
    await assertFails(setDoc(doc(db, 'activity_log', 'e2'), { email: MEMBER }))
    await assertFails(getDoc(doc(db, 'allowlist', MEMBER)))
  })

  it('is denied for the owner email too', async () => {
    const db = unverified(OWNER)
    await assertFails(getDoc(doc(db, 'shared_documents', 'leads')))
    await assertFails(setDoc(doc(db, 'shared_documents', 'access'), { version: 2 }))
  })

  it('is denied when email_verified is missing from the token', async () => {
    const db = env.authenticatedContext('nov', { email: MEMBER }).firestore()
    await assertFails(getDoc(doc(db, 'shared_documents', 'leads')))
  })
})

describe('verified but not allowlisted', () => {
  it('cannot read or write shared documents, activities or the allowlist', async () => {
    const db = verified(STRANGER)
    await assertFails(getDoc(doc(db, 'shared_documents', 'leads')))
    await assertFails(setDoc(doc(db, 'shared_documents', 'leads'), { version: 2 }))
    await assertFails(getDoc(doc(db, 'lead_activities', 'a1')))
    await assertFails(setDoc(doc(db, 'lead_activities', 'a2'), { author_email: STRANGER }))
    await assertFails(getDoc(doc(db, 'allowlist', MEMBER)))
    await assertFails(setDoc(doc(db, 'allowlist', STRANGER), { role: 'admin' }))
  })

  it('reading its own (missing) allowlist entry is allowed, so the client can detect "not listed"', async () => {
    await assertSucceeds(getDoc(doc(verified(STRANGER), 'allowlist', STRANGER)))
  })
})

describe('listed member', () => {
  it('reads and writes an ordinary document, not the old record arrays', async () => {
    const db = verified(MEMBER)
    await assertSucceeds(getDoc(doc(db, 'shared_documents', 'appearance')))
    await assertSucceeds(setDoc(doc(db, 'shared_documents', 'appearance'), { version: 2 }))
    await assertFails(getDoc(doc(db, 'shared_documents', 'leads')))
    await assertFails(setDoc(doc(db, 'shared_documents', 'leads'), { version: 2 }))
    await assertFails(setDoc(doc(db, 'shared_documents', 'inventory'), { version: 1 }))
  })

  it('reads but cannot write the access document', async () => {
    const db = verified(MEMBER)
    await assertSucceeds(getDoc(doc(db, 'shared_documents', 'access')))
    await assertFails(setDoc(doc(db, 'shared_documents', 'access'), { version: 2 }))
    await assertFails(deleteDoc(doc(db, 'shared_documents', 'access')))
  })

  it('cannot write the allowlist, including promoting itself', async () => {
    const db = verified(MEMBER)
    await assertFails(setDoc(doc(db, 'allowlist', MEMBER), { role: 'admin' }))
    await assertFails(setDoc(doc(db, 'allowlist', STRANGER), { role: 'member' }))
    await assertFails(deleteDoc(doc(db, 'allowlist', OTHER)))
  })

  it("reads its own allowlist entry but not another user's", async () => {
    const db = verified(MEMBER)
    await assertSucceeds(getDoc(doc(db, 'allowlist', MEMBER)))
    await assertFails(getDoc(doc(db, 'allowlist', OTHER)))
    await assertFails(getDoc(doc(db, 'allowlist', ADMIN)))
  })

  it('works with a mixed-case token email', async () => {
    const db = verified('Member@Example.COM')
    await assertSucceeds(getDoc(doc(db, 'shared_documents', 'appearance')))
    await assertSucceeds(setDoc(doc(db, 'shared_documents', 'appearance'), { version: 3 }))
    await assertSucceeds(getDoc(doc(db, 'allowlist', MEMBER)))
  })
})

describe('listed admin (allowlist role admin)', () => {
  it('writes the access document and the allowlist', async () => {
    const db = verified(ADMIN)
    await assertSucceeds(setDoc(doc(db, 'shared_documents', 'access'), { version: 2 }))
    await assertSucceeds(setDoc(doc(db, 'allowlist', STRANGER), { role: 'member' }))
    await assertSucceeds(getDoc(doc(db, 'allowlist', OTHER)))
    await assertSucceeds(deleteDoc(doc(db, 'allowlist', OTHER)))
  })

  it('mixed-case admin email still counts as admin', async () => {
    await assertSucceeds(setDoc(doc(verified('BOSS@example.com'), 'shared_documents', 'access'), { version: 2 }))
  })

  it('a role other than exactly "admin" is not admin', async () => {
    await env.withSecurityRulesDisabled(context => setDoc(doc(context.firestore(), 'allowlist', MEMBER), { role: 'Admin' }))
    await assertFails(setDoc(doc(verified(MEMBER), 'shared_documents', 'access'), { version: 2 }))
  })
})

// An edit of the seeded note a1 ('hi'), in the only shape the rules accept.
const noteEdit = (body, by) => ({ body, edited_at: 'now', history: [{ body: 'hi', at: 'now', by }] })

describe('owner info@sterlitee.com without an allowlist doc', () => {
  it('has full access', async () => {
    const db = verified(OWNER)
    await assertSucceeds(getDoc(doc(db, 'shared_documents', 'leads')))
    await assertSucceeds(setDoc(doc(db, 'shared_documents', 'access'), { version: 2 }))
    await assertSucceeds(setDoc(doc(db, 'allowlist', STRANGER), { role: 'admin' }))
    await assertSucceeds(getDoc(doc(db, 'allowlist', MEMBER)))
    await assertSucceeds(getDoc(doc(db, 'activity_log', 'e1')))
    await assertSucceeds(updateDoc(doc(db, 'lead_activities', 'a1'), noteEdit('edited by owner', OWNER)))
    await assertFails(deleteDoc(doc(db, 'lead_activities', 'a1')))
  })

  it('works with a mixed-case owner email', async () => {
    await assertSucceeds(setDoc(doc(verified('Info@Sterlitee.com'), 'shared_documents', 'access'), { version: 2 }))
  })

  it('a look-alike owner email is not the owner', async () => {
    await assertFails(getDoc(doc(verified('info@sterlitee.com.evil.example'), 'shared_documents', 'leads')))
  })
})

describe('lead_activities', () => {
  it('listed users read and create', async () => {
    const db = verified(OTHER)
    await assertSucceeds(getDoc(doc(db, 'lead_activities', 'a1')))
    await assertSucceeds(setDoc(doc(db, 'lead_activities', 'a2'), { lead_id: 'L1', author_email: OTHER, body: 'x' }))
  })

  it('author may edit, keeping the old text, but not delete', async () => {
    const db = verified(MEMBER)
    await assertSucceeds(updateDoc(doc(db, 'lead_activities', 'a1'), noteEdit('edited', MEMBER)))
    await assertFails(deleteDoc(doc(db, 'lead_activities', 'a1')))
  })

  it('author match is case-insensitive on the token email', async () => {
    await assertSucceeds(updateDoc(doc(verified('MEMBER@example.com'), 'lead_activities', 'a1'), noteEdit('edited', MEMBER)))
  })

  it('a non-author listed member may not update or delete', async () => {
    const db = verified(OTHER)
    await assertFails(updateDoc(doc(db, 'lead_activities', 'a1'), { body: 'hijack' }))
    await assertFails(deleteDoc(doc(db, 'lead_activities', 'a1')))
  })

  it('admin may edit anyone\'s activity, but not delete it', async () => {
    const db = verified(ADMIN)
    await assertSucceeds(updateDoc(doc(db, 'lead_activities', 'a1'), noteEdit('moderated', ADMIN)))
    await assertFails(deleteDoc(doc(db, 'lead_activities', 'a1')))
  })

  it('an author who was removed from the allowlist loses update rights', async () => {
    await env.withSecurityRulesDisabled(context => deleteDoc(doc(context.firestore(), 'allowlist', MEMBER)))
    await assertFails(updateDoc(doc(verified(MEMBER), 'lead_activities', 'a1'), { body: 'late edit' }))
  })
})

describe('activity_log', () => {
  it('create with own email is allowed', async () => {
    await assertSucceeds(setDoc(doc(verified(MEMBER), 'activity_log', 'e2'), { email: MEMBER, event: 'login' }))
  })

  it('create with own email in mixed case token is allowed when stored lower-cased', async () => {
    await assertSucceeds(setDoc(doc(verified('Member@Example.com'), 'activity_log', 'e2'), { email: MEMBER, event: 'login' }))
  })

  it('create with another email is denied', async () => {
    await assertFails(setDoc(doc(verified(MEMBER), 'activity_log', 'e2'), { email: OTHER, event: 'login' }))
  })

  it('create without an email field is denied', async () => {
    await assertFails(setDoc(doc(verified(MEMBER), 'activity_log', 'e2'), { event: 'login' }))
  })

  it('read by a non-admin is denied, read by an admin is allowed', async () => {
    await assertFails(getDoc(doc(verified(MEMBER), 'activity_log', 'e1')))
    await assertSucceeds(getDoc(doc(verified(ADMIN), 'activity_log', 'e1')))
  })

  it('entries cannot be updated or deleted, even by an admin', async () => {
    await assertFails(updateDoc(doc(verified(MEMBER), 'activity_log', 'e1'), { event: 'tamper' }))
    await assertFails(deleteDoc(doc(verified(ADMIN), 'activity_log', 'e1')))
  })
})

describe('usernames (server-only)', () => {
  const callers = [
    ['unauthenticated', () => anonymous()],
    ['listed member', () => verified(MEMBER)],
    ['admin', () => verified(ADMIN)],
    ['owner', () => verified(OWNER)],
  ]

  it.each(callers)('%s is denied get, list, create, update and delete', async (_label, dbOf) => {
    const db = dbOf()
    await assertFails(getDoc(doc(db, 'usernames', 'member')))
    await assertFails(getDoc(doc(db, 'usernames', 'nobody')))
    await assertFails(getDocs(collection(db, 'usernames')))
    await assertFails(setDoc(doc(db, 'usernames', 'fresh'), { email: OTHER }))
    await assertFails(setDoc(doc(db, 'usernames', 'member'), { email: OTHER }))
    await assertFails(updateDoc(doc(db, 'usernames', 'member'), { email: OTHER }))
    await assertFails(deleteDoc(doc(db, 'usernames', 'member')))
  })
})

describe('admin-only writes (regression)', () => {
  it('allowlist write: member and unlisted denied, admin and owner allowed', async () => {
    await assertFails(setDoc(doc(verified(MEMBER), 'allowlist', 'new@example.com'), { role: 'member' }))
    await assertFails(updateDoc(doc(verified(MEMBER), 'allowlist', MEMBER), { role: 'admin' }))
    await assertFails(setDoc(doc(verified(STRANGER), 'allowlist', STRANGER), { role: 'member' }))
    await assertFails(setDoc(doc(anonymous(), 'allowlist', STRANGER), { role: 'member' }))
    await assertSucceeds(setDoc(doc(verified(ADMIN), 'allowlist', 'new@example.com'), { role: 'member' }))
    await assertSucceeds(setDoc(doc(verified(OWNER), 'allowlist', 'new2@example.com'), { role: 'admin' }))
  })

  it('access write: member and unlisted denied, admin and owner allowed', async () => {
    await assertFails(setDoc(doc(verified(MEMBER), 'shared_documents', 'access'), { version: 9 }))
    await assertFails(updateDoc(doc(verified(MEMBER), 'shared_documents', 'access'), { version: 9 }))
    await assertFails(setDoc(doc(verified(STRANGER), 'shared_documents', 'access'), { version: 9 }))
    await assertFails(setDoc(doc(anonymous(), 'shared_documents', 'access'), { version: 9 }))
    await assertSucceeds(updateDoc(doc(verified(ADMIN), 'shared_documents', 'access'), { version: 9 }))
    await assertSucceeds(setDoc(doc(verified(OWNER), 'shared_documents', 'access'), { version: 10 }))
  })
})

describe('shared_documents/rates (admin-only write)', () => {
  it('listed member reads but cannot create, update or delete rates', async () => {
    const db = verified(MEMBER)
    await assertSucceeds(getDoc(doc(db, 'shared_documents', 'rates')))
    await assertFails(setDoc(doc(db, 'shared_documents', 'rates'), { version: 2 }))
    await assertFails(updateDoc(doc(db, 'shared_documents', 'rates'), { version: 2 }))
    await assertFails(deleteDoc(doc(db, 'shared_documents', 'rates')))
  })

  it('unlisted and unauthenticated cannot read or write rates', async () => {
    await assertFails(getDoc(doc(verified(STRANGER), 'shared_documents', 'rates')))
    await assertFails(setDoc(doc(verified(STRANGER), 'shared_documents', 'rates'), { version: 2 }))
    await assertFails(getDoc(doc(anonymous(), 'shared_documents', 'rates')))
  })

  it('admin and owner write rates', async () => {
    await assertSucceeds(updateDoc(doc(verified(ADMIN), 'shared_documents', 'rates'), { version: 2 }))
    await assertSucceeds(setDoc(doc(verified(OWNER), 'shared_documents', 'rates'), { version: 3 }))
  })

  it('look-alike ids are not admin-only: listed member writes "leads2", "inventory2" and "rates2"', async () => {
    const db = verified(MEMBER)
    await assertSucceeds(setDoc(doc(db, 'shared_documents', 'leads2'), { version: 5 }))
    await assertSucceeds(setDoc(doc(db, 'shared_documents', 'inventory2'), { version: 5 }))
    await assertSucceeds(setDoc(doc(db, 'shared_documents', 'rates2'), { version: 1 }))
  })

  it('id match is case-sensitive: "Rates" is a different, member-writable doc', async () => {
    await assertSucceeds(setDoc(doc(verified(MEMBER), 'shared_documents', 'Rates'), { version: 1 }))
  })
})

describe('integrations (server-only, default deny)', () => {
  it.each([
    ['unauthenticated', () => anonymous(), false],
    ['listed member', () => verified(MEMBER), false],
    ['admin', () => verified(ADMIN), true],
    ['owner', () => verified(OWNER), true],
  ])('%s is denied list and write; get too, except admin reading integrations/whatsapp', async (_label, dbOf, readsWhatsapp) => {
    const db = dbOf()
    if (readsWhatsapp) await assertSucceeds(getDoc(doc(db, 'integrations', 'whatsapp')))
    else await assertFails(getDoc(doc(db, 'integrations', 'whatsapp')))
    await assertFails(getDocs(collection(db, 'integrations')))
    await assertFails(setDoc(doc(db, 'integrations', 'whatsapp'), { token: 'y' }))
    await assertFails(setDoc(doc(db, 'integrations', 'new'), { token: 'y' }))
    await assertFails(deleteDoc(doc(db, 'integrations', 'whatsapp')))
  })
})

describe('calendar_sync (server-only)', () => {
  it.each([
    ['unauthenticated', () => anonymous()],
    ['listed member', () => verified(MEMBER)],
    ['admin', () => verified(ADMIN)],
    ['owner', () => verified(OWNER)],
  ])('%s is denied get, list, create, update and delete', async (_label, dbOf) => {
    const db = dbOf()
    await assertFails(getDoc(doc(db, 'calendar_sync', 'state')))
    await assertFails(getDoc(doc(db, 'calendar_sync', 'missing')))
    await assertFails(getDocs(collection(db, 'calendar_sync')))
    await assertFails(setDoc(doc(db, 'calendar_sync', 'state'), { lastPulledAt: 2, links: {} }))
    await assertFails(setDoc(doc(db, 'calendar_sync', 'other'), { x: 1 }))
    await assertFails(updateDoc(doc(db, 'calendar_sync', 'state'), { lastPulledAt: 3 }))
    await assertFails(deleteDoc(doc(db, 'calendar_sync', 'state')))
  })
})
