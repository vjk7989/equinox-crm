import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { authed, createFake } from '../phase4/testKit'

const fake = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import('../phase4/testKit').createFake> }))
vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async original => ({ ...(await original<object>()), getFirestore: () => fake.current!.db }))
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (first: unknown, second?: unknown) => second ?? first }
})

const person = await import('./person')
const erase = await import('./erase')
const { crmApprovalDecide } = await import('../crmApprovals')

const call = (fn: unknown, email: string, data: unknown = {}) => (fn as (request: unknown) => Promise<any>)({ auth: authed(email, {} as never), data })
const doc = (path: string) => fake.current!.docs.get(path) as any
const put = (path: string, data: object) => fake.current!.docs.set(path, data as never)
const PHONE = '9876543210'
const ask = () => call(erase.privacyEraseRequest, 'adm@x.com', { phone: PHONE, reason: 'asked by the person' })
// What the approval card sends: the version of the list it showed.
const seen = (approvalId: string) => doc(`privacy_requests/${doc(`approvals/${approvalId}`)?.subjectId}`)?.digest
const decide = (approvalId: string, email = 'two@x.com', extra: object = {}) => call(crmApprovalDecide, email, { id: approvalId, decision: 'approve', note: 'ok', listSeen: seen(approvalId), ...extra })

beforeEach(() => {
  fake.current = createFake()
  const users = [['adm', 'admin'], ['two', 'admin'], ['mgr', 'manager']]
  for (const [name, role] of users) put(`allowlist/${name}@x.com`, { role })
  put('shared_documents/access', { doc: { users: users.map(([name, roleId]) => ({ email: `${name}@x.com`, name, roleId, status: 'Active' })) } })
  put('crm_leads/l1', { name: 'Asha Rao', phone: `+91 ${PHONE}`, phoneKey: PHONE, email: 'a@y.com', status: 'new', created: '2020-01-01T00:00:00.000Z' })
  put('lead_activities/a1', { lead_id: 'l1', body: 'Asha wants a villa', kind: 'note' })
  put('wa_optouts/9876543210', { phoneKey: PHONE })
})

describe('find a person', () => {
  it('is admin only until a role is added, and never logs the full number', async () => {
    await expect(call(person.privacyFind, 'mgr@x.com', { phone: PHONE })).rejects.toMatchObject({ code: 'permission-denied' })
    expect((await call(person.privacyFind, 'adm@x.com', { phone: PHONE })).records).toMatchObject([{ collection: 'crm_leads', id: 'l1' }])
    const log = [...fake.current!.docs].filter(([path]) => path.startsWith('privacy_log/'))
    expect(log).toHaveLength(1)
    expect(JSON.stringify(log)).not.toContain(PHONE)
  })
})

describe('erase', () => {
  it('changes nothing until another person approves, then replaces fields and keeps the lead and opt-out', async () => {
    const { id, approvalId } = await ask()
    expect((await call(erase.privacyRequestGet, 'two@x.com', { id })).records).toMatchObject([{ collection: 'crm_leads', name: 'Asha Rao' }, { collection: 'lead_activities', fields: ['body'] }])
    await expect(call(erase.privacyEraseRun, 'adm@x.com', { id })).rejects.toMatchObject({ code: 'failed-precondition' })
    await expect(decide(approvalId, 'adm@x.com')).rejects.toMatchObject({ code: expect.stringMatching(/permission-denied|failed-precondition/) })
    expect(doc('crm_leads/l1').name).toBe('Asha Rao')
    await decide(approvalId)
    await call(erase.privacyEraseRun, 'adm@x.com', { id })
    expect(doc('crm_leads/l1')).toMatchObject({ name: 'Erased', phone: '', email: '', status: 'new' })
    expect(doc('lead_activities/a1').body).toBe('')
    expect(doc('wa_optouts/9876543210')).toBeDefined()
    expect(JSON.stringify(doc(`privacy_requests/${id}`))).not.toContain(PHONE)
    expect(await call(erase.privacyEraseRun, 'adm@x.com', { id })).toMatchObject({ status: 'done' })
  })

  it('finishes after stopping halfway', async () => {
    const { id, approvalId } = await ask()
    await decide(approvalId)
    put('crm_leads/l1', { ...doc('crm_leads/l1'), name: 'Erased', phone: '' })
    put(`privacy_requests/${id}`, { ...doc(`privacy_requests/${id}`), status: 'running' })
    await call(erase.privacyEraseRun, 'adm@x.com', { id })
    expect(doc('lead_activities/a1').body).toBe('')
    expect(doc('crm_leads/l1').email).toBe('')
  })

  it.each([
    ['an open booking', 'crm_bookings/B-d1', { dealId: 'd1', customerId: 'c1', status: 'confirmed' }],
    ['an unpaid demand', 'crm_demands/m1', { customerId: 'c1', status: 'open' }],
    ['an open legal case', 'legal_cases/k1', { status: 'open', links: [{ kind: 'deal', id: 'd1' }] }],
    ['a restricted document', 'legal_docs/r1', { restricted: true, links: [{ kind: 'customer', id: 'c1' }] }],
  ])('is refused with %s, at request and again at approval', async (_label, path, row) => {
    put('crm_deals/d1', { leadId: 'l1', customer: 'Asha Rao' })
    put('crm_customers/c1', { leadId: 'l1', dealIds: ['d1'], applicants: [{ name: 'Asha Rao', phone: PHONE }] })
    const { approvalId } = await ask()
    put(path, row)
    await expect(decide(approvalId)).rejects.toMatchObject({ code: 'failed-precondition' })
    await expect(ask()).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(doc('crm_leads/l1').name).toBe('Asha Rao')
  })

  it('keeps the customer and deal of a cancelled booking', async () => {
    put('crm_deals/d1', { leadId: 'l1', customer: 'Asha Rao' })
    put('crm_customers/c1', { leadId: 'l1', dealIds: ['d1'], applicants: [{ name: 'Asha Rao', phone: PHONE }] })
    put('crm_bookings/B-d1', { dealId: 'd1', customerId: 'c1', status: 'cancelled' })
    const { id, approvalId } = await ask()
    await decide(approvalId)
    await call(erase.privacyEraseRun, 'adm@x.com', { id })
    expect(doc('crm_deals/d1').customer).toBe('Asha Rao')
    expect(doc('crm_customers/c1').applicants[0].name).toBe('Asha Rao')
    expect(doc('crm_leads/l1').name).toBe('Erased')
  })

  it('waits for an admin when a restricted paper has only the full name, also just before writing', async () => {
    const { id, approvalId } = await ask()
    await decide(approvalId)
    put('legal_docs/r9', { restricted: true, title: 'Notice from ASHA  RAO' })
    await expect(call(erase.privacyEraseRun, 'adm@x.com', { id })).rejects.toThrow('an admin needs to check this request first')
    expect(doc('crm_leads/l1').name).toBe('Asha Rao')
    await call(erase.privacyLegalCheck, 'adm@x.com', { id })
    await call(erase.privacyEraseRun, 'adm@x.com', { id })
    expect(doc('crm_leads/l1').name).toBe('Erased')
  })

  it('waits for an admin when a restricted paper has another of their numbers, also just before writing', async () => {
    put('crm_leads/l1', { ...doc('crm_leads/l1'), altPhone: '9123456780' })
    const { id, approvalId } = await ask()
    await decide(approvalId)
    put('legal_docs/r8', { restricted: true, title: 'Ring 91234 56780' })
    await expect(call(erase.privacyEraseRun, 'adm@x.com', { id })).rejects.toThrow('an admin needs to check this request first')
    await call(erase.privacyLegalCheck, 'adm@x.com', { id })
    await call(erase.privacyEraseRun, 'adm@x.com', { id })
    expect(JSON.stringify(doc(`privacy_requests/${id}`))).not.toContain('9123456780')
  })
})

describe('several people on one number', () => {
  beforeEach(() => {
    put('crm_leads/l2', { name: 'Ravi Rao', phone: PHONE, phoneKey: PHONE })
    put('lead_activities/a2', { lead_id: 'l2', body: 'Ravi asked for a price' })
    put(`wa_messages/w1`, { leadId: '', to: `91${PHONE}`, body: 'whose is this' })
  })

  it('includes nobody until the requester chooses', async () => {
    await expect(ask()).rejects.toThrow(/Asha Rao; Ravi Rao/)
    await expect(call(erase.privacyEraseRequest, 'adm@x.com', { phone: PHONE, reason: 'r', people: ['Someone'] })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call(erase.privacyEraseRequest, 'adm@x.com', { phone: PHONE, reason: 'r', people: [] })).rejects.toMatchObject({ code: 'invalid-argument' })
  })

  it('erases only the chosen person and shows the approver who was left out', async () => {
    const { id, approvalId } = await call(erase.privacyEraseRequest, 'adm@x.com', { phone: PHONE, reason: 'r', people: ['Asha Rao'] })
    const shown = await call(erase.privacyRequestGet, 'two@x.com', { id })
    expect(shown.leftOut).toEqual(['Ravi Rao'])
    expect(shown.kept).toContain('wa_messages/w1')
    await decide(approvalId)
    await call(erase.privacyEraseRun, 'adm@x.com', { id })
    expect(doc('crm_leads/l1').name).toBe('Erased')
    expect(doc('crm_leads/l2')).toMatchObject({ name: 'Ravi Rao', phone: PHONE })
    expect(doc('lead_activities/a2').body).toBe('Ravi asked for a price')
    expect(doc('wa_messages/w1').body).toBe('whose is this')
  })
})

describe('closing', () => {
  it('drops the number of an approved request that is given up', async () => {
    const { id, approvalId } = await ask()
    await decide(approvalId)
    await call(erase.privacyEraseClose, 'adm@x.com', { id })
    expect(doc(`privacy_requests/${id}`)).toMatchObject({ status: 'closed', phone: '' })
    await expect(call(erase.privacyEraseRun, 'adm@x.com', { id })).rejects.toMatchObject({ code: 'failed-precondition' })
  })
})

describe('retention cutoff at a month end', () => {
  afterEach(() => { vi.useRealTimers() })

  // The clock is just after midnight in India, so it is still the day before in UTC.
  it.each([
    ['31 March', '2026-03-31', 1, '2026-02-28'],
    ['31 March of a leap year', '2028-03-31', 1, '2028-02-29'],
    ['29 February', '2028-02-29', 12, '2027-02-28'],
    ['31 December', '2026-12-31', 1, '2026-11-30'],
    ['31 December, into February', '2026-12-31', 10, '2026-02-28'],
  ])('%s goes back to the last day of the shorter month', async (_label, today, months, cutoff) => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${today}T00:30:00+05:30`) })
    put('crm_leads/before', { name: 'Old', lastContactAt: `${cutoff}T00:00:00+05:30` })
    put('crm_leads/after', { name: 'New', lastContactAt: `${cutoff}T01:00:00+05:30` })
    await call(person.privacySettingsSave, 'adm@x.com', { version: 0, retention: [{ id: 'r', months, enabled: true }] })
    const ids = (await call(person.privacyRetentionDue, 'adm@x.com')).rules[0].leads.map((lead: { id: string }) => lead.id)
    expect(ids).toContain('before')
    expect(ids).not.toContain('after')
  })
})

describe('retention and consent', () => {
  it('reports nothing while a rule is off, and only lists when it is on', async () => {
    expect(await call(person.privacyRetentionDue, 'adm@x.com')).toEqual({ rules: [] })
    await call(person.privacySettingsSave, 'adm@x.com', { version: 0, retention: [{ id: 'r', months: 12, enabled: true }] })
    expect(await call(person.privacyRetentionDue, 'adm@x.com')).toMatchObject({ rules: [{ count: 1 }] })
    expect(doc('crm_leads/l1').name).toBe('Asha Rao')
  })

  it('keeps the history of a withdrawn consent', async () => {
    const give = () => call(person.privacyConsentAdd, 'adm@x.com', { phone: PHONE, purpose: 'Sales follow-up', channel: 'WhatsApp', source: 'website', proof: 'ticked the box' })
    const { id } = await give()
    await call(person.privacyConsentWithdraw, 'adm@x.com', { id })
    await give()
    const { consents } = await call(person.privacyConsentList, 'adm@x.com', { phone: PHONE })
    expect(consents).toHaveLength(2)
    expect(consents.filter((row: { withdrawnAt: unknown }) => row.withdrawnAt)).toHaveLength(1)
  })
})

describe('the list of requests', () => {
  it('shows the privacy roles and the approvers each request, without the number or the records', async () => {
    const { id } = await ask()
    for (const who of ['adm@x.com', 'two@x.com']) {
      const { requests } = await call(erase.privacyRequestList, who)
      expect(requests).toMatchObject([{ id, status: 'pending', requestedBy: 'adm@x.com', reason: 'asked by the person' }])
      expect(JSON.stringify(requests)).not.toContain(PHONE)
      expect(requests[0]).not.toHaveProperty('plan')
    }
    await expect(call(erase.privacyRequestList, 'mgr@x.com')).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it('says in words why each kept record stays', async () => {
    put('partner_keys/phone-9876543210', { phoneKey: PHONE })
    const { id } = await ask()
    const shown = await call(erase.privacyRequestGet, 'two@x.com', { id })
    expect(shown.kept).toEqual(['partner_keys/phone-9876543210', 'wa_optouts/9876543210'])
    expect(shown.keptReasons).toEqual({ 'partner_keys/phone-9876543210': expect.stringContaining('commission'), 'wa_optouts/9876543210': expect.stringContaining('no message is ever sent') })
  })
})

describe('two people with one name on one number', () => {
  const lead = (id: string, extra: object) => put(`crm_leads/${id}`, { name: 'Asha Rao', phone: PHONE, phoneKey: PHONE, status: 'new', created: '2026-01-01T00:00:00.000Z', ...extra })
  const askFor = (people?: string[]) => call(erase.privacyEraseRequest, 'adm@x.com', { phone: PHONE, reason: 'r', ...(people ? { people } : {}) })
  const listed = async () => (await askFor().catch(error => error)).message as string
  const erased = async (people: string[]) => {
    const { id, approvalId } = await askFor(people)
    const shown = await call(erase.privacyRequestGet, 'two@x.com', { id })
    await decide(approvalId)
    expect(await call(erase.privacyEraseRun, 'adm@x.com', { id })).toMatchObject({ status: 'done' })
    return shown
  }

  it('lists them separately by email and erases only the one ticked', async () => {
    lead('l2', { email: 'other@y.com' })
    put('lead_activities/a2', { lead_id: 'l2', body: 'the other Asha', kind: 'note' })
    put('gre_checkins/g1', { mobile: PHONE, name: 'Asha Rao' })
    expect(await listed()).toContain('Asha Rao (email a@y.com); Asha Rao (email other@y.com)')
    const shown = await erased(['Asha Rao (email a@y.com)'])
    expect(shown.leftOut).toEqual(['Asha Rao (email other@y.com)'])
    expect(shown.keptReasons['gre_checkins/g1']).toContain('whose')
    expect(doc('crm_leads/l1').name).toBe('Erased')
    expect(doc('crm_leads/l2')).toMatchObject({ name: 'Asha Rao', email: 'other@y.com' })
    expect(doc('lead_activities/a2').body).toBe('the other Asha')
    expect(doc('gre_checkins/g1').name).toBe('Asha Rao')
  })

  it('erases both, and what says neither, when both are ticked', async () => {
    lead('l2', { email: 'other@y.com' })
    put('gre_checkins/g1', { mobile: PHONE, name: 'Asha Rao' })
    await erased(['Asha Rao (email a@y.com)', 'Asha Rao (email other@y.com)'])
    for (const path of ['crm_leads/l1', 'crm_leads/l2', 'gre_checkins/g1']) expect(doc(path).name).toBe('Erased')
  })

  it('tells them apart by alternate number or separate bookings', async () => {
    lead('l1', { altPhone: '9000000001' })
    lead('l2', { altPhone: '9000000002' })
    expect((await listed()).match(/Asha Rao \(other number /g)).toHaveLength(2)
    lead('l1', {})
    lead('l2', {})
    put('crm_deals/D1', { leadId: 'l1', customer: 'Asha Rao' })
    put('crm_deals/D2', { leadId: 'l2', customer: 'Asha Rao' })
    put('crm_bookings/B1', { dealId: 'D1', status: 'cancelled' })
    put('crm_bookings/B2', { dealId: 'D2', status: 'cancelled' })
    expect(await listed()).toContain('Asha Rao (booking B1); Asha Rao (booking B2)')
  })

  it('stays one person when nothing differs or something ties the records together', async () => {
    lead('l2', {})
    lead('l3', { email: 'a@y.com', altPhone: '9000000001' })
    lead('l4', { email: 'other@y.com', mergedInto: 'l1' })
    expect((await askFor()).approvalId).toBeTruthy()
  })
})

describe('a lead merged into theirs', () => {
  const run = async (extra?: object) => {
    const { id, approvalId } = await ask()
    await decide(approvalId, undefined, extra)
    return { id, out: await call(erase.privacyEraseRun, 'adm@x.com', { id }) }
  }

  it('is erased with theirs when its name matches', async () => {
    put('crm_leads/old', { name: 'Asha Rao', phone: '9111111111', phoneKey: '9111111111', mergedInto: 'l1', archived: true })
    expect((await run({ historyAccepted: true })).out).toMatchObject({ status: 'done' })
    expect(doc('crm_leads/old')).toMatchObject({ name: 'Erased', phone: '' })
  })

  it('is kept and listed, with what it brought, when nothing shows it is theirs', async () => {
    put('crm_leads/old', { name: 'Ravi Kumar', phone: '9111111111', phoneKey: '9111111111', mergedInto: 'l1', archived: true, movedRecords: ['lead_activities/r1'] })
    put('lead_activities/r1', { lead_id: 'l1', body: 'Ravi asked for a price' })
    const { id, out } = await run()
    expect(out).toMatchObject({ status: 'incomplete' })
    expect(doc(`privacy_requests/${id}`).unresolved['crm_leads/old']).toContain('do not show it is theirs')
    expect(doc(`privacy_requests/${id}`).unresolved).toHaveProperty('lead_activities/r1')
    expect(doc('crm_leads/old')).toMatchObject({ name: 'Ravi Kumar', phone: '9111111111' })
    expect(doc('lead_activities/r1').body).toBe('Ravi asked for a price')
    expect(doc('crm_leads/l1').name).toBe('Erased')
  })
})

describe('a merge that did not note what it brought', () => {
  const old = (id: string, extra: object) => put(`crm_leads/${id}`, { name: 'Ravi Kumar', phone: '9111111111', phoneKey: '9111111111', mergedInto: 'l1', mergedAt: '2026-03-03T06:00:00.000Z', archived: true, ...extra })

  it('is named on the request and the approval, and approval is refused until its history is accepted', async () => {
    old('old', {})
    // Merged into the old one first, so what it had went along.
    old('older', { name: '', mergedInto: 'old', mergedAt: undefined })
    put('lead_activities/r1', { lead_id: 'l1', body: 'Ravi asked for a price' })
    const { id, approvalId } = await ask()
    const seen = await call(erase.privacyRequestGet, 'two@x.com', { id })
    expect(seen.mergedBefore).toEqual([{ id: 'old', name: 'Ravi Kumar', on: '2026-03-03T06:00:00.000Z' }, { id: 'older', name: '', on: '' }])
    expect(doc(`approvals/${approvalId}`).log[0].note).toContain('Also erases the history of 2 lead(s) merged in earlier')
    expect(doc(`approvals/${approvalId}`).log[0].note).not.toContain('Ravi')
    for (const extra of [{}, { historyAccepted: false }, { historyAccepted: 'true' }]) await expect(decide(approvalId, undefined, extra)).rejects.toThrow(/Tick the box/)
    expect(doc(`privacy_requests/${id}`).status).toBe('pending')
    await decide(approvalId, undefined, { historyAccepted: true })
    await call(erase.privacyEraseRun, 'adm@x.com', { id })
    expect(JSON.stringify(doc('lead_activities/r1'))).not.toContain('Ravi')
  })

  it('a merge finished across the release counts as one', async () => {
    old('old', { movedRecords: ['earlier-unknown', 'lead_activities/r1'] })
    const { approvalId } = await ask()
    await expect(decide(approvalId)).rejects.toThrow(/Tick the box/)
  })

  it('a merge that did note it asks for nothing more', async () => {
    old('old', { movedRecords: [] })
    const { id, approvalId } = await ask()
    expect((await call(erase.privacyRequestGet, 'two@x.com', { id })).mergedBefore).toEqual([])
    await decide(approvalId)
    expect(doc(`privacy_requests/${id}`).status).toBe('approved')
  })
})

describe('an approval carries the list its approver saw', () => {
  it('is refused without it or with an older one, and the request stays open', async () => {
    const { id, approvalId } = await ask()
    const { version } = await call(erase.privacyRequestGet, 'two@x.com', { id })
    expect(version).toBe(doc(`privacy_requests/${id}`).digest)
    for (const listSeen of [undefined, '', 'older']) await expect(decide(approvalId, undefined, { listSeen })).rejects.toThrow(/press Refresh/)
    expect(doc(`privacy_requests/${id}`).status).toBe('pending')
    await decide(approvalId, undefined, { listSeen: version })
    expect(doc(`privacy_requests/${id}`).status).toBe('approved')
  })
})

describe('page access follows the privacy settings', () => {
  it('saving them tells the menu which roles get the page', async () => {
    await call(person.privacySettingsSave, 'adm@x.com', { version: 0, roles: ['manager'] })
    expect(doc('shared_documents/crm_settings').doc.permissions.privacyRoles).toEqual(['manager'])
  })
})

describe('legal records about the person', () => {
  const linked = (extra: object = {}) => ({ title: 'Boundary', links: [{ kind: 'customer', id: 'c1' }], restricted: false, ...extra })
  beforeEach(() => put('crm_customers/c1', { applicants: [{ name: 'Asha Rao', phone: PHONE }], phones: [PHONE] }))

  it('are listed as kept with the reason, by link or by the number written in them, and left unchanged', async () => {
    const rows: Record<string, object> = {
      'legal_docs/d1': linked(), 'legal_cases/k1': linked({ status: 'closed' }), 'legal_obligations/o1': linked({ status: 'open' }),
      'legal_docs/d2': { title: `Notice to 98765 43210`, links: [], restricted: false },
      'legal_docs/d3': { title: 'Another buyer', links: [{ kind: 'customer', id: 'c2' }], restricted: false },
    }
    for (const [path, row] of Object.entries(rows)) put(path, row)
    const { id, approvalId } = await ask()
    const seen = await call(erase.privacyRequestGet, 'two@x.com', { id })
    expect(seen.kept.filter((path: string) => path.startsWith('legal_'))).toEqual(['legal_cases/k1', 'legal_docs/d1', 'legal_docs/d2', 'legal_obligations/o1'])
    expect(seen.keptReasons['legal_docs/d1']).toContain('kept as evidence')
    await decide(approvalId)
    await call(erase.privacyEraseRun, 'adm@x.com', { id })
    for (const [path, row] of Object.entries(rows)) expect(doc(path)).toEqual(row)
  })

  it.each([['legal_docs', {}], ['legal_cases', { status: 'closed' }], ['legal_obligations', { status: 'done' }], ['legal_cases', { status: 'open', restricted: false }]])('a restricted record or open case in %s blocks the erase without saying which', async (collection, extra) => {
    put(`${collection}/x1`, linked({ restricted: true, ...extra }))
    await expect(ask()).rejects.toThrow('Cannot erase yet. An admin needs to check this request first.')
  })
})

describe('vendors and their contact people', () => {
  it('are listed as kept tax and purchase records, by the number or email, and left unchanged', async () => {
    const vendor = { name: 'Rao Traders', contact: { name: 'Asha', phone: `+91 ${PHONE}`, email: 'a@y.com' } }
    put('crm_vendors/v1', vendor)
    put('vendor_kyc/v1', { status: 'approved' })
    put('crm_vendors/v2', { name: 'Other', contact: { phone: '9000000000' } })
    const { id } = await ask()
    const seen = await call(erase.privacyRequestGet, 'adm@x.com', { id })
    expect(seen.kept.filter((path: string) => /vendor/.test(path))).toEqual(['crm_vendors/v1', 'vendor_kyc/v1'])
    expect(seen.keptReasons['crm_vendors/v1']).toBe('A tax and purchase record.')
    expect(doc('crm_vendors/v1')).toEqual(vendor)
  })
})

describe('a legal hold is not a dead end', () => {
  const linked = (extra: object) => ({ title: 'Land deed', links: [{ kind: 'customer', id: 'c1' }], restricted: true, ...extra })
  beforeEach(() => put('crm_customers/c1', { applicants: [{ name: 'Asha Rao', phone: PHONE }], phones: [PHONE] }))
  const held = () => [...fake.current!.docs].filter(([path]) => path.startsWith('privacy_requests/')).map(([path, row]) => ({ id: path.split('/')[1], ...row as any }))
  const get = (id: string, email = 'adm@x.com') => call(erase.privacyRequestGet, email, { id })
  const goOn = (id: string, email = 'adm@x.com') => call(erase.privacyLegalCheck, email, { id })

  it('tells each working admin once, neutrally, with a link to the request', async () => {
    put('legal_docs/r1', linked({}))
    put('shared_documents/access', { doc: { users: [['adm@x.com', 'admin'], ['two@x.com', 'admin'], ['gone@x.com', 'admin'], ['mgr@x.com', 'manager']].map(([email, roleId]) => ({ email, roleId, name: email, status: email === 'gone@x.com' ? 'Inactive' : 'Active' })) } })
    const sent = () => [...fake.current!.docs].filter(([path]) => path.startsWith('notifications/privacy-check-')).map(([, row]) => row as any)
    await expect(ask()).rejects.toMatchObject({ code: 'failed-precondition' })
    const [{ id }] = held()
    const first = sent()
    expect(first.map(row => row.toEmail).filter(email => ['adm@x.com', 'two@x.com', 'gone@x.com', 'mgr@x.com'].includes(email)).sort()).toEqual(['adm@x.com', 'two@x.com'])
    expect(first[0]).toMatchObject({ kind: 'privacy_check', requestId: id, title: 'An admin needs to check an erase request first', read: false })
    expect(JSON.stringify(first)).not.toMatch(/Asha|98765|legal|Land deed/i)
    await expect(ask()).rejects.toThrow()
    expect(sent()).toEqual(first)
  })

  it('holds for a restricted record that only mentions the number or email', async () => {
    put('legal_docs/r1', { title: 'Notice to 98765 43210', links: [], restricted: true, allowed: [] })
    await expect(ask()).rejects.toThrow('An admin needs to check this request first')
  })

  it('saves one request for the admin, who sees the record, goes on, and it is kept', async () => {
    put('legal_obligations/o1', linked({ status: 'done' }))
    await expect(ask()).rejects.toThrow('An admin needs to check this request first.')
    await expect(ask()).rejects.toThrow('An admin needs to check this request first.')
    const [request, ...others] = held()
    expect(others).toEqual([])
    expect(request.status).toBe('check')
    expect(await get(request.id)).toMatchObject({ needsAdmin: true, mayGoOn: true, legal: [{ path: 'legal_obligations/o1', title: 'Land deed', open: false, checked: false }] })
    const { approvalId } = await goOn(request.id)
    await decide(approvalId)
    await call(erase.privacyEraseRun, 'adm@x.com', { id: request.id })
    expect(doc('crm_leads/l1').name).toBe('Erased')
    expect(doc('legal_obligations/o1')).toEqual(linked({ status: 'done' }))
    expect(await get(request.id)).toMatchObject({ status: 'done', needsAdmin: false, legal: [{ path: 'legal_obligations/o1', checked: true }] })
    expect(doc(`privacy_log/legal-check-${request.id}`).records).toEqual(['legal_obligations/o1'])
  })

  it('tells someone who may not see the record only that an admin must check, and lets only an admin go on', async () => {
    put('legal_docs/r1', linked({}))
    put('privacy_settings/main', { roles: ['manager'] })
    put('allowlist/mgr@x.com', { role: 'manager' })
    await expect(ask()).rejects.toThrow(/An admin needs to check/)
    const [{ id }] = held()
    const seen = await get(id, 'mgr@x.com')
    expect(seen).toMatchObject({ needsAdmin: true, mayGoOn: false, legal: [] })
    expect(JSON.stringify(seen)).not.toMatch(/legal_docs|Land deed/)
    await expect(goOn(id, 'mgr@x.com')).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it('an open case stays held, whoever asks to go on, until it is closed', async () => {
    put('legal_cases/k1', linked({ status: 'open', restricted: false }))
    await expect(ask()).rejects.toThrow(/An admin needs to check/)
    const [{ id }] = held()
    expect(await get(id)).toMatchObject({ needsAdmin: true, mayGoOn: false, legal: [{ open: true }] })
    await expect(goOn(id)).rejects.toThrow('A case is still open')
    put('legal_cases/k1', linked({ status: 'closed', restricted: false }))
    expect(await get(id)).toMatchObject({ needsAdmin: true, mayGoOn: true })
    await expect(goOn(id)).resolves.toMatchObject({ status: 'pending' })
  })

  it('a restricted record added after approval stops it until an admin checks again', async () => {
    const { id, approvalId } = await ask()
    await decide(approvalId)
    put('legal_docs/r1', linked({}))
    await expect(call(erase.privacyEraseRun, 'adm@x.com', { id })).rejects.toThrow(/an admin needs to check/)
    await goOn(id)
    await call(erase.privacyEraseRun, 'adm@x.com', { id })
    expect(doc('crm_leads/l1').name).toBe('Erased')
  })
})
