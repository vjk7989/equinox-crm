// Moving a customer between partners: approval, what may be written, stale and repeated requests, and existing commission.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from './occFirestore.testutil'

vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('./occFirestore.testutil')).firestoreMock)

const { attributionCheck, attributionRequest } = await import('./attribution')
const { registerCustomer } = await import('./registrations')
const { crmApprovalDecide, crmApprovalSubmit } = await import('../crmApprovals')
const { syncBookingCommission } = await import('../finance/commissions')
const { recordLeadPartner } = await import('./verified')
const { planMerge } = await import('../crm/mergeLib')

type Row = Record<string, any>
const KEY = '9876500001'
const call = (fn: unknown, email: string, data: unknown) => (fn as { run: (value: object) => Promise<any> }).run({ data, auth: { uid: email, token: { email, email_verified: true } } })
const row = (path: string) => fake.docs.get(path) as Row
const rows = (name: string) => [...fake.docs].filter(([path]) => path.startsWith(`${name}/`)).map(([, value]) => value as Row)
const partner = (id: string, patch: Row = {}) => fake.docs.set(`crm_partners/${id}`, { kind: 'cp', name: `${id} Realty`, status: 'active', archived: false, listItemId: id, version: 1, ...patch })
const lead = (patch: Row = {}) => fake.docs.set('crm_leads/L1', { name: 'Ravi', phone: KEY, phoneKey: KEY, partner: '', source: 'Website', firstSource: 'Website', firstSourceAt: '2026-12-01T04:00:00.000Z', medium: 'cpc', campaign: 'Diwali', adName: 'A1', term: 't', landingPage: '/x', referrer: 'g', lastContactAt: 5, registrations: [{ at: 'x' }], ...patch })
const ask = (partnerId: unknown, patch: Row = {}, who = 'acc@x.com') => call(attributionRequest, who, { leadId: 'L1', partnerId, reason: 'They brought him', ...patch })
const decide = (id: string, decision = 'approve', who = 'boss@x.com') => call(crmApprovalDecide, who, { id, decision })
const check = () => call(attributionCheck, 'acc@x.com', { leadId: 'L1' })
const commission = (status: string, patch: Row = {}) => {
  fake.docs.set('crm_deals/D1', { leadId: 'L1' })
  fake.docs.set('crm_bookings/B1', { dealId: 'D1', status: 'confirmed', projectId: 'regal', agreedValuePaise: 100_000_000 })
  fake.docs.set('crm_commissions/C-B1', { bookingId: 'B1', partnerId: 'c-bbb', kind: 'accrual', status, accruedPaise: 2_000_000, ruleSnapshot: { id: 'r', kind: 'percent', basis: 'agreement', rateBp: 200 }, payoutId: '', ...patch })
}

beforeEach(() => {
  fake.reset()
  fake.docs.set('shared_documents/crm_settings', { doc: { commission: { rules: [{ id: 'r', kind: 'percent', rateBp: 200 }] } } })
  for (const [email, role] of [['boss@x.com', 'admin'], ['acc@x.com', 'accounts'], ['mgr@x.com', 'manager']]) fake.docs.set(`allowlist/${email}`, { role })
  partner('c-aaa')
  partner('c-bbb')
  lead()
})

describe('approval', () => {
  it('changes nothing on the lead before approval, then only the partner', async () => {
    const before = structuredClone(row('crm_leads/L1'))
    const asked = await ask('c-aaa')
    expect(row('crm_leads/L1')).toEqual(before)
    await decide(asked.approvalId)
    expect(row('crm_leads/L1')).toEqual({ ...before, partner: 'c-aaa', updatedBy: 'boss@x.com' })
    expect(row(`attribution_log/${asked.id}`)).toMatchObject({ leadId: 'L1', from: '', to: 'c-aaa', reason: 'They brought him', requestedBy: 'acc@x.com', decidedBy: 'boss@x.com', status: 'approved', approvalId: asked.approvalId })
  })

  it('a rejection leaves the lead and is logged', async () => {
    const asked = await ask('c-aaa')
    await decide(asked.approvalId, 'reject')
    expect(row('crm_leads/L1').partner).toBe('')
    expect(row(`attribution_log/${asked.id}`)).toMatchObject({ status: 'rejected', decidedBy: 'boss@x.com' })
    await expect(ask('c-bbb')).resolves.toMatchObject({ approvalId: expect.any(String) })
  })

  it('only an admin decides, and a second approval changes nothing', async () => {
    const asked = await ask('c-aaa')
    for (const who of ['acc@x.com', 'mgr@x.com']) await expect(decide(asked.approvalId, 'approve', who)).rejects.toMatchObject({ code: 'failed-precondition' })
    await decide(asked.approvalId)
    row('crm_leads/L1').partner = 'c-bbb'
    await expect(decide(asked.approvalId)).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(row('crm_leads/L1').partner).toBe('c-bbb')
  })

  it('two approvals at the same moment apply once', async () => {
    const asked = await ask('c-aaa')
    const results = await Promise.allSettled([decide(asked.approvalId), decide(asked.approvalId)])
    expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
  })

  it('cannot be raised from the browser or reduced', async () => {
    fake.docs.set('attribution_log/X', { leadId: 'L1', from: '', to: 'c-aaa', status: 'requested' })
    await expect(call(crmApprovalSubmit, 'boss@x.com', { type: 'attribution', subjectId: 'X', amount: 0 })).rejects.toMatchObject({ code: 'permission-denied' })
    const asked = await ask('c-aaa')
    await expect(call(crmApprovalDecide, 'boss@x.com', { id: asked.approvalId, decision: 'reduce', amount: 1 })).rejects.toMatchObject({ code: expect.stringMatching(/failed-precondition|invalid-argument/) })
    expect(row('crm_leads/L1').partner).toBe('')
  })

  it('merging two leads does not give a company customer to a partner without approval', () => {
    expect(planMerge({ name: 'Ravi', partner: '' }, { name: 'Ravi', partner: 'c-aaa' }, 'L2').fill).not.toHaveProperty('partner')
  })
})

describe('request checks', () => {
  it.each([['', 'invalid-argument'], ['  ', 'invalid-argument'], [undefined, 'invalid-argument'], ['x'.repeat(301), 'invalid-argument']])('refuses reason %j', async (reason, code) => {
    await expect(ask('c-aaa', { reason })).rejects.toMatchObject({ code })
    expect(rows('attribution_log')).toHaveLength(0)
  })

  it.each([[undefined], [null], ['a/b'], [5]])('refuses partner %j instead of treating it as company', async partnerId => {
    lead({ partner: 'c-bbb' })
    await expect(ask(partnerId)).rejects.toMatchObject({ code: 'invalid-argument' })
  })

  it.each([['pending', { status: 'pending' }], ['rejected', { status: 'rejected' }], ['archived', { archived: true }], ['agency', { kind: 'agency' }]])('refuses a(n) %s partner', async (_label, patch) => {
    partner('c-aaa', patch)
    await expect(ask('c-aaa')).rejects.toMatchObject({ code: 'failed-precondition' })
  })

  it('refuses a change to the same owner, also when stored by name', async () => {
    await expect(ask('')).rejects.toMatchObject({ code: 'invalid-argument' })
    lead({ partner: 'C-AAA realty' })
    await expect(ask('c-aaa')).rejects.toMatchObject({ code: 'invalid-argument' })
  })

  it('refuses an unknown lead', async () => {
    await expect(ask('c-aaa', { leadId: 'nope' })).rejects.toMatchObject({ code: 'not-found' })
  })

  it('an empty partner returns the customer to the company and frees the phone', async () => {
    fake.docs.delete('crm_leads/L1')
    const { leadId } = await registerCustomer(fake.db, 'c-aaa', { name: 'Ravi', phone: KEY }, 'acc@x.com')
    const asked = await ask('', { leadId })
    await decide(asked.approvalId)
    expect(row(`crm_leads/${leadId}`).partner).toBe('')
    expect(row(`partner_keys/phone-${KEY}`).protectedUntil).toBe('')
    await expect(registerCustomer(fake.db, 'c-bbb', { name: 'Ravi', phone: KEY }, 'acc@x.com')).resolves.toMatchObject({ status: 'review', heldBy: '' })
  })
})

describe('between request and approval', () => {
  it('refuses when the lead moved, and the stale request can be rejected', async () => {
    const asked = await ask('c-aaa')
    row('crm_leads/L1').partner = 'c-bbb'
    await expect(decide(asked.approvalId)).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(row('crm_leads/L1').partner).toBe('c-bbb')
    expect(row(`approvals/${asked.approvalId}`).status).toBe('pending')
    await decide(asked.approvalId, 'reject')
    expect(row(`attribution_log/${asked.id}`).status).toBe('rejected')
  })

  it('refuses when the lead moves during the approval itself', async () => {
    const asked = await ask('c-aaa')
    fake.hooks.beforeCommit = () => { row('crm_leads/L1').partner = 'c-bbb' }
    await expect(decide(asked.approvalId)).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(row('crm_leads/L1').partner).toBe('c-bbb')
  })

  it.each([['archived', { archived: true }], ['no longer active', { status: 'rejected' }]])('refuses when the new partner is %s by then', async (_label, patch) => {
    const asked = await ask('c-aaa')
    partner('c-aaa', patch)
    await expect(decide(asked.approvalId)).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(row('crm_leads/L1').partner).toBe('')
  })

  it('allows one open request per lead, also at the same moment', async () => {
    const results = await Promise.allSettled([ask('c-aaa'), ask('c-bbb')])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.find(result => result.status === 'rejected')).toMatchObject({ reason: { code: 'already-exists' } })
    expect(rows('attribution_log')).toHaveLength(1)
    expect(rows('approvals')).toHaveLength(1)
  })

  it('a double click makes one request and one approval', async () => {
    const [first, second] = await Promise.all([ask('c-aaa'), ask('c-aaa')])
    expect(second).toMatchObject({ id: first.id, approvalId: first.approvalId })
    expect(rows('approvals')).toHaveLength(1)
  })
})

describe('suggested partner', () => {
  const registration = (id: string, patch: Row) => fake.docs.set(`partner_registrations/${id}`, { phoneKey: KEY, status: 'review', ...patch })

  it('is the earliest entry, whichever kind it is', async () => {
    registration('r1', { partnerId: 'c-bbb', at: '2026-11-20T00:00:00.000Z' })
    registration('r2', { partnerId: 'c-aaa', at: '2026-11-10T00:00:00.000Z' })
    const result = await check()
    expect(result.suggested).toMatchObject({ partnerId: 'c-aaa', day: '2026-11-10' })
    expect(result.entries.map((entry: Row) => entry.partnerId)).toEqual(['c-aaa', 'c-bbb', ''])
  })

  it('a blocked duplicate attempt is not an entry', async () => {
    registration('r1', { partnerId: 'c-bbb', status: 'duplicate', at: '2026-01-01T00:00:00.000Z' })
    expect((await check()).suggested).toMatchObject({ partnerId: '' })
  })

  it('stays with the first owner after approved changes', async () => {
    await decide((await ask('c-aaa')).approvalId)
    await decide((await ask('c-bbb')).approvalId)
    expect(await check()).toMatchObject({ current: 'c-bbb', suggested: { partnerId: '' } })
  })
})

describe('commission already booked', () => {
  it.each([['accrued', 'accrued'], ['eligible', 'accrued'], ['in-payout', 'paid'], ['paid', 'paid']])('says so for a(n) %s row', async (status, told) => {
    lead({ partner: 'c-bbb' })
    commission(status)
    const asked = await ask('c-aaa')
    expect(asked).toMatchObject({ commission: told, note: expect.stringMatching(/future commission only/) })
    expect(row(`approvals/${asked.approvalId}`).log[0].note).toMatch(/future commission only/)
  })

  it.each([['reversed', {}], ['eligible', { kind: 'clawback' }]])('has no note for a %s row %j', async (status, patch) => {
    commission(status, patch)
    await expect(check()).resolves.toMatchObject({ commission: 'none', note: '' })
  })

  it('still warns the approver when the reason is as long as allowed', async () => {
    lead({ partner: 'c-bbb' })
    commission('paid')
    const asked = await ask('c-aaa', { reason: 'r'.repeat(300) })
    expect(row(`approvals/${asked.approvalId}`).log[0].note).toMatch(/future commission only/)
  })

  it('leaves the existing row with the old partner and pays the next booking to the new one', async () => {
    lead({ partner: 'c-bbb' })
    commission('accrued')
    await decide((await ask('c-aaa')).approvalId)
    await syncBookingCommission(fake.db, 'B1')
    expect(row('crm_commissions/C-B1')).toMatchObject({ partnerId: 'c-bbb', accruedPaise: 2_000_000 })
    fake.docs.set('crm_deals/D2', { leadId: 'L1' })
    fake.docs.set('crm_bookings/B2', { dealId: 'D2', status: 'confirmed', projectId: 'regal', agreedValuePaise: 50_000_000 })
    await syncBookingCommission(fake.db, 'B2')
    expect(row('crm_commissions/C-B2')).toMatchObject({ partnerId: 'c-aaa', accruedPaise: 1_000_000 })
  })
})

describe('a partner typed straight onto the lead', () => {
  const type = async (value: string) => {
    const before = structuredClone(row('crm_leads/L1'))
    Object.assign(row('crm_leads/L1'), { partner: value, updatedBy: 'exe@x.com' })
    await recordLeadPartner(fake.db, 'L1', before, row('crm_leads/L1'))
  }
  const accrue = async () => {
    fake.docs.set('crm_deals/D1', { leadId: 'L1' })
    fake.docs.set('crm_bookings/B1', { dealId: 'D1', status: 'confirmed', projectId: 'regal', agreedValuePaise: 100_000_000 })
    await syncBookingCommission(fake.db, 'B1')
  }

  it('does not redirect the commission of a lead that had another partner', async () => {
    lead({ partner: 'c-bbb' })
    await type('c-aaa')
    await accrue()
    expect(row('crm_commissions/C-B1').partnerId).toBe('c-bbb')
    expect(rows('notifications')).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'partner_mismatch', toEmail: 'boss@x.com' })]))
  })

  it('does not undo an approved return to the company', async () => {
    lead({ partner: 'c-bbb' })
    await decide((await ask('')).approvalId)
    await type('c-bbb')
    await accrue()
    expect(fake.docs.has('crm_commissions/C-B1')).toBe(false)
    expect((await check()).current).toBe('')
  })

  it('clearing the field does not take the commission away', async () => {
    lead({ partner: 'c-bbb' })
    await type('')
    await accrue()
    expect(row('crm_commissions/C-B1').partnerId).toBe('c-bbb')
  })
})
