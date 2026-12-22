// R7 wiring in the lead rules: the four marks are closed in every shape of write, and the writes the app makes still pass.
import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { arrayUnion, collection, deleteField, doc, getDoc, getDocs, query, serverTimestamp, setDoc, updateDoc, where, writeBatch } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const OWNER = 'info@sterlitee.com'
const ADMIN = 'boss@example.com'
const MGR = 'manager@example.com'
const EXEC = 'exec@example.com'
const DPO = 'dpo@example.com'
const PEOPLE = [[ADMIN, 'admin'], [MGR, 'manager'], [EXEC, 'executive'], ['accounts@example.com', 'accounts'], ['hr@example.com', 'hr'], ['gre@example.com', 'gre'], ['tele@example.com', 'telecaller'], ['cp@example.com', 'channel-partner'], [DPO, 'privacy']]
const WRITERS = [OWNER, ADMIN, MGR, EXEC]
const MARKS = ['erasedAt', 'eraseMark', 'movedRecords', 'filledInto']
const AT = '2026-12-01T00:00:00.000Z'
let env
const as = (email, claims = {}) => env.authenticatedContext(email, { email, email_verified: true, ...claims }).firestore()
const seed = write => env.withSecurityRulesDisabled(async inside => write(inside.firestore()))
const plain = (extra = {}) => ({ name: 'A', config: '3BHK', exec: 'Exec', execEmail: EXEC, phone: '9876543210', status: 'fresh', created: new Date('2026-01-01'), ...extra })
// As wide as a real lead gets: every form field, 100 custom values, tracking and history.
const wide = (extra = {}) => plain({
  email: 'a@example.com', emailKey: 'a@example.com', phoneKey: '9876543210', altPhone: '9876543211', altPhoneKey: '9876543211', city: 'Bengaluru', address: 'x', source: 'Meta', partner: 'p', budget: 1, project: 'P', temperature: 'hot',
  remarks: 'r', notes: 'n', requirement: 'q', message: 'm', lossReason: '', nextAction: 'call', nextActionAt: AT, tags: ['a', 'b'], custom: Object.fromEntries(Array.from({ length: 100 }, (_, at) => [`field${at}`, 'value'])),
  firstSource: 'Meta', firstSourceAt: AT, medium: 'cpc', campaign: 'c', adName: 'ad', term: 't', landingPage: 'l', referrer: 'r', lastContactAt: AT, registrations: Array.from({ length: 20 }, () => ({ at: AT, source: 'Meta' })),
  score: 50, scoreBand: 'warm', scoreBandPin: '', reassignReason: '', visibleTo: [ADMIN, MGR, EXEC], attribution: { channel: 'meta' }, waOptIn: true, bookingToken: 'x', ...extra,
})
const mergedAway = { archived: true, mergedInto: 'plain', mergedAt: AT, filledInto: ['email', 'city'], movedRecords: Array.from({ length: 500 }, (_, at) => `lead_activities/n${at}`) }

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park', firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') } })
})
afterAll(async () => { await env?.cleanup() })
beforeEach(async () => {
  await env.clearFirestore()
  await seed(async db => {
    for (const [email, role] of PEOPLE) await setDoc(doc(db, `allowlist/${email}`), { role })
    await setDoc(doc(db, 'crm_leads/plain'), plain())
    await setDoc(doc(db, 'crm_leads/wide'), wide())
    await setDoc(doc(db, 'crm_leads/merged'), wide({ ...mergedAway, updatedBy: ADMIN }))
    await setDoc(doc(db, 'crm_leads/erased'), wide({ ...mergedAway, archived: false, mergedInto: '', name: 'Erased', phone: '', custom: {}, updatedBy: 'system:erase', erasedAt: AT, eraseMark: AT }))
  })
})

describe('the erase and merge marks', () => {
  it.each(MARKS)('%s cannot be set, changed, emptied or removed by any role', async field => {
    for (const who of [OWNER, ...PEOPLE.map(([email]) => email)]) {
      for (const [id, value] of [['plain', AT], ['plain', null], ['plain', []], ['erased', 'other'], ['erased', deleteField()], ['merged', []], ['merged', arrayUnion('crm_deals/d1')]]) {
        if (id === 'merged' && !['movedRecords', 'filledInto'].includes(field)) continue
        await assertFails(updateDoc(doc(as(who), `crm_leads/${id}`), { [field]: value, updatedBy: who }))
      }
    }
  })
  it('not hidden among allowed fields, under a dotted path, by set, merge or batch', async () => {
    for (const who of WRITERS) for (const field of MARKS) {
      const db = as(who)
      const at = doc(db, 'crm_leads/plain')
      await assertFails(updateDoc(at, { status: 'follow-up', name: 'B', updatedBy: who, [field]: AT }))
      await assertFails(updateDoc(at, { [`${field}.deep`]: AT }))
      await assertFails(setDoc(at, { [field]: AT }, { merge: true }))
      await assertFails(setDoc(at, plain({ [field]: AT })))
      const batch = writeBatch(db)
      batch.update(doc(db, 'crm_leads/wide'), { status: 'follow-up' })
      batch.update(at, { [field]: AT })
      await assertFails(batch.commit())
    }
  })
  it('an overwrite may not quietly drop them, and nobody can sign as the erase', async () => {
    for (const who of WRITERS) {
      await assertFails(setDoc(doc(as(who), 'crm_leads/erased'), plain()))
      await assertFails(updateDoc(doc(as(who), 'crm_leads/plain'), { name: 'Erased', updatedBy: 'system:erase' }))
      await assertFails(updateDoc(doc(as(who), 'crm_leads/plain'), { name: 'Erased', updatedBy: 'system:erase', eraseMark: AT }))
      await assertFails(setDoc(doc(as(who), `crm_leads/new-${who}`), plain({ created: serverTimestamp(), updatedBy: 'system:erase' })))
    }
  })
  it('no role can create a lead that carries one, even an empty one', async () => {
    for (const who of WRITERS) for (const field of MARKS) for (const value of [AT, '', null, []]) {
      await assertFails(setDoc(doc(as(who), 'crm_leads/new'), plain({ created: serverTimestamp(), execEmail: who, [field]: value })))
    }
  })
  it('a customer or partner portal sign-in cannot either', async () => {
    for (const claims of [{ portalCustomerId: 'c' }, { portalPartnerId: 'p' }]) await assertFails(updateDoc(doc(as(EXEC, claims), 'crm_leads/plain'), { erasedAt: AT }))
  })
})

describe('the lead writes the app makes still pass', () => {
  const FORM = { name: 'B', phone: '9876543219', altPhone: '', email: 'b@example.com', city: 'Mysuru', address: 'y', source: 'Website', config: '4BHK', budget: 2, project: 'Q', temperature: 'warm', remarks: 's', notes: 'o', requirement: 'z', lossReason: 'price', nextAction: 'visit', nextActionAt: AT, tags: ['c'], status: 'follow-up' }
  const custom = Object.fromEntries(Array.from({ length: 100 }, (_, at) => [`field${at}`, 'changed']))
  it.each(['plain', 'wide', 'erased'])('every form field and 100 custom values at once on the %s lead', async id => {
    for (const who of WRITERS) await assertSucceeds(updateDoc(doc(as(who), `crm_leads/${id}`), { ...FORM, custom, updatedBy: who }))
  })
  it('the same write from staff who see every lead, moving it with a reason and a pinned band', async () => {
    for (const who of [OWNER, ADMIN, MGR]) await assertSucceeds(updateDoc(doc(as(who), 'crm_leads/wide'), { ...FORM, custom, exec: 'Two', execEmail: MGR, reassignReason: 'x'.repeat(300), scoreBandPin: 'hot', updatedBy: who }))
  })
  it('one field without naming the editor, on a lead the server erased or merged', async () => {
    for (const who of WRITERS) for (const id of ['plain', 'wide', 'erased', 'merged']) await assertSucceeds(updateDoc(doc(as(who), `crm_leads/${id}`), { status: `s-${who}` }))
  })
  it('a full overwrite that keeps the marks as they are', async () => {
    const kept = (await getDoc(doc(as(ADMIN), 'crm_leads/merged'))).data()
    await assertSucceeds(setDoc(doc(as(ADMIN), 'crm_leads/merged'), { ...kept, status: 'follow-up', updatedBy: ADMIN }))
  })
  it('only an admin archives or restores, also on an erased lead', async () => {
    for (const who of [OWNER, ADMIN]) for (const archived of [true, false]) await assertSucceeds(updateDoc(doc(as(who), 'crm_leads/erased'), { archived, archivedAt: AT, archivedBy: who, updatedBy: who }))
    for (const who of [MGR, EXEC]) await assertFails(updateDoc(doc(as(who), 'crm_leads/erased'), { archived: true }))
  })
  it('a new lead with every form field', async () => {
    for (const who of WRITERS) await assertSucceeds(setDoc(doc(as(who), `crm_leads/new-${who}`), { ...FORM, custom, exec: 'E', execEmail: who, created: serverTimestamp(), updatedBy: who }))
  })
  it('a batch of ten bulk assignments', async () => {
    await seed(async db => { for (let at = 0; at < 10; at += 1) await setDoc(doc(db, `crm_leads/bulk${at}`), wide()) })
    const db = as(MGR)
    const batch = writeBatch(db)
    for (let at = 0; at < 10; at += 1) batch.update(doc(db, `crm_leads/bulk${at}`), { exec: 'Two', execEmail: MGR, reassignReason: 'leave', updatedBy: MGR })
    await assertSucceeds(batch.commit())
  })
})

describe('who can read an erase approval', () => {
  const approval = { type: 'privacy-erase', subjectId: 'E1', status: 'pending', requestedBy: DPO, approverEmails: [], approverRoles: ['admin'] }
  it('the requester and admins only; nobody writes it from a browser', async () => {
    await seed(async db => { await setDoc(doc(db, 'approvals/x'), approval) })
    for (const who of [OWNER, ADMIN, DPO]) await assertSucceeds(getDoc(doc(as(who), 'approvals/x')))
    for (const who of [MGR, EXEC, 'hr@example.com', 'accounts@example.com', 'gone@example.com']) {
      await assertFails(getDoc(doc(as(who), 'approvals/x')))
      await assertFails(getDocs(query(collection(as(who), 'approvals'), where('type', '==', 'privacy-erase'))))
    }
    for (const who of [OWNER, ADMIN, DPO, MGR]) {
      await assertFails(updateDoc(doc(as(who), 'approvals/x'), { status: 'approved' }))
      await assertFails(setDoc(doc(as(who), 'approvals/y'), { ...approval, status: 'approved', requestedBy: who }))
    }
  })
  it('once it is decided the approver roles are empty: the manager who was asked no longer reads it', async () => {
    await seed(async db => {
      await setDoc(doc(db, 'approvals/open'), { ...approval, approverRoles: ['manager'] })
      await setDoc(doc(db, 'approvals/closed'), { ...approval, status: 'approved', approverRoles: [] })
    })
    await assertSucceeds(getDoc(doc(as(MGR), 'approvals/open')))
    await assertFails(getDoc(doc(as(MGR), 'approvals/closed')))
  })
})
