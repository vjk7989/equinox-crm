import { beforeEach, describe, expect, it, vi } from 'vitest'
import { authed, createFake } from '../phase4/testKit'

const fake = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import('../phase4/testKit').createFake>, failOn: null as null | string }))
const GONE = vi.hoisted(() => '__DELETE__')
vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async original => ({
  ...(await original<object>()), getFirestore: () => fake.current!.db, FieldValue: { delete: () => GONE, serverTimestamp: () => '2026-01-01T00:00:00.000Z' },
}))
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (first: unknown, second?: unknown) => second ?? first }
})
vi.mock('firebase-functions/v2/firestore', () => {
  const last = (...args: unknown[]) => args[args.length - 1]
  return { onDocumentWritten: last, onDocumentUpdated: last, onDocumentCreated: last }
})
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_options: unknown, handler: unknown) => handler }))

const person = await import('./person')
const erase = await import('./erase')
const { crmApprovalDecide, crmApprovalSubmit } = await import('../crmApprovals')
const { leadStatusTriggers } = await import('../leadTriggers')
const { onLeadWritten } = await import('../partners/verified')

type Row = Record<string, any>
const PHONE = '9000000001'
const OTHER = '9000000002'
const ADMIN = 'adm@x.com'
const SECOND = 'two@x.com'
const call = (fn: unknown, email: string, data: unknown = {}, token = {}) => (fn as (request: unknown) => Promise<any>)({ auth: authed(email, token), data })
const doc = (path: string) => fake.current!.docs.get(path) as any
const put = (path: string, data: Row) => fake.current!.docs.set(path, data)
const under = (prefix: string) => [...fake.current!.docs].filter(([path]) => path.startsWith(prefix))
const holding = (value: string) => [...fake.current!.docs].filter(([path, row]) => `${path} ${JSON.stringify(row)}`.includes(value)).map(([path]) => path)
const ask = (who: Row = { phone: PHONE }, email = ADMIN) => call(erase.privacyEraseRequest, email, { ...who, reason: 'asked by the person' })
// What the approval card sends: the version of the list it showed.
const seen = (approvalId: string) => doc(`privacy_requests/${doc(`approvals/${approvalId}`)?.subjectId}`)?.digest
const decide = (approvalId: string, email = SECOND, decision = 'approve') => call(crmApprovalDecide, email, { id: approvalId, decision, note: 'ok', listSeen: seen(approvalId) })
const run = (id: string, email = ADMIN) => call(erase.privacyEraseRun, email, { id })
const eraseAll = async (who?: Row) => {
  const { id, approvalId } = await ask(who)
  await decide(approvalId)
  await run(id)
  return id as string
}
// What the lead triggers do after the erase write.
const fireLeadTriggers = async (leadId: string, before: Row) => {
  const { db } = fake.current!
  const after = structuredClone(doc(`crm_leads/${leadId}`))
  await (leadStatusTriggers as unknown as (event: unknown) => Promise<void>)({ data: { before: { data: () => before }, after: { data: () => after, ref: db.doc(`crm_leads/${leadId}`) } }, params: { leadId }, time: '2026-12-22T10:00:00.000Z' })
  await onLeadWritten(db as never, leadId, before, after)
}

beforeEach(() => {
  fake.failOn = null
  fake.current = createFake()
  const { docs, db } = fake.current
  // The shared fake stores the delete marker as a value and has no tx.delete, rollback or failures.
  const store = docs.set.bind(docs)
  docs.set = (path, data) => store(path, Object.fromEntries(Object.entries(data).filter(([, value]) => value !== GONE)))
  const transact = db.runTransaction
  db.runTransaction = async work => {
    const saved = new Map(docs)
    try {
      return await transact(tx => {
        const { update } = tx as { update: (ref: { path: string }, data: Row) => void }
        return work({
          ...(tx as object),
          update: (ref: { path: string }, data: Row) => { if (ref.path === fake.failOn) throw new Error('write failed'); update(ref, data) },
          delete: (ref: { path: string }) => { docs.delete(ref.path) },
        })
      })
    } catch (error) {
      docs.clear()
      saved.forEach((data, path) => store(path, data))
      throw error
    }
  }
  const users = [['adm', 'admin'], ['two', 'admin'], ['mgr', 'manager'], ['dpo', 'privacy']]
  for (const [name, role] of users) put(`allowlist/${name}@x.com`, { role })
  put('shared_documents/access', { doc: { users: users.map(([name, roleId]) => ({ email: `${name}@x.com`, name, roleId, status: 'Active' })) } })
  put('crm_leads/l1', { name: 'Test Person', phone: `+91 ${PHONE}`, phoneKey: PHONE, email: 'test.person@example.com', status: 'new', created: '2020-01-01T00:00:00.000Z' })
})

describe('who may use it', () => {
  const calls: [string, unknown][] = [...Object.entries(person), ...Object.entries(erase).filter(([, fn]) => typeof fn === 'function')]

  it.each(calls)('%s refuses signed-out, unverified, portal and uninvited callers', async (_name, fn) => {
    const at = (request: unknown) => (fn as (request: unknown) => Promise<unknown>)(request)
    await expect(at({ data: { phone: PHONE, id: 'x' } })).rejects.toMatchObject({ code: 'unauthenticated' })
    await expect(call(fn, ADMIN, { phone: PHONE, id: 'x' }, { email_verified: false })).rejects.toMatchObject({ code: 'unauthenticated' })
    await expect(call(fn, ADMIN, { phone: PHONE, id: 'x' }, { portalCustomerId: 'c1' })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(call(fn, ADMIN, { phone: PHONE, id: 'x' }, { portalPartnerId: 'p1' })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(call(fn, 'nobody@x.com', { phone: PHONE, id: 'x' })).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it('a role outside the list can neither read nor run a request; an added role can ask but not approve', async () => {
    const { id, approvalId } = await ask()
    for (const fn of [erase.privacyRequestGet, erase.privacyEraseRun]) await expect(call(fn, 'dpo@x.com', { id })).rejects.toMatchObject({ code: 'permission-denied' })
    await call(person.privacySettingsSave, ADMIN, { version: 0, roles: ['privacy'] })
    await expect(ask(undefined, 'dpo@x.com')).resolves.toMatchObject({ records: 1 })
    await expect(decide(approvalId, 'dpo@x.com')).rejects.toMatchObject({ code: 'failed-precondition' })
  })

  it('an approval of this type cannot be raised from the browser', async () => {
    const { id } = await ask()
    await expect(call(crmApprovalSubmit, ADMIN, { type: 'privacy-erase', subjectId: id, amount: 0 })).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it('emptying the role list never locks admins out, and only admins may save', async () => {
    await call(person.privacySettingsSave, ADMIN, { version: 0, roles: ['privacy'] })
    await expect(call(person.privacySettingsSave, 'dpo@x.com', { version: 1, selfApprove: true })).rejects.toMatchObject({ code: 'permission-denied' })
    await call(person.privacySettingsSave, ADMIN, { version: 1, roles: [] })
    await expect(call(person.privacySettingsGet, 'dpo@x.com')).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(call(person.privacySettingsSave, ADMIN, { version: 2, roles: ['privacy'] })).resolves.toEqual({ version: 3 })
  })

  it('a stale settings save is refused and a partial one keeps the rest', async () => {
    await call(person.privacySettingsSave, ADMIN, { version: 0, roles: ['privacy'], purposes: ['Only this'] })
    await expect(call(person.privacySettingsSave, SECOND, { version: 0, roles: [] })).rejects.toMatchObject({ code: 'aborted' })
    await call(person.privacySettingsSave, ADMIN, { version: 1, selfApprove: true })
    expect(doc('privacy_settings/main')).toMatchObject({ roles: ['privacy'], purposes: ['Only this'], selfApprove: true })
  })
})

describe('search values', () => {
  const useless = [{}, { phone: '' }, { phone: '   ' }, { phone: 'abc' }, { phone: '90000' }, { phone: '900000000' }, { phone: [PHONE] }, { email: '' }, { email: 'test' }, { email: 5 }]
  it.each(useless)('%j never matches anyone', async who => {
    put('crm_leads/blank', { name: 'No Contact', phone: '', email: '' })
    await expect(ask(who)).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call(person.privacyFind, ADMIN, who)).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(under('privacy_requests/')).toHaveLength(0)
  })

  it('an empty stored value never matches the half of the search that was left out', async () => {
    put('crm_leads/blank', { name: 'No Contact', phone: '', email: '' })
    expect((await call(person.privacyFind, ADMIN, { phone: PHONE })).records.map((row: Row) => row.id)).toEqual(['l1'])
    expect((await call(person.privacyFind, ADMIN, { email: 'TEST.PERSON@example.com ' })).records.map((row: Row) => row.id)).toEqual(['l1'])
  })

  it('a name needs three letters and is never enough to erase', async () => {
    await expect(call(person.privacyFind, ADMIN, { name: ' Te ' })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect((await call(person.privacyFind, ADMIN, { name: 'Tes' })).records).toHaveLength(1)
    await expect(ask({ name: 'Test Person' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })

  it('logs a short email without its full value', async () => {
    await call(person.privacyFind, ADMIN, { email: 'ab@example.com' })
    expect(under('privacy_log/')).toHaveLength(1)
    expect(JSON.stringify(under('privacy_log/'))).not.toContain('ab***@example.com')
  })

  it('staff and partner records with the same number are found but not erased', async () => {
    put('hr_employees/e1', { name: 'Staff Member', phone: PHONE })
    put('crm_partners/p1', { name: 'Broker Firm', mobile: PHONE })
    expect((await call(person.privacyFind, ADMIN, { phone: PHONE })).records.map((row: Row) => row.collection)).toEqual(expect.arrayContaining(['hr_employees', 'crm_partners']))
    await eraseAll()
    expect(doc('hr_employees/e1')).toEqual({ name: 'Staff Member', phone: PHONE })
    expect(doc('crm_partners/p1')).toEqual({ name: 'Broker Firm', mobile: PHONE })
  })
})

describe('two people, one number', () => {
  it('keeps a relative whose alternate number is the erased person\'s', async () => {
    put('crm_leads/l2', { name: 'Relative Person', phone: OTHER, phoneKey: OTHER, altPhone: PHONE, email: 'relative@example.com' })
    await eraseAll()
    expect(doc('crm_leads/l2')).toMatchObject({ name: 'Relative Person', phone: OTHER, email: 'relative@example.com' })
  })

  it('shows the approver every person a shared number would erase', async () => {
    put('crm_leads/l2', { name: 'Relative Person', phone: PHONE })
    // Nobody is included by default: the requester names each person.
    const refused = await ask().then(() => '', (error: Error) => error.message)
    expect(refused.split(': ')[1]?.split('; ').sort()).toEqual(['Relative Person', 'Test Person'])
    const { id } = await ask({ phone: PHONE, people: ['Test Person', 'Relative Person'] })
    expect((await call(erase.privacyRequestGet, SECOND, { id })).records.map((row: Row) => row.name)).toEqual(['Test Person', 'Relative Person'])
  })

  it('keeps the other applicant on the same customer', async () => {
    put('crm_customers/c1', { applicants: [{ name: 'Relative Person', phone: OTHER, pan: 'AAAAA0000A' }, { name: 'Test Person', phone: PHONE, pan: 'BBBBB0000B' }], phones: [OTHER, PHONE], pans: ['AAAAA0000A', 'BBBBB0000B'] })
    await eraseAll()
    expect(doc('crm_customers/c1')).toMatchObject({ applicants: [{ name: 'Relative Person', phone: OTHER }, { name: 'Erased', phone: '', pan: '' }], phones: [OTHER], pans: ['AAAAA0000A'] })
  })

  it('a rerun does not erase the applicant who moved into the erased person\'s slot', async () => {
    const [mine, theirs] = [{ name: 'Test Person', phone: PHONE }, { name: 'Relative Person', phone: OTHER }]
    put('crm_customers/c1', { applicants: [mine, theirs], phones: [PHONE, OTHER] })
    const { id, approvalId } = await ask()
    await decide(approvalId)
    fake.failOn = 'crm_customers/c1'
    await expect(run(id)).rejects.toThrow('write failed')
    fake.failOn = null
    put('crm_customers/c1', { applicants: [theirs, mine], phones: [OTHER, PHONE] })
    await run(id).catch(() => undefined)
    expect(doc('crm_customers/c1').applicants).toContainEqual(theirs)
  })
})

describe('approval', () => {
  it('admin override does not let the requester approve; selfApprove does', async () => {
    const { id, approvalId } = await ask()
    await expect(decide(approvalId, ADMIN)).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(run(id)).rejects.toMatchObject({ code: 'failed-precondition' })
    await call(person.privacySettingsSave, ADMIN, { version: 0, selfApprove: 'true' })
    await expect(decide(approvalId, ADMIN)).rejects.toMatchObject({ code: 'permission-denied' })
    await call(person.privacySettingsSave, ADMIN, { version: 1, selfApprove: true })
    await decide(approvalId, ADMIN)
    expect(doc(`privacy_requests/${id}`).status).toBe('approved')
  })

  it('a rejected request can never run or be approved later', async () => {
    const { id, approvalId } = await ask()
    await decide(approvalId, SECOND, 'reject')
    await expect(run(id)).rejects.toMatchObject({ code: 'failed-precondition' })
    await expect(decide(approvalId)).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(doc('crm_leads/l1').name).toBe('Test Person')
  })

  it('a rejected request no longer holds the number', async () => {
    put(`wa_bot_sessions/${PHONE}`, { step: 'menu' })
    const { id, approvalId } = await ask()
    await decide(approvalId, SECOND, 'reject')
    expect(JSON.stringify(doc(`privacy_requests/${id}`))).not.toContain(PHONE)
  })

  it.each<[string, () => void]>([
    ['a new lead', () => put('crm_leads/l9', { name: 'Test Person', phone: PHONE })],
    ['a new note', () => put('lead_activities/a9', { lead_id: 'l1', body: 'new' })],
    ['a newly filled field', () => put('crm_leads/l1', { ...doc('crm_leads/l1'), city: 'Testville' })],
    ['a changed number', () => put('crm_leads/l1', { ...doc('crm_leads/l1'), phone: OTHER, email: '' })],
  ])('%s stops the approval, and stops the run when it comes after the approval', async (_label, change) => {
    const first = await ask()
    const second = await ask()
    await decide(second.approvalId)
    change()
    await expect(decide(first.approvalId)).rejects.toMatchObject({ code: 'failed-precondition' })
    await expect(run(second.id)).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(doc('crm_leads/l1').name).toBe('Test Person')
  })

  it('shows one message for a legal case and a restricted document', async () => {
    put('crm_deals/d1', { leadId: 'l1', customer: 'Test Person' })
    const message = () => ask().then(() => '', (error: Error) => error.message)
    put('legal_cases/k1', { status: 'open', links: [{ kind: 'deal', id: 'd1' }] })
    const legalCase = await message()
    fake.current!.docs.delete('legal_cases/k1')
    put('legal_docs/r1', { restricted: true, links: [{ kind: 'deal', id: 'd1' }] })
    expect(legalCase).toMatch(/Cannot erase/)
    expect(await message()).toBe(legalCase)
  })

  it('a closed case, an open document and someone else\'s demand do not block', async () => {
    put('crm_deals/d1', { leadId: 'l1', customer: 'Test Person' })
    put('legal_cases/k1', { status: 'closed', links: [{ kind: 'deal', id: 'd1' }] })
    put('legal_docs/r1', { restricted: false, links: [{ kind: 'deal', id: 'd1' }] })
    put('crm_demands/m1', { status: 'open', customerId: 'c9', bookingId: 'B-d9' })
    await expect(ask()).resolves.toMatchObject({ records: 2 })
  })

  it('a booking or legal case opened after the approval stops the run', async () => {
    put('crm_deals/d1', { leadId: 'l1', customer: 'Test Person' })
    const { id, approvalId } = await ask()
    await decide(approvalId)
    put('legal_cases/k1', { status: 'open', links: [{ kind: 'deal', id: 'd1' }] })
    await expect(run(id)).rejects.toThrow(/Cannot erase/)
    fake.current!.docs.delete('legal_cases/k1')
    put('crm_bookings/B-d1', { dealId: 'd1', customerId: 'c1', status: 'provisional' })
    await expect(run(id)).rejects.toThrow(/Cannot erase/)
    expect(doc('crm_leads/l1').name).toBe('Test Person')
  })
})

describe('running', () => {
  const many = () => { for (let n = 0; n < 150; n += 1) put(`lead_activities/a${String(n).padStart(3, '0')}`, { lead_id: 'l1', body: 'Test Person called' }) }

  it('finishes many records after a failure in the second batch', async () => {
    many()
    const { id, approvalId } = await ask()
    await decide(approvalId)
    fake.failOn = 'lead_activities/a120'
    await expect(run(id)).rejects.toThrow('write failed')
    expect(doc('crm_leads/l1').name).toBe('Erased')
    expect(doc('lead_activities/a149').body).toBe('Test Person called')
    expect(doc(`privacy_requests/${id}`).status).toBe('running')
    fake.failOn = null
    await run(id)
    expect(under('lead_activities/').every(([, row]) => row.body === '')).toBe(true)
    expect(holding('Test Person')).toEqual([])
    expect(doc(`privacy_requests/${id}`).status).toBe('done')
  })

  it('does not report done while a note added after the failure is still there', async () => {
    many()
    const { id, approvalId } = await ask()
    await decide(approvalId)
    fake.failOn = 'lead_activities/a120'
    await expect(run(id)).rejects.toThrow('write failed')
    fake.failOn = null
    put('lead_activities/late', { lead_id: 'l1', body: 'Test Person called back' })
    await run(id).catch(() => undefined)
    expect(doc(`privacy_requests/${id}`).status === 'done' && doc('lead_activities/late').body !== '').toBe(false)
  })

  it('two runs at once leave one clean result', async () => {
    many()
    const { id, approvalId } = await ask()
    await decide(approvalId)
    const results = await Promise.allSettled([run(id), run(id, SECOND)])
    expect(results.some(result => result.status === 'fulfilled')).toBe(true)
    expect(doc(`privacy_requests/${id}`)).toMatchObject({ status: 'done', phone: '', email: '' })
    expect(holding('Test Person')).toEqual([])
    expect(holding(PHONE)).toEqual([])
  })

  it('two runs at once are logged as one erase', async () => {
    const { id, approvalId } = await ask()
    await decide(approvalId)
    await Promise.allSettled([run(id), run(id, SECOND)])
    expect(under('privacy_log/')).toHaveLength(1)
  })

  it('a second approved request for the same person changes nothing', async () => {
    const [first, second] = [await ask(), await ask()]
    await decide(first.approvalId)
    await decide(second.approvalId)
    await run(first.id)
    const lead = structuredClone(doc('crm_leads/l1'))
    await expect(run(second.id)).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(doc('crm_leads/l1')).toEqual(lead)
  })
})

describe('what is left behind', () => {
  it('clears notes, notifications, tasks, visits, calls, queued messages and the chat session, and deletes no lead', async () => {
    put('lead_activities/a1', { lead_id: 'l1', body: 'Test Person', meta: { recordingUrl: 'Test Person' } })
    put('notifications/n1', { leadId: 'l1', title: 'Test Person booked', body: 'Test Person' })
    put('crm_tasks/t1', { leadId: 'l1', title: 'Call Test Person', lead: 'Test Person', status: 'Open' })
    put('crm_visits/v1', { leadId: 'l1', lead: 'Test Person', feedback: 'Test Person liked it', status: 'Scheduled' })
    put('crm_calls/k1', { leadId: '', lead: 'Test Person', customerNumber: PHONE, recordingUrl: 'https://files.example.com/1' })
    put('wa_outbox/w1', { leadId: 'l1', to: `+91${PHONE}`, text: 'Hello Test Person', status: 'queued' })
    put('mail_outbox/m1', { leadId: 'l1', to: 'test.person@example.com', subject: 'Test Person', status: 'sent' })
    put(`wa_bot_sessions/${PHONE}`, { name: 'Test Person' })
    put(`wa_optouts/${PHONE}`, { phoneKey: PHONE })
    await eraseAll()
    for (const value of ['Test Person', 'test.person@example.com', 'files.example.com']) expect(holding(value)).toEqual([])
    expect(holding(PHONE)).toEqual([`wa_optouts/${PHONE}`])
    expect(doc('wa_outbox/w1').status).toBe('cancelled')
    expect(doc('mail_outbox/m1').status).toBe('sent')
    expect(doc('crm_leads/l1')).toMatchObject({ name: 'Erased', status: 'new', created: '2020-01-01T00:00:00.000Z' })
  })

  it('clears the text of a sent WhatsApp message, stored as body', async () => {
    // Shape written by waSend.ts after a send.
    put('wa_messages/w1', { leadId: 'l1', to: `91${PHONE}`, direction: 'out', status: 'sent', body: 'Hello Test Person' })
    await eraseAll()
    expect(JSON.stringify(doc('wa_messages/w1'))).not.toContain('Test Person')
  })

  it('clears the home area and profession on a front desk check-in', async () => {
    put('gre_checkins/g1', { leadId: 'l1', name: 'Test Person', mobile: PHONE, location: 'Testville', profession: 'Test pilot', organisation: 'Test Works' })
    await eraseAll()
    expect(JSON.stringify(doc('gre_checkins/g1'))).not.toMatch(/Testville|Test pilot|Test Works/)
  })

  it('clears the alternate number and its lookup key', async () => {
    put('crm_leads/l1', { ...doc('crm_leads/l1'), altPhone: OTHER, altPhoneKey: OTHER })
    await eraseAll()
    expect(holding(OTHER)).toEqual([])
  })

  it('reaches the archived copy of a merged lead that has another number', async () => {
    put('crm_leads/old', { name: 'Test Person', phone: OTHER, phoneKey: OTHER, archived: true, mergedInto: 'l1', movedRecords: [] })
    await eraseAll()
    expect(doc('crm_leads/old')).toMatchObject({ name: 'Erased', phone: '' })
  })

  it('reaches a deal that is linked only through the customer', async () => {
    put('crm_customers/c1', { applicants: [{ name: 'Test Person', phone: PHONE }], phones: [PHONE], dealIds: ['d1'] })
    put('crm_deals/d1', { customer: 'Test Person', stage: 'open' })
    await eraseAll()
    expect(doc('crm_deals/d1').customer).toBe('Erased')
  })

  it('clears a number kept only in the customer\'s phone list', async () => {
    put('crm_customers/c1', { applicants: [{ name: 'Test Person', phone: OTHER }], phones: [OTHER, PHONE] })
    await eraseAll()
    expect(doc('crm_customers/c1').phones).not.toContain(PHONE)
  })

  it('clears or lists the partner registration lock, whose id is the number', async () => {
    put('partner_registrations/r1', { leadId: 'l1', customerName: 'Test Person', phone: PHONE, phoneKey: PHONE })
    put(`partner_keys/phone-${PHONE}`, { partnerId: 'p1', registrationId: 'r1' })
    // Kept on purpose, as it protects the partner's commission claim, and shown to the approver.
    const { id, approvalId } = await ask()
    expect(JSON.stringify((await call(erase.privacyRequestGet, SECOND, { id })).kept)).toContain('partner_keys')
    await decide(approvalId)
    await run(id)
    expect(holding(PHONE)).toEqual([`partner_keys/phone-${PHONE}`])
  })

  it('leaves finance, booking and tax records and the booked customer untouched', async () => {
    const kept: [string, Row][] = [
      ['crm_deals/d1', { leadId: 'l1', customer: 'Test Person', phone: PHONE, pan: 'BBBBB0000B' }],
      ['crm_customers/c1', { leadId: 'l1', dealIds: ['d1'], applicants: [{ name: 'Test Person', phone: PHONE, pan: 'BBBBB0000B' }] }],
      ['crm_bookings/B-d1', { dealId: 'd1', customerId: 'c1', status: 'cancelled', archived: true }],
      ['crm_payments/p1', { bookingId: 'B-d1', customer: 'Test Person' }],
      ['crm_receipts/r1', { bookingId: 'B-d1', name: 'Test Person' }],
      ['crm_demands/m1', { bookingId: 'B-d1', customerId: 'c1', status: 'paid' }],
      ['partner_registrations/r1', { leadId: 'l1', customerName: 'Test Person', phone: PHONE }],
    ]
    kept.forEach(([path, row]) => put(path, structuredClone(row)))
    await eraseAll()
    kept.forEach(([path, row]) => expect(doc(path)).toEqual(row))
    expect(doc('crm_leads/l1').name).toBe('Erased')
  })

  it('withdraws a consent without losing that it was given', async () => {
    const { id } = await call(person.privacyConsentAdd, ADMIN, { phone: PHONE, purpose: 'Sales follow-up', channel: 'WhatsApp', source: 'website', proof: 'Test Person ticked it' })
    await eraseAll()
    expect(doc(`privacy_consents/${id}`)).toMatchObject({ purpose: 'Sales follow-up', email: '', proof: '', withdrawnAt: expect.any(String) })
    expect(JSON.stringify(doc(`privacy_consents/${id}`))).not.toContain(PHONE)
  })
})

describe('lead triggers after an erase', () => {
  it('do not refill the lookup keys or the source with personal data', async () => {
    const before = { ...doc('crm_leads/l1'), altPhone: OTHER, altPhoneKey: OTHER, source: 'Website' }
    put('crm_leads/l1', before)
    await eraseAll()
    await fireLeadTriggers('l1', before)
    expect(holding(PHONE)).toEqual([])
    expect(holding(OTHER)).toEqual([])
    expect(doc('crm_leads/l1')).toMatchObject({ name: 'Erased', phone: '' })
  })

  it('do not write the old city into the change history', async () => {
    const before = { ...doc('crm_leads/l1'), city: 'Testville' }
    put('crm_leads/l1', before)
    await eraseAll()
    await fireLeadTriggers('l1', before)
    expect(holding('Testville')).toEqual([])
  })

  it('do not write the old number into the change history when the admin tracks phone', async () => {
    put('shared_documents/crm_settings', { doc: { history: { trackedFields: ['phone', 'email'] } } })
    const before = doc('crm_leads/l1')
    await eraseAll()
    await fireLeadTriggers('l1', before)
    expect(holding(PHONE)).toEqual([])
  })

  it('do not put erased custom values back', async () => {
    // A field the last editor may not edit, or one that was since removed, is normally restored.
    const before = { ...doc('crm_leads/l1'), custom: { spouse: 'Relative Person' }, updatedBy: 'mgr@x.com' }
    put('crm_leads/l1', before)
    await eraseAll()
    expect(doc('crm_leads/l1').custom).toEqual({})
    await fireLeadTriggers('l1', before)
    expect(holding('Relative Person')).toEqual([])
  })
})

describe('retention', () => {
  const months = (count: number, days: number) => { const date = new Date(); date.setMonth(date.getMonth() - count); date.setDate(date.getDate() + days); return date.toISOString() }

  it('lists only what is past the limit, skips erased and booked leads, and changes nothing', async () => {
    put('crm_leads/l1', { name: 'Old', created: months(12, -2) })
    put('crm_leads/l2', { name: 'Recent', created: months(12, 2) })
    put('crm_leads/l3', { name: 'Contacted', created: '2015-01-01', lastContactAt: months(1, 0) })
    put('crm_leads/l4', { name: 'Erased', created: '2015-01-01', erasedAt: '2016-01-01' })
    put('crm_leads/l5', { name: 'Buyer', created: '2015-01-01' })
    put('crm_leads/l6', { name: 'No date' })
    put('crm_deals/d5', { leadId: 'l5' })
    put('crm_bookings/B-d5', { dealId: 'd5', status: 'cancelled' })
    await call(person.privacySettingsSave, ADMIN, { version: 0, retention: [{ id: 'r', months: 12, enabled: true }, { id: 'off', months: 1, enabled: 'yes' }] })
    const before = under('crm_leads/')
    expect(await call(person.privacyRetentionDue, ADMIN)).toMatchObject({ rules: [{ id: 'r', count: 1, leads: [{ id: 'l1' }] }] })
    expect(under('crm_leads/')).toEqual(before)
  })
})
