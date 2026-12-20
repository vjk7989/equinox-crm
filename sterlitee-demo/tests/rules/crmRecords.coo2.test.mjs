import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { collection, deleteDoc, deleteField, doc, getDoc, getDocs, query, serverTimestamp, setDoc, updateDoc, where } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

// C2 edge cases for the crm_* rules (boundaries, settings overrides, type checks).
const OWNER = 'info@sterlitee.com'
const ADMIN = 'boss@example.com'
const MGR = 'manager@example.com'
const EXEC = 'exec@example.com'
const EXEC2 = 'exec2@example.com'
const ACC = 'accounts@example.com'
const HR = 'hr@example.com'

let env
const as = email => env.authenticatedContext(email, { email, email_verified: true }).firestore()
const unverified = email => env.authenticatedContext(email, { email, email_verified: false }).firestore()
const anon = () => env.unauthenticatedContext().firestore()
const seed = fn => env.withSecurityRulesDisabled(async ctx => fn(ctx.firestore()))
const settings = docBody => seed(db => setDoc(doc(db, 'shared_documents/crm_settings'), { doc: docBody }))
const lead = (extra = {}) => ({ config: '3BHK', exec: 'Exec', execEmail: EXEC, phone: '9876543210', created: serverTimestamp(), ...extra })
const unit = (extra = {}) => ({ unitNo: 'V-13', plotArea: 150, status: 'Available', created: serverTimestamp(), execEmail: '', ...extra })

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park-coo2', firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') } })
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
    await setDoc(doc(db, 'crm_leads/unowned'), { config: '3BHK', exec: 'E', phone: '', created: new Date('2026-01-01') })
    await setDoc(doc(db, 'crm_units/v-12'), { unitNo: 'V-12', plotArea: 200, status: 'Booked', dealId: 'd1', created: new Date('2026-01-01') })
    await setDoc(doc(db, 'notifications/n1'), { toEmail: EXEC, read: false, title: 't' })
  })
})

describe('signed-out and unverified', () => {
  it('signed-out cannot get, list, update or delete any crm_* row', async () => {
    await assertFails(getDoc(doc(anon(), 'crm_leads/mine')))
    await assertFails(getDoc(doc(anon(), 'crm_units/v-12')))
    await assertFails(updateDoc(doc(anon(), 'crm_leads/mine'), { status: 'x' }))
    await assertFails(deleteDoc(doc(anon(), 'crm_units/v-12')))
    await assertFails(getDoc(doc(anon(), 'notifications/n1')))
  })
  it('an unverified email is not listed, even for its own lead or notification', async () => {
    await assertFails(getDoc(doc(unverified(EXEC), 'crm_leads/mine')))
    await assertFails(getDoc(doc(unverified(EXEC), 'notifications/n1')))
    await assertFails(getDoc(doc(unverified(ADMIN), 'crm_units/v-12')))
  })
})

describe('reads: settings overrides and own-only edges', () => {
  it('an exec cannot read a row with no execEmail', async () => {
    await assertFails(getDoc(doc(as(EXEC), 'crm_leads/unowned')))
    await assertSucceeds(getDoc(doc(as(MGR), 'crm_leads/unowned')))
  })
  it('ownOnlyRoles = [] lets an exec read every lead unfiltered', async () => {
    await settings({ permissions: { ownOnlyRoles: [] } })
    await assertSucceeds(getDocs(collection(as(EXEC), 'crm_leads')))
    await assertSucceeds(getDoc(doc(as(EXEC), 'crm_leads/theirs')))
  })
  it('crmReadRoles = [] denies everyone but the owner', async () => {
    await settings({ permissions: { crmReadRoles: [] } })
    for (const who of [ADMIN, MGR, EXEC, ACC]) await assertFails(getDoc(doc(as(who), 'crm_leads/theirs')))
    await assertSucceeds(getDocs(collection(as(OWNER), 'crm_leads')))
  })
  it('settings doc present but without permissions keeps the defaults (HR denied, accounts reads)', async () => {
    await settings({ validation: { phoneLength: 10 } })
    await assertFails(getDoc(doc(as(HR), 'crm_leads/theirs')))
    await assertSucceeds(getDoc(doc(as(ACC), 'crm_leads/theirs')))
    await assertFails(getDocs(collection(as(EXEC), 'crm_leads')))
  })
  it('HR is denied deals, visits and tasks by default too', async () => {
    for (const c of ['crm_deals', 'crm_visits', 'crm_tasks']) await assertFails(getDocs(collection(as(HR), c)))
  })
  it('owner is never own-only even if ownOnlyRoles names admin', async () => {
    await settings({ permissions: { ownOnlyRoles: ['admin'] } })
    await assertSucceeds(getDocs(collection(as(OWNER), 'crm_leads')))
    await assertFails(getDocs(collection(as(ADMIN), 'crm_leads')))
  })
})

describe('lead create/update edges', () => {
  it('phone length boundaries at the default 10: 9 and 11 digits fail, 10 passes', async () => {
    await assertFails(setDoc(doc(as(ADMIN), 'crm_leads/p9'), lead({ phone: '987654321' })))
    await assertFails(setDoc(doc(as(ADMIN), 'crm_leads/p11'), lead({ phone: '98765432101' })))
    await assertSucceeds(setDoc(doc(as(ADMIN), 'crm_leads/p10'), lead({ phone: '9876543210' })))
  })
  it('a numeric phone, spaces or dashes are refused', async () => {
    for (const phone of [9876543210, '98765 43210', '98765-4321', ' 9876543210']) await assertFails(setDoc(doc(as(ADMIN), 'crm_leads/px'), lead({ phone })))
  })
  it('missing phone is allowed (treated as empty)', async () => {
    const { phone: _phone, ...noPhone } = lead()
    await assertSucceeds(setDoc(doc(as(ADMIN), 'crm_leads/np'), noPhone))
  })
  it('phoneLength from settings: 12 digits passes, 10 now fails', async () => {
    await settings({ validation: { phoneLength: 12 } })
    await assertSucceeds(setDoc(doc(as(ADMIN), 'crm_leads/p12'), lead({ phone: '919876543210' })))
    await assertFails(setDoc(doc(as(ADMIN), 'crm_leads/p10b'), lead({ phone: '9876543210' })))
  })
  it('legacy bad phone: clearing to empty is allowed; changing to another bad value is not', async () => {
    await assertSucceeds(updateDoc(doc(as(ADMIN), 'crm_leads/legacy'), { phone: '' }))
    await seed(db => setDoc(doc(db, 'crm_leads/legacy'), { config: '3BHK', exec: 'E', execEmail: EXEC, phone: '123', created: new Date('2026-01-01') }))
    await assertFails(updateDoc(doc(as(ADMIN), 'crm_leads/legacy'), { phone: '1234' }))
  })
  it('update cannot blank config or exec, or drop created', async () => {
    await assertFails(updateDoc(doc(as(ADMIN), 'crm_leads/mine'), { config: '' }))
    await assertFails(updateDoc(doc(as(ADMIN), 'crm_leads/mine'), { exec: deleteField() }))
    await assertFails(updateDoc(doc(as(ADMIN), 'crm_leads/mine'), { created: deleteField() }))
    await assertFails(updateDoc(doc(as(ADMIN), 'crm_leads/mine'), { created: serverTimestamp() }))
  })
  it('create needs created == request.time exactly: a client clock value one second off fails', async () => {
    await assertFails(setDoc(doc(as(ADMIN), 'crm_leads/t'), lead({ created: new Date(Date.now() + 1000) })))
    await assertFails(setDoc(doc(as(ADMIN), 'crm_leads/t2'), lead({ created: '2026-12-18T00:00:00Z' })))
  })
  it('exec create without execEmail fails; with the exec own email upper-cased fails (compare is exact on stored data)', async () => {
    const { execEmail: _e, ...noOwner } = lead()
    await assertFails(setDoc(doc(as(EXEC), 'crm_leads/o1'), noOwner))
    await assertFails(setDoc(doc(as(EXEC), 'crm_leads/o2'), lead({ execEmail: 'EXEC@example.com' })))
  })
  it('lead delete: denied for everyone, admin included (archive instead)', async () => {
    for (const who of [ACC, HR, MGR, EXEC, ADMIN]) await assertFails(deleteDoc(doc(as(who), 'crm_leads/theirs')))
  })
  it('accounts can read leads but not write them', async () => {
    await assertFails(updateDoc(doc(as(ACC), 'crm_leads/theirs'), { status: 'Warm' }))
  })
})

describe('payments edges', () => {
  it('payment create still needs created == request.time', async () => {
    await assertFails(setDoc(doc(as(ACC), 'crm_payments/x'), { dealId: 'd', execEmail: '', created: new Date('2020-01-01') }))
    await assertSucceeds(setDoc(doc(as(ACC), 'crm_payments/y'), { dealId: 'd', execEmail: '', created: serverTimestamp() }))
  })
  it('signed-out and HR cannot list payments; manager can', async () => {
    await assertFails(getDocs(collection(anon(), 'crm_payments')))
    await assertFails(getDocs(collection(as(HR), 'crm_payments')))
    await assertSucceeds(getDocs(collection(as(MGR), 'crm_payments')))
  })
})

describe('units edges', () => {
  it('normalisation: every space, every / and & are replaced (not only the first)', async () => {
    await assertSucceeds(setDoc(doc(as(ADMIN), 'crm_units/a1-2-3'), unit({ unitNo: 'A 1/2/3' })))
    await assertSucceeds(setDoc(doc(as(ADMIN), 'crm_units/v1--2'), unit({ unitNo: 'V 1 &/2' })))
    await assertSucceeds(setDoc(doc(as(ADMIN), 'crm_units/villa51'), unit({ unitNo: 'Villa  51' })))
    await assertFails(setDoc(doc(as(ADMIN), 'crm_units/villa 51'), unit({ unitNo: 'Villa 51' })))
  })
  it('unitNo must be a string', async () => {
    await assertFails(setDoc(doc(as(ADMIN), 'crm_units/51'), unit({ unitNo: 51 })))
  })
  it('plotArea: missing fails, smallest positive passes', async () => {
    const { plotArea: _p, ...noArea } = unit()
    await assertFails(setDoc(doc(as(ADMIN), 'crm_units/v-13'), noArea))
    await assertSucceeds(setDoc(doc(as(ADMIN), 'crm_units/v-13'), unit({ plotArea: 0.01 })))
  })
  it('Booked/Sold with an empty or non-string dealId fails for a manager', async () => {
    await assertFails(setDoc(doc(as(MGR), 'crm_units/v-13'), unit({ status: 'Booked', dealId: '' })))
    await assertFails(setDoc(doc(as(MGR), 'crm_units/v-13'), unit({ status: 'Sold', dealId: 5 })))
    await assertSucceeds(setDoc(doc(as(MGR), 'crm_units/v-13'), unit({ status: 'Booked', dealId: 'D9' })))
  })
  it('admin may create a Sold unit with no deal (historic villas)', async () => {
    await assertSucceeds(setDoc(doc(as(ADMIN), 'crm_units/v-13'), unit({ status: 'Sold' })))
  })
  it('manager cannot strip the dealId off a Booked unit; can release it to Available', async () => {
    await assertFails(updateDoc(doc(as(MGR), 'crm_units/v-12'), { dealId: deleteField() }))
    await assertSucceeds(updateDoc(doc(as(MGR), 'crm_units/v-12'), { status: 'Available', dealId: deleteField() }))
  })
  it('an update cannot change unitNo away from the doc id', async () => {
    await assertFails(updateDoc(doc(as(ADMIN), 'crm_units/v-12'), { unitNo: 'V-99' }))
  })
  it('signed-out cannot read units; accounts and hr can read but not create', async () => {
    await assertFails(getDocs(collection(anon(), 'crm_units')))
    for (const who of [ACC, HR]) {
      await assertSucceeds(getDocs(collection(as(who), 'crm_units')))
      await assertFails(setDoc(doc(as(who), 'crm_units/v-13'), unit()))
    }
  })
})

describe('migrations, shared_public, notifications edges', () => {
  it('migrations cannot be listed or deleted, even by the owner', async () => {
    await seed(db => setDoc(doc(db, 'migrations/m0'), { id: 'm0' }))
    await assertFails(getDocs(collection(as(OWNER), 'migrations')))
    await assertFails(deleteDoc(doc(as(OWNER), 'migrations/m0')))
  })
  it('shared_public: only the login doc; admin cannot write other ids; collection list denied to anon', async () => {
    await assertFails(setDoc(doc(as(ADMIN), 'shared_public/other'), { x: 1 }))
    await assertFails(getDocs(collection(anon(), 'shared_public')))
    await assertSucceeds(getDoc(doc(anon(), 'shared_public/login')))
    await assertFails(setDoc(doc(as(EXEC), 'shared_public/login'), { supportEmail: 'x' }))
  })
  it('notifications: setting read back to false is allowed; list without the toEmail filter is denied', async () => {
    await assertSucceeds(updateDoc(doc(as(EXEC), 'notifications/n1'), { read: true }))
    await assertSucceeds(updateDoc(doc(as(EXEC), 'notifications/n1'), { read: false }))
    await assertFails(getDocs(collection(as(EXEC), 'notifications')))
  })
  it('notifications: a mixed-case sign-in still matches the lower-case toEmail', async () => {
    await assertSucceeds(getDoc(doc(as('EXEC@Example.com'), 'notifications/n1')))
  })
  it('notifications: owner cannot create or read someone else\'s', async () => {
    await assertFails(setDoc(doc(as(OWNER), 'notifications/x'), { toEmail: OWNER, read: false }))
    await assertFails(getDoc(doc(as(OWNER), 'notifications/n1')))
  })
})

describe('rows seeded without a created stamp', () => {
  it('the assignee can still update a task or visit that has no created field', async () => {
    await seed(async db => {
      await setDoc(doc(db, 'crm_tasks/t-nocreated'), { title: 'T', status: 'Open', execEmail: EXEC })
      await setDoc(doc(db, 'crm_visits/v-nocreated'), { lead: 'L', status: 'Scheduled', execEmail: EXEC })
    })
    await assertSucceeds(updateDoc(doc(as(EXEC), 'crm_tasks/t-nocreated'), { status: 'Done' }))
    await assertSucceeds(updateDoc(doc(as(ADMIN), 'crm_visits/v-nocreated'), { status: 'Completed' }))
  })
  it('created still cannot be added or changed by a client', async () => {
    await seed(db => setDoc(doc(db, 'crm_tasks/t-nocreated'), { title: 'T', status: 'Open', execEmail: EXEC }))
    await assertFails(updateDoc(doc(as(EXEC), 'crm_tasks/t-nocreated'), { created: new Date('2030-01-01') }))
  })
})
