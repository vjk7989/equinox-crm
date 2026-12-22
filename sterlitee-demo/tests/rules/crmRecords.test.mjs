import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { collection, deleteDoc, doc, getDoc, getDocs, query, serverTimestamp, setDoc, updateDoc, where } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const OWNER = 'info@sterlitee.com'
const ADMIN = 'boss@example.com'
const MGR = 'manager@example.com'
const EXEC = 'exec@example.com'
const EXEC2 = 'exec2@example.com'
const ACC = 'accounts@example.com'
const HR = 'hr@example.com'
const STRANGER = 'stranger@example.com'

let env
const as = email => env.authenticatedContext(email, { email, email_verified: true }).firestore()
const anon = () => env.unauthenticatedContext().firestore()
const seed = fn => env.withSecurityRulesDisabled(async ctx => fn(ctx.firestore()))
const lead = (extra = {}) => ({ config: '3BHK', exec: 'Exec', execEmail: EXEC, phone: '9876543210', created: serverTimestamp(), ...extra })

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park', firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') } })
})
afterAll(async () => { await env?.cleanup() })
beforeEach(async () => {
  await env.clearFirestore()
  await seed(async db => {
    await setDoc(doc(db, `allowlist/${ADMIN}`), { role: 'admin' })
    for (const [email, role] of [[MGR, 'manager'], [EXEC, 'executive'], [EXEC2, 'executive'], [ACC, 'accounts'], [HR, 'hr']]) await setDoc(doc(db, `allowlist/${email}`), { role })
    await setDoc(doc(db, 'crm_leads/mine'), { config: '3BHK', exec: 'E', execEmail: EXEC, phone: '9876543210', created: new Date('2026-01-01') })
    await setDoc(doc(db, 'crm_leads/theirs'), { config: '3BHK', exec: 'E2', execEmail: EXEC2, phone: '', created: new Date('2026-01-01') })
    await setDoc(doc(db, 'crm_leads/legacy'), { config: '3BHK', exec: 'E', execEmail: EXEC, phone: '123', created: new Date('2026-01-01') })
    for (const c of ['crm_deals', 'crm_visits', 'crm_tasks']) {
      await setDoc(doc(db, `${c}/mine`), { execEmail: EXEC, created: new Date('2026-01-01') })
      await setDoc(doc(db, `${c}/theirs`), { execEmail: EXEC2, created: new Date('2026-01-01') })
    }
    await setDoc(doc(db, 'crm_payments/p1'), { dealId: 'd', created: new Date('2026-01-01'), execEmail: EXEC })
    await setDoc(doc(db, 'crm_units/v-12'), { unitNo: 'V-12', plotArea: 200, status: 'Available', created: new Date('2026-01-01') })
    await setDoc(doc(db, 'migrations/m0'), { id: 'm0' })
    await setDoc(doc(db, 'shared_public/login'), { support: 'help' })
    await setDoc(doc(db, 'shared_public/other'), { x: 1 })
    await setDoc(doc(db, 'notifications/n1'), { toEmail: EXEC, read: false, title: 't' })
  })
})

const COLLS = ['crm_leads', 'crm_deals', 'crm_visits', 'crm_tasks', 'crm_payments', 'crm_units', 'migrations', 'notifications']

describe('signed-out and unlisted', () => {
  it.each(COLLS)('%s denied to signed-out', async c => {
    await assertFails(getDocs(collection(anon(), c)))
    await assertFails(setDoc(doc(anon(), `${c}/zz`), { a: 1 }))
  })
  it.each(['crm_leads', 'crm_deals', 'crm_visits', 'crm_tasks', 'crm_payments', 'crm_units'])('%s denied to unlisted', async c => {
    await assertFails(getDocs(collection(as(STRANGER), c)))
  })
})

describe('reads', () => {
  it.each(['crm_leads', 'crm_deals', 'crm_visits', 'crm_tasks'])('%s: admin/owner/manager read all', async c => {
    for (const who of [ADMIN, OWNER, MGR]) await assertSucceeds(getDocs(collection(as(who), c)))
  })
  it.each(['crm_leads', 'crm_deals', 'crm_visits', 'crm_tasks'])('%s: exec reads own only', async c => {
    await assertSucceeds(getDoc(doc(as(EXEC), `${c}/mine`)))
    await assertFails(getDoc(doc(as(EXEC), `${c}/theirs`)))
    await assertSucceeds(getDocs(query(collection(as(EXEC), c), where('execEmail', '==', EXEC))))
    await assertFails(getDocs(collection(as(EXEC), c)))
    await assertFails(getDocs(query(collection(as(EXEC), c), where('execEmail', '==', EXEC2))))
  })
  it('mixed-case exec email still matches own rows', async () => {
    await assertSucceeds(getDocs(query(collection(as('Exec@Example.com'), 'crm_leads'), where('execEmail', '==', EXEC))))
  })
  it('ownOnlyRoles from crm_settings is honoured', async () => {
    await seed(db => setDoc(doc(db, 'shared_documents/crm_settings'), { doc: { permissions: { ownOnlyRoles: ['manager'] } } }))
    await assertFails(getDoc(doc(as(MGR), 'crm_leads/mine')))
    await assertSucceeds(getDoc(doc(as(EXEC), 'crm_leads/theirs')))
  })
  it('HR cannot read leads/deals/visits/tasks; accounts can', async () => {
    for (const c of ['crm_leads', 'crm_deals', 'crm_visits', 'crm_tasks']) {
      await assertFails(getDocs(collection(as(HR), c)))
      await assertSucceeds(getDocs(collection(as(ACC), c)))
    }
  })
  it('crmReadRoles from crm_settings is honoured; owner always reads', async () => {
    await seed(db => setDoc(doc(db, 'shared_documents/crm_settings'), { doc: { permissions: { crmReadRoles: ['admin', 'hr'] } } }))
    await assertSucceeds(getDocs(collection(as(HR), 'crm_leads')))
    await assertFails(getDocs(collection(as(ACC), 'crm_leads')))
    await assertFails(getDocs(collection(as(MGR), 'crm_deals')))
    await assertSucceeds(getDocs(collection(as(OWNER), 'crm_deals')))
    await assertSucceeds(getDoc(doc(as(HR), 'crm_units/v-12')))
  })
  it('units: any listed user reads', async () => {
    for (const who of [ADMIN, MGR, EXEC, ACC, HR]) await assertSucceeds(getDoc(doc(as(who), 'crm_units/v-12')))
  })
  it('payments: admin, accounts, manager only', async () => {
    for (const who of [ADMIN, OWNER, ACC, MGR]) await assertSucceeds(getDoc(doc(as(who), 'crm_payments/p1')))
    await assertFails(getDoc(doc(as(HR), 'crm_payments/p1')))
    // the executive named on the row reads it (booking file and Receivables); other executives do not
    await assertFails(getDoc(doc(as(EXEC2), 'crm_payments/p1')))
    await assertSucceeds(getDoc(doc(as(EXEC), 'crm_payments/p1')))
  })
})

describe('lead writes', () => {
  it('exec creates own lead; not for others', async () => {
    await assertSucceeds(setDoc(doc(as(EXEC), 'crm_leads/new1'), lead()))
    await assertFails(setDoc(doc(as(EXEC), 'crm_leads/new2'), lead({ execEmail: EXEC2 })))
  })
  it('admin/manager create for anyone', async () => {
    await assertSucceeds(setDoc(doc(as(ADMIN), 'crm_leads/a1'), lead({ execEmail: EXEC2 })))
    await assertSucceeds(setDoc(doc(as(MGR), 'crm_leads/a2'), lead({ execEmail: EXEC2 })))
  })
  it('hr/accounts/unlisted cannot create', async () => {
    for (const who of [HR, ACC, STRANGER]) await assertFails(setDoc(doc(as(who), 'crm_leads/x'), lead()))
  })
  it('create needs created == request.time and string execEmail', async () => {
    await assertFails(setDoc(doc(as(ADMIN), 'crm_leads/x'), lead({ created: new Date('2020-01-01') })))
    const { created: _c, ...noCreated } = lead()
    await assertFails(setDoc(doc(as(ADMIN), 'crm_leads/x'), noCreated))
    await assertFails(setDoc(doc(as(ADMIN), 'crm_leads/x'), lead({ execEmail: 5 })))
  })
  it('phone: empty ok, 10 digits ok, wrong shape rejected', async () => {
    await assertSucceeds(setDoc(doc(as(ADMIN), 'crm_leads/p0'), lead({ phone: '' })))
    await assertSucceeds(setDoc(doc(as(ADMIN), 'crm_leads/p1'), lead()))
    for (const phone of ['123', '98765432101', '98765abcde', '+919876543210']) await assertFails(setDoc(doc(as(ADMIN), 'crm_leads/pb'), lead({ phone })))
  })
  it('phone length comes from settings', async () => {
    await seed(db => setDoc(doc(db, 'shared_documents/crm_settings'), { doc: { validation: { phoneLength: 8 } } }))
    await assertSucceeds(setDoc(doc(as(ADMIN), 'crm_leads/p8'), lead({ phone: '12345678' })))
    await assertFails(setDoc(doc(as(ADMIN), 'crm_leads/p10'), lead()))
  })
  it('config and exec must be non-empty strings', async () => {
    await assertFails(setDoc(doc(as(ADMIN), 'crm_leads/c'), lead({ config: '' })))
    await assertFails(setDoc(doc(as(ADMIN), 'crm_leads/c'), lead({ exec: '' })))
    const { config: _cfg, ...noConfig } = lead()
    await assertFails(setDoc(doc(as(ADMIN), 'crm_leads/c'), noConfig))
    await assertFails(setDoc(doc(as(ADMIN), 'crm_leads/c'), lead({ exec: 7 })))
  })
  it('update: own lead ok, created immutable, cannot reassign away, others denied', async () => {
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_leads/mine'), { status: 'Warm' }))
    await assertFails(updateDoc(doc(as(EXEC), 'crm_leads/mine'), { created: new Date('2030-01-01') }))
    await assertFails(updateDoc(doc(as(EXEC), 'crm_leads/mine'), { execEmail: EXEC2 }))
    await assertFails(updateDoc(doc(as(EXEC), 'crm_leads/theirs'), { status: 'Warm' }))
    await assertSucceeds(updateDoc(doc(as(MGR), 'crm_leads/theirs'), { execEmail: EXEC }))
  })
  it('update: bad phone rejected, untouched legacy phone tolerated', async () => {
    await assertFails(updateDoc(doc(as(ADMIN), 'crm_leads/mine'), { phone: '12' }))
    await assertSucceeds(updateDoc(doc(as(ADMIN), 'crm_leads/legacy'), { status: 'Warm' }))
    await assertSucceeds(updateDoc(doc(as(ADMIN), 'crm_leads/legacy'), { phone: '9876543210' }))
  })
  it('leads are never deleted, not even by admin or owner', async () => {
    for (const who of [EXEC, MGR, ADMIN, OWNER]) await assertFails(deleteDoc(doc(as(who), 'crm_leads/mine')))
  })
  it('only admin can archive and restore', async () => {
    const archive = { archived: true, archivedAt: '2026-05-01T00:00:00.000Z', archivedBy: ADMIN }
    await assertFails(updateDoc(doc(as(EXEC), 'crm_leads/mine'), archive))
    await assertFails(updateDoc(doc(as(MGR), 'crm_leads/mine'), { archived: true }))
    await assertSucceeds(updateDoc(doc(as(ADMIN), 'crm_leads/mine'), archive))
    await assertFails(updateDoc(doc(as(EXEC), 'crm_leads/mine'), { archived: false, archivedAt: '', archivedBy: '' }))
    await assertSucceeds(updateDoc(doc(as(ADMIN), 'crm_leads/mine'), { archived: false, archivedAt: '', archivedBy: '' }))
  })
  it('admin can reassign an archived lead', async () => {
    await assertSucceeds(updateDoc(doc(as(ADMIN), 'crm_leads/mine'), { archived: true, archivedAt: 'x', archivedBy: ADMIN }))
    await assertSucceeds(updateDoc(doc(as(ADMIN), 'crm_leads/mine'), { exec: 'E2', execEmail: EXEC2 }))
  })
})

describe('deal/visit/task writes', () => {
  it.each(['crm_deals', 'crm_visits', 'crm_tasks'])('%s: exec own only, created checked, created immutable', async c => {
    const row = (extra = {}) => ({ execEmail: EXEC, created: serverTimestamp(), ...extra })
    await assertSucceeds(setDoc(doc(as(EXEC), `${c}/n`), row()))
    await assertFails(setDoc(doc(as(EXEC), `${c}/n2`), row({ execEmail: EXEC2 })))
    await assertFails(setDoc(doc(as(EXEC), `${c}/n3`), row({ created: new Date() })))
    await assertSucceeds(setDoc(doc(as(MGR), `${c}/n4`), row({ execEmail: EXEC2 })))
    await assertFails(setDoc(doc(as(HR), `${c}/n5`), row()))
    await assertSucceeds(updateDoc(doc(as(EXEC), `${c}/mine`), { note: 'x' }))
    await assertFails(updateDoc(doc(as(EXEC), `${c}/mine`), { created: new Date('2031-01-01') }))
    await assertFails(updateDoc(doc(as(EXEC), `${c}/theirs`), { note: 'x' }))
    // Tasks are archived, never deleted.
    await (c === 'crm_tasks' ? assertFails : assertSucceeds)(deleteDoc(doc(as(EXEC), `${c}/mine`)))
    await assertFails(deleteDoc(doc(as(EXEC), `${c}/theirs`)))
  })
})

describe('payments writes', () => {
  const pay = () => ({ dealId: 'd', execEmail: EXEC, created: serverTimestamp() })
  it('admin/accounts/manager write; exec and hr denied', async () => {
    for (const who of [ADMIN, ACC, MGR]) await assertSucceeds(setDoc(doc(as(who), `crm_payments/${who}`), pay()))
    for (const who of [EXEC, HR]) await assertFails(setDoc(doc(as(who), 'crm_payments/zz'), pay()))
    await assertFails(updateDoc(doc(as(ACC), 'crm_payments/p1'), { created: new Date('2031-01-01') }))
    await assertFails(updateDoc(doc(as(ACC), 'crm_payments/p1'), { paid: true }))
    await assertSucceeds(updateDoc(doc(as(ACC), 'crm_payments/p1'), { amount: 1 }))
  })
})

describe('units', () => {
  const unit = (extra = {}) => ({ unitNo: 'V-13', plotArea: 150, status: 'Available', created: serverTimestamp(), execEmail: '', ...extra })
  it('id must equal normalised unitNo', async () => {
    await assertSucceeds(setDoc(doc(as(ADMIN), 'crm_units/v-13'), unit()))
    await assertSucceeds(setDoc(doc(as(ADMIN), 'crm_units/a1-2-b'), unit({ unitNo: 'A 1/2 & B' })))
    await assertFails(setDoc(doc(as(ADMIN), 'crm_units/V-13'), unit()))
    await assertFails(setDoc(doc(as(ADMIN), 'crm_units/other'), unit()))
  })
  it('plotArea must be > 0', async () => {
    await assertFails(setDoc(doc(as(ADMIN), 'crm_units/v-13'), unit({ plotArea: 0 })))
    await assertFails(setDoc(doc(as(ADMIN), 'crm_units/v-13'), unit({ plotArea: -5 })))
    await assertFails(setDoc(doc(as(ADMIN), 'crm_units/v-13'), unit({ plotArea: '150' })))
    await assertSucceeds(setDoc(doc(as(ADMIN), 'crm_units/v-13'), unit({ plotArea: 150.5 })))
  })
  it('Booked/Sold needs dealId unless admin', async () => {
    await assertFails(updateDoc(doc(as(MGR), 'crm_units/v-12'), { status: 'Booked' }))
    await assertFails(updateDoc(doc(as(EXEC), 'crm_units/v-12'), { status: 'Sold' }))
    await assertSucceeds(updateDoc(doc(as(MGR), 'crm_units/v-12'), { status: 'Booked', dealId: 'd1' }))
    await assertSucceeds(updateDoc(doc(as(ADMIN), 'crm_units/v-12'), { status: 'Sold' }))
  })
  it('created immutable; hr/accounts cannot write; delete admin only', async () => {
    await assertFails(updateDoc(doc(as(MGR), 'crm_units/v-12'), { created: new Date('2031-01-01') }))
    await assertFails(updateDoc(doc(as(HR), 'crm_units/v-12'), { notes: 'x' }))
    await assertFails(deleteDoc(doc(as(MGR), 'crm_units/v-12')))
    await assertSucceeds(deleteDoc(doc(as(ADMIN), 'crm_units/v-12')))
  })
})

describe('migrations, shared_public, notifications', () => {
  it('migrations: nobody, not even admin', async () => {
    for (const who of [ADMIN, OWNER, MGR]) {
      await assertFails(getDoc(doc(as(who), 'migrations/m0')))
      await assertFails(setDoc(doc(as(who), 'migrations/m1'), { a: 1 }))
    }
  })
  it('shared_public/login: public read, admin write', async () => {
    await assertSucceeds(getDoc(doc(anon(), 'shared_public/login')))
    await assertFails(getDoc(doc(anon(), 'shared_public/other')))
    await assertSucceeds(setDoc(doc(as(ADMIN), 'shared_public/login'), { support: 'new' }))
    await assertFails(setDoc(doc(as(MGR), 'shared_public/login'), { support: 'x' }))
    await assertFails(setDoc(doc(anon(), 'shared_public/login'), { support: 'x' }))
  })
  it('notifications: recipient reads/deletes; update only read; create denied', async () => {
    await assertSucceeds(getDoc(doc(as(EXEC), 'notifications/n1')))
    await assertSucceeds(getDocs(query(collection(as(EXEC), 'notifications'), where('toEmail', '==', EXEC))))
    await assertFails(getDoc(doc(as(EXEC2), 'notifications/n1')))
    await assertFails(getDoc(doc(as(ADMIN), 'notifications/n1')))
    await assertSucceeds(updateDoc(doc(as(EXEC), 'notifications/n1'), { read: true }))
    await assertFails(updateDoc(doc(as(EXEC), 'notifications/n1'), { title: 'x' }))
    await assertFails(updateDoc(doc(as(EXEC), 'notifications/n1'), { read: true, toEmail: EXEC2 }))
    await assertFails(updateDoc(doc(as(EXEC2), 'notifications/n1'), { read: true }))
    await assertFails(setDoc(doc(as(ADMIN), 'notifications/new'), { toEmail: EXEC, read: false }))
    await assertFails(setDoc(doc(as(EXEC), 'notifications/new'), { toEmail: EXEC, read: false }))
    await assertFails(deleteDoc(doc(as(EXEC2), 'notifications/n1')))
    await assertSucceeds(deleteDoc(doc(as(EXEC), 'notifications/n1')))
  })
})

describe('shared_documents/dashboard_summary', () => {
  it('listed users read; nobody writes from a client, not even admin or owner', async () => {
    await seed(db => setDoc(doc(db, 'shared_documents/dashboard_summary'), { doc: { total: 1 } }))
    for (const who of [ADMIN, OWNER, MGR, EXEC, HR]) await assertSucceeds(getDoc(doc(as(who), 'shared_documents/dashboard_summary')))
    await assertFails(getDoc(doc(as(STRANGER), 'shared_documents/dashboard_summary')))
    for (const who of [ADMIN, OWNER, MGR, EXEC]) {
      await assertFails(setDoc(doc(as(who), 'shared_documents/dashboard_summary'), { doc: { total: 2 } }))
      await assertFails(updateDoc(doc(as(who), 'shared_documents/dashboard_summary'), { 'doc.total': 3 }))
      await assertFails(deleteDoc(doc(as(who), 'shared_documents/dashboard_summary')))
    }
  })
})

describe('username and password accounts (passwordOnly claim)', () => {
  const signedIn = (email, provider) => env.authenticatedContext(email, { email, email_verified: true, passwordOnly: true, firebase: { sign_in_provider: provider } }).firestore()
  it.each([OWNER, ADMIN])('refuses a Google token for %s and accepts the username sign-in', async email => {
    await assertFails(getDoc(doc(signedIn(email, 'google.com'), 'crm_leads/mine')))
    await assertFails(updateDoc(doc(signedIn(email, 'google.com'), 'crm_leads/mine'), { status: 'x' }))
    await assertSucceeds(getDoc(doc(signedIn(email, 'custom'), 'crm_leads/mine')))
    await assertSucceeds(updateDoc(doc(signedIn(email, 'custom'), 'crm_leads/mine'), { status: 'x' }))
  })
})
