import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from '../collection.testutil'

vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('../collection.testutil')).firestoreMock)
vi.mock('firebase-admin/storage', async () => (await import('../collection.testutil')).storageMock)
vi.mock('../hr/pdf', () => ({ renderLetter: async () => new Uint8Array([1, 2, 3]) }))
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentWritten: (_p: string, h: unknown) => h, onDocumentUpdated: (_p: string, h: unknown) => h }))
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_o: unknown, h: unknown) => h }))

const { forPartner, partnerRegister, registerCustomer } = await import('./registrations')
const { attributionCheck, attributionRequest } = await import('./attribution')
const { commissionDispute } = await import('./disputes')
const { partnerSave, partnerTaxCheck } = await import('./partners')
const { commissionPayoutRequest, commissionPayoutRecord } = await import('../finance/commissionPayouts')
const { syncBookingCommission } = await import('../finance/commissions')
const { crmApprovalDecide } = await import('../crmApprovals')

type Fn = (r: unknown) => Promise<any>
const call = (fn: unknown, email: string, data: unknown) => (fn as Fn)({ auth: { token: { email, email_verified: true } }, data })
const row = (path: string) => fake.docs.get(path) as Record<string, any>
const all = (name: string) => [...fake.docs].filter(([path]) => path.startsWith(`${name}/`)).map(([, value]) => value)
const db = fake.db
const NOW = new Date('2026-12-22T05:00:00Z')
const later = (days: number) => new Date(NOW.getTime() + days * 86_400_000)
const customer = { name: 'Ravi', phone: '+91 98765 00001' }
const partner = (id: string, patch = {}) => fake.docs.set(`crm_partners/${id}`, { kind: 'cp', name: `${id} Realty`, status: 'active', archived: false, listItemId: id, version: 1, pan: '', gstin: '', ...patch })
const settings = (partners = {}) => fake.docs.set('shared_documents/crm_settings', { doc: { partners, finance: { tax: { homeState: 'Telangana' } } } })

beforeEach(() => {
  fake.reset()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  fake.docs.set('allowlist/acc@x.com', { role: 'accounts' })
  fake.docs.set('allowlist/adm@x.com', { role: 'admin' })
  fake.docs.set('allowlist/exe@x.com', { role: 'executive' })
  settings()
  partner('c-aaa')
  partner('c-bbb')
})

describe('customer registration', () => {
  it('creates a protected lead on server time and tells a second partner only the date', async () => {
    const first = await registerCustomer(db, 'c-aaa', { ...customer, at: '2000-01-01' }, 'acc@x.com')
    expect(first).toMatchObject({ status: 'registered', registeredOn: '2026-12-22', protectedUntil: later(60).toISOString() })
    expect(row(`crm_leads/${first.leadId}`)).toMatchObject({ partner: 'c-aaa', phoneKey: '9876500001', firstSource: 'Channel Partner', firstSourceAt: NOW.toISOString(), exec: '' })
    const second = await registerCustomer(db, 'c-bbb', { name: 'Someone', phone: '9876500001' }, 'acc@x.com', later(3))
    expect(second).toMatchObject({ status: 'duplicate', heldBy: 'c-aaa', leadId: first.leadId })
    expect(forPartner(second)).toEqual({ status: 'already-registered', registeredOn: '2026-12-22' })
    expect(all('crm_leads')).toHaveLength(1)
  })

  it('lets exactly one of two simultaneous registrations win, also without protection', async () => {
    for (const protectionDays of [60, 0]) {
      fake.reset()
      settings({ protectionDays })
      partner('c-aaa')
      partner('c-bbb')
      const results = await Promise.all(['c-aaa', 'c-bbb'].map(id => registerCustomer(db, id, customer, 'acc@x.com')))
      expect(results.filter(result => result.status === 'registered')).toHaveLength(1)
      expect(all('crm_leads')).toHaveLength(1)
    }
  })

  it('never hands over an existing lead, company or expired', async () => {
    fake.docs.set('crm_leads/L1', { phoneKey: '9876500001', name: 'Ravi', firstSourceAt: '2026-01-05T04:00:00Z', partner: '' })
    await expect(registerCustomer(db, 'c-aaa', customer, 'acc@x.com')).resolves.toMatchObject({ status: 'review', registeredOn: '2026-01-05', protectedUntil: '', leadId: 'L1' })
    expect(row('crm_leads/L1').partner).toBe('')
    row('crm_leads/L1').partner = 'c-bbb'
    await expect(registerCustomer(db, 'c-aaa', customer, 'acc@x.com')).resolves.toMatchObject({ status: 'review', heldBy: 'c-bbb' })
    await expect(registerCustomer(db, 'c-bbb', customer, 'acc@x.com')).resolves.toMatchObject({ status: 'registered', leadId: 'L1' })
    await expect(registerCustomer(db, 'c-aaa', customer, 'acc@x.com', later(61))).resolves.toMatchObject({ status: 'review' })
    expect(row('crm_leads/L1').partner).toBe('c-bbb')
  })

  it('ignores an archived lead and refuses bad input, a pending partner and other roles', async () => {
    fake.docs.set('crm_leads/L1', { phoneKey: '9876500001', archived: true })
    await expect(call(partnerRegister, 'acc@x.com', { partnerId: 'c-aaa', ...customer })).resolves.toMatchObject({ status: 'registered' })
    partner('c-new', { status: 'pending' })
    await expect(call(partnerRegister, 'acc@x.com', { partnerId: 'c-new', ...customer })).rejects.toMatchObject({ code: 'failed-precondition' })
    await expect(call(partnerRegister, 'acc@x.com', { partnerId: 'c-aaa', name: 'x', phone: '123' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call(partnerRegister, 'exe@x.com', { partnerId: 'c-aaa', ...customer })).rejects.toMatchObject({ code: 'permission-denied' })
  })
})

describe('attribution change', () => {
  const lead = () => fake.docs.set('crm_leads/L1', { name: 'Ravi', phoneKey: '9876500001', partner: '', source: 'Website', firstSource: 'Website', firstSourceAt: '2026-12-01T04:00:00Z' })
  const booked = (status: string) => {
    fake.docs.set('crm_deals/D1', { leadId: 'L1' })
    fake.docs.set('crm_bookings/B-D1', { dealId: 'D1' })
    fake.docs.set('crm_commissions/C-B-D1', { bookingId: 'B-D1', partnerId: 'c-bbb', kind: 'accrual', status })
  }

  it('suggests the earliest entry and changes only the partner, after approval', async () => {
    lead()
    await registerCustomer(db, 'c-aaa', customer, 'acc@x.com')
    await expect(call(attributionCheck, 'acc@x.com', { leadId: 'L1' })).resolves.toMatchObject({ current: '', suggested: { partnerId: '', source: 'Website' }, commission: 'none', note: '' })
    const asked = await call(attributionRequest, 'acc@x.com', { leadId: 'L1', partnerId: 'c-aaa', reason: 'Walked in with them' })
    expect(row('crm_leads/L1').partner).toBe('')
    await call(crmApprovalDecide, 'adm@x.com', { id: asked.approvalId, decision: 'approve' })
    expect(row('crm_leads/L1')).toMatchObject({ partner: 'c-aaa', firstSource: 'Website', firstSourceAt: '2026-12-01T04:00:00Z' })
    expect(row(`attribution_log/${asked.id}`)).toMatchObject({ from: '', to: 'c-aaa', reason: 'Walked in with them', requestedBy: 'acc@x.com', decidedBy: 'adm@x.com', status: 'approved' })
    await expect(registerCustomer(db, 'c-bbb', customer, 'acc@x.com')).resolves.toMatchObject({ status: 'duplicate', heldBy: 'c-aaa' })
  })

  it('says when commission is already booked or paid', async () => {
    lead()
    booked('accrued')
    await expect(call(attributionRequest, 'acc@x.com', { leadId: 'L1', partnerId: 'c-aaa', reason: 'r' })).resolves.toMatchObject({ commission: 'accrued', note: expect.stringContaining('future commission only') })
    booked('paid')
    await expect(call(attributionCheck, 'acc@x.com', { leadId: 'L1' })).resolves.toMatchObject({ commission: 'paid' })
    expect(row('crm_commissions/C-B-D1').partnerId).toBe('c-bbb')
  })

  it('keeps one open request and refuses a stale or pointless one', async () => {
    lead()
    const data = { leadId: 'L1', partnerId: 'c-aaa', reason: 'r' }
    const first = await call(attributionRequest, 'acc@x.com', data)
    await expect(call(attributionRequest, 'acc@x.com', data)).resolves.toMatchObject({ id: first.id, approvalId: first.approvalId })
    await expect(call(attributionRequest, 'acc@x.com', { ...data, partnerId: 'c-bbb' })).rejects.toMatchObject({ code: 'already-exists' })
    await expect(call(attributionRequest, 'acc@x.com', { ...data, partnerId: '' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call(attributionRequest, 'acc@x.com', { ...data, reason: ' ' })).rejects.toMatchObject({ code: 'invalid-argument' })
    row('crm_leads/L1').partner = 'c-bbb'
    await expect(call(crmApprovalDecide, 'adm@x.com', { id: first.approvalId, decision: 'approve' })).rejects.toMatchObject({ code: 'failed-precondition' })
    await call(crmApprovalDecide, 'adm@x.com', { id: first.approvalId, decision: 'reject' })
    expect(row(`attribution_log/${first.id}`).status).toBe('rejected')
  })
})

describe('dispute freeze', () => {
  const entry = (id: string, patch = {}) => fake.docs.set(`crm_commissions/${id}`, { bookingId: id.slice(2), partnerId: 'c-aaa', entityId: 'E1', projectId: 'regal', kind: 'accrual', accruedPaise: 1000000, ruleSnapshot: { rateBp: 200 }, status: 'eligible', payoutId: '', fy: '2026-27', accruedOn: '2026-11-01', archived: false, ...patch })
  const freeze = (bookingId: string, disputed = true) => call(commissionDispute, 'acc@x.com', { bookingId, disputed, reason: 'Two partners claim it' })
  const request = () => call(commissionPayoutRequest, 'acc@x.com', { partnerId: 'c-aaa' })

  it('keeps disputed rows out of a payout without touching amount or rate', async () => {
    entry('C-B1')
    await freeze('B1')
    expect(row('crm_commissions/C-B1')).toMatchObject({ disputed: true, disputedBy: 'acc@x.com', accruedPaise: 1000000, ruleSnapshot: { rateBp: 200 }, status: 'eligible' })
    await expect(request()).rejects.toMatchObject({ code: 'failed-precondition' })
    await freeze('B1', false)
    expect(row('crm_commissions/C-B1').disputeHistory).toHaveLength(2)
    await expect(request()).resolves.toMatchObject({ grossPaise: 1000000 })
  })

  it('wins a race with a payout request', async () => {
    entry('C-B1')
    const [, payout] = await Promise.allSettled([freeze('B1'), request()])
    expect(payout.status).toBe('rejected')
    expect(row('crm_commissions/C-B1')).toMatchObject({ status: 'eligible', payoutId: '' })
  })

  it('blocks payment of an approved payout holding a disputed row', async () => {
    entry('C-B1')
    const payout = await request()
    for (let step = 0; step < 2; step++) await call(crmApprovalDecide, 'adm@x.com', { id: payout.approvalId, decision: 'approve' })
    await expect(freeze('B1')).resolves.toMatchObject({ payoutIds: [payout.id] })
    const record = () => call(commissionPayoutRecord, 'acc@x.com', { payoutId: payout.id, paidOn: '2026-12-22', mode: 'NEFT' })
    await expect(record()).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(row('crm_commissions/C-B1').status).toBe('in-payout')
    await freeze('B1', false)
    await expect(record()).resolves.toMatchObject({ id: payout.id })
  })

  it('freezes an adjustment added after the dispute', async () => {
    settings()
    fake.docs.set('crm_bookings/B1', { status: 'confirmed', agreedValuePaise: 200000000, projectId: 'regal' })
    entry('C-B1', { status: 'paid', ruleSnapshot: { id: 'r', kind: 'percent', basis: 'agreement', rateBp: 200 } })
    await freeze('B1')
    await syncBookingCommission(db, 'B1')
    expect(row('crm_commissions/C-B1-A1')).toMatchObject({ disputed: true, accruedPaise: 3000000 })
  })
})

describe('tax ids', () => {
  it('records a change on an active partner and shows the payout profile beside it', async () => {
    fake.docs.set('crm_commission_partners/c-aaa', { pan: 'ZZZZZ9999Z', gstin: '' })
    await call(partnerSave, 'acc@x.com', { id: 'c-aaa', version: 1, kind: 'cp', name: 'c-aaa Realty', pan: 'ABCDE1234F' })
    expect(row('crm_partners/c-aaa').taxHistory).toMatchObject([{ field: 'pan', old: '', new: 'ABCDE1234F', by: 'acc@x.com', at: NOW.toISOString() }])
    expect(row('crm_partners/c-aaa').status).toBe('active')
    expect(row('crm_commission_partners/c-aaa').pan).toBe('ZZZZZ9999Z')
    await expect(call(partnerTaxCheck, 'acc@x.com', { id: 'c-aaa' })).resolves.toEqual({ registry: { pan: 'ABCDE1234F', gstin: '' }, commission: { pan: 'ZZZZZ9999Z', gstin: '' }, mismatch: ['pan'] })
  })
})

describe('commission by track', () => {
  const book = (basis: string) => {
    fake.docs.set('crm_bookings/B1', { status: 'confirmed', dealId: 'D1', agreedValuePaise: 100_000_000, projectId: 'regal' })
    fake.docs.set('crm_deals/D1', { leadId: 'L1' })
    fake.docs.set('crm_leads/L1', { partner: 'c-aaa' })
    fake.docs.set('shared_documents/crm_settings', { doc: { commission: { rules: [{ id: 'r', kind: 'percent', basis, rateBp: 100, atsRateBp: 300, atbRateBp: 200 }] } } })
  }

  it('splits the agreed value by the payment schedule, leaving out charges and design changes', async () => {
    book('agreement')
    for (const [id, track, amount, extra] of [['a', 'ats', 6000, {}], ['b', 'atb', 4000, {}], ['c', 'atb', 9000, { kind: 'charge' }], ['d', 'atb', 9000, { designChangeId: 'x' }]] as const) fake.docs.set(`crm_payments/${id}`, { bookingId: 'B1', track, amount, ...extra })
    await syncBookingCommission(db, 'B1')
    expect(row('crm_commissions/C-B1').accruedPaise).toBe(1_800_000 + 800_000)
  })

  it('uses what was received on each track for a receipts rule', async () => {
    book('receipts')
    fake.docs.set('crm_receipts/R1', { bookingId: 'B1', status: 'active', amountPaise: 1_000_000, trackSplit: { ats: 500_000, atb: 300_000, none: 200_000 } })
    await syncBookingCommission(db, 'B1')
    expect(row('crm_commissions/C-B1').accruedPaise).toBe(15_000 + 6_000 + 2_000)
  })
})

describe('approval turned off while a partner waits', () => {
  it('closes the open request when the save activates the partner', async () => {
    const saved = await call(partnerSave, 'acc@x.com', { kind: 'cp', name: 'Waiting Homes' })
    settings({ approvalRequired: false })
    fake.docs.get('shared_documents/crm_settings')!.doc.lists = { channelPartners: [{ id: saved.id, label: 'Waiting Homes', active: false }] }
    await call(partnerSave, 'acc@x.com', { id: saved.id, version: 1, kind: 'cp', name: 'Waiting Homes' })
    expect(row(`crm_partners/${saved.id}`).status).toBe('active')
    expect(all('approvals')).toMatchObject([{ status: 'approved', approverRoles: [], log: [{ action: 'submit' }, { action: 'auto-approve', by: 'acc@x.com' }] }])
  })
})
