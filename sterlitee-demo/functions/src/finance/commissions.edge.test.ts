import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from '../collection.testutil'

const handlers: Record<string, (e: unknown) => Promise<void>> = {}
vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('../collection.testutil')).firestoreMock)
vi.mock('firebase-admin/storage', async () => (await import('../collection.testutil')).storageMock)
vi.mock('../hr/pdf', () => ({ renderLetter: async () => new Uint8Array([1]) }))
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentWritten: (path: string, h: (e: unknown) => Promise<void>) => (handlers[path] = h), onDocumentUpdated: (_p: string, h: unknown) => h }))

const { syncBookingCommission } = await import('./commissions')
const payouts = await import('./commissionPayouts')
const { crmApprovalDecide } = await import('../crmApprovals')
type Fn = (r: unknown) => Promise<any>
const call = (fn: unknown, email: string, data: unknown) => (fn as Fn)({ auth: { token: { email, email_verified: true } }, data })
const row = (path: string) => fake.docs.get(path) as Record<string, any>
const db = fake.db
const sync = () => syncBookingCommission(db, 'B-D1')
const booking = (patch: Record<string, unknown> = {}) => fake.docs.set('crm_bookings/B-D1', { ...(row('crm_bookings/B-D1') ?? {}), ...patch })
const commissions = () => [...fake.docs.keys()].filter(k => k.startsWith('crm_commissions/')).sort()
const main = () => row('crm_commissions/C-B-D1')
const markPaid = () => fake.docs.set('crm_commissions/C-B-D1', { ...main(), status: 'paid', payoutId: 'P1' })
const makeEligible = async () => {
  booking({ ats: { status: 'Signed' }, kycComplete: true })
  fake.docs.set('crm_commissions/C-B-D1', { ...main(), invoiceReceivedOn: '2026-12-01' })
  await sync()
}

beforeEach(() => {
  fake.reset()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-20T05:00:00Z'))
  fake.docs.set('allowlist/acc@x.com', { role: 'accounts' })
  fake.docs.set('allowlist/adm@x.com', { role: 'admin' })
  fake.docs.set('crm_deals/D1', { leadId: 'L1' })
  fake.docs.set('crm_leads/L1', { partner: 'cp1' })
  fake.docs.set('crm_bookings/B-D1', { dealId: 'D1', status: 'confirmed', bookedOn: '2026-11-01', agreedValuePaise: 10000000, projectId: 'regal', unitId: 'U1', ats: { status: 'Not started' }, kycComplete: false })
  fake.docs.set('shared_documents/crm_settings', { doc: { finance: { tax: { homeState: 'Telangana' } }, commission: { rules: [{ id: 'r1', partnerId: '*', projectId: '*', kind: 'percent', rateBp: 200 }], clawback: { enabled: true, mode: 'percent', rateBp: 5000 } } } })
})

describe('commission accrual: partner resolution', () => {
  it('no row for a booking with no deal, a missing deal, a deal without a lead, or a blank partner', async () => {
    booking({ dealId: undefined })
    await sync()
    booking({ dealId: 'D404' })
    await sync()
    fake.docs.set('crm_deals/D1', {})
    booking({ dealId: 'D1' })
    await sync()
    fake.docs.set('crm_deals/D1', { leadId: 'L404' })
    await sync()
    fake.docs.set('crm_deals/D1', { leadId: 'L1' })
    fake.docs.set('crm_leads/L1', { partner: '   ' })
    await sync()
    fake.docs.set('crm_leads/L1', { partner: 42 })
    await sync()
    expect(commissions()).toEqual([])
  })
  it('no row for a missing booking, a draft status, or a cancelled booking that never accrued', async () => {
    await syncBookingCommission(db, 'B-404')
    booking({ status: 'draft' })
    await sync()
    booking({ status: 'cancelled' })
    await sync()
    expect(commissions()).toEqual([])
  })
  it('no row when no rule matches the partner', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { commission: { rules: [{ id: 'r9', partnerId: 'someone-else', projectId: '*', kind: 'percent', rateBp: 200 }] } } })
    await sync()
    expect(commissions()).toEqual([])
  })
  it('keeps the first partner and rule even if the lead or the rules change later', async () => {
    await sync()
    fake.docs.set('crm_leads/L1', { partner: 'cp2' })
    fake.docs.set('shared_documents/crm_settings', { doc: { commission: { rules: [{ id: 'r2', partnerId: '*', projectId: '*', kind: 'percent', rateBp: 900 }] } } })
    await sync()
    expect(main()).toMatchObject({ partnerId: 'cp1', accruedPaise: 200000 })
    expect(main().ruleSnapshot.id).toBe('r1')
  })
  it('the booking trigger ignores a delete; the receipt trigger ignores a receipt with no booking', async () => {
    await handlers['crm_bookings/{bookingId}']({ params: { bookingId: 'B-D1' }, data: { after: { exists: false } } })
    await handlers['crm_receipts/{receiptId}']({ params: { receiptId: 'R1' }, data: { after: { data: () => ({}) }, before: { data: () => undefined } } })
    await handlers['crm_receipts/{receiptId}']({ params: { receiptId: 'R1' }, data: { after: { data: () => undefined }, before: { data: () => ({ bookingId: 7 }) } } })
    expect(commissions()).toEqual([])
  })
  it('a deleted receipt still re-syncs its booking (before data)', async () => {
    await handlers['crm_receipts/{receiptId}']({ params: { receiptId: 'R1' }, data: { after: { data: () => undefined }, before: { data: () => ({ bookingId: 'B-D1' }) } } })
    expect(main()).toBeTruthy()
  })
})

describe('commission accrual: idempotence', () => {
  it('re-running after an adjustment and an eligibility change writes nothing new', async () => {
    await sync()
    markPaid()
    booking({ agreedValuePaise: 12000000, ats: { status: 'Signed' }, kycComplete: true })
    await sync()
    const snapshot = commissions().map(k => structuredClone(row(k)))
    for (let i = 0; i < 3; i++) await sync()
    expect(commissions().map(k => row(k))).toEqual(snapshot)
    expect(commissions()).toEqual(['crm_commissions/C-B-D1', 'crm_commissions/C-B-D1-A1'])
  })
  it('two concurrent first syncs create one accrual', async () => {
    await Promise.all([sync(), sync()])
    expect(commissions()).toEqual(['crm_commissions/C-B-D1'])
    expect(main().accruedPaise).toBe(200000)
  })
})

describe('commission accrual: value changes', () => {
  it('before payout the entry follows every change, down as well as up', async () => {
    await sync()
    booking({ agreedValuePaise: 9000000 })
    await sync()
    expect(main()).toMatchObject({ accruedPaise: 180000, basePaise: 9000000 })
    expect(commissions()).toHaveLength(1)
  })
  it('while the entry is locked in a payout (not yet paid) a change becomes an adjustment', async () => {
    await sync()
    fake.docs.set('crm_commissions/C-B-D1', { ...main(), status: 'in-payout', payoutId: 'P1' })
    booking({ agreedValuePaise: 11000000 })
    await sync()
    expect(main().accruedPaise).toBe(200000)
    expect(row('crm_commissions/C-B-D1-A1')).toMatchObject({ kind: 'adjustment', accruedPaise: 20000 })
  })
  it('after payout a decrease writes a negative adjustment; a second change writes A2 with the remaining delta', async () => {
    await sync()
    markPaid()
    booking({ agreedValuePaise: 9000000 })
    await sync()
    expect(row('crm_commissions/C-B-D1-A1')).toMatchObject({ kind: 'adjustment', accruedPaise: -20000, partnerId: 'cp1' })
    booking({ agreedValuePaise: 10000000 })
    await sync()
    expect(row('crm_commissions/C-B-D1-A2')).toMatchObject({ kind: 'adjustment', accruedPaise: 20000 })
    const total = commissions().reduce((s, k) => s + row(k).accruedPaise, 0)
    expect(total).toBe(200000)
  })
  it('an open adjustment follows the eligibility of the booking', async () => {
    await sync()
    markPaid()
    booking({ agreedValuePaise: 11000000 })
    await sync()
    expect(row('crm_commissions/C-B-D1-A1').status).toBe('accrued')
    fake.docs.set('crm_commissions/C-B-D1', { ...main(), invoiceReceivedOn: '2026-12-01' })
    booking({ ats: { status: 'Signed' }, kycComplete: true })
    await sync()
    expect(row('crm_commissions/C-B-D1-A1')).toMatchObject({ status: 'eligible', eligibility: { missing: [] } })
    expect(main().status).toBe('paid')
  })
})

describe('commission eligibility: each condition missing on its own', () => {
  const cases: [string, Record<string, unknown>, boolean, string][] = [
    ['agreement not signed', { ats: { status: 'Drafted' }, kycComplete: true }, true, 'agreementSigned'],
    ['KYC not valid', { ats: { status: 'Signed' }, kycComplete: false }, true, 'kycValid'],
    ['KYC truthy but not true', { ats: { status: 'Signed' }, kycComplete: 'yes' }, true, 'kycValid'],
    ['no partner invoice', { ats: { status: 'Signed' }, kycComplete: true }, false, 'invoiceReceived'],
    ['no agreement status at all', { ats: undefined, kycComplete: true }, true, 'agreementSigned'],
  ]
  for (const [name, patch, invoice, missing] of cases) {
    it(`stays accrued when only: ${name}`, async () => {
      await sync()
      booking(patch)
      if (invoice) fake.docs.set('crm_commissions/C-B-D1', { ...main(), invoiceReceivedOn: '2026-12-01' })
      await sync()
      expect(main().status).toBe('accrued')
      expect(main().eligibility.missing).toEqual([missing])
    })
  }
  it('becomes eligible with all three', async () => {
    await sync()
    await makeEligible()
    expect(main()).toMatchObject({ status: 'eligible', eligibility: { missing: [] } })
  })
  it('follows the admin\'s agreement-status list: signed = its last active step', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { ...row('shared_documents/crm_settings').doc, lists: { agreementStatuses: [{ id: 'Not started', label: 'Not started', active: true }, { id: 'Drafted', label: 'Drafted', active: true }, { id: 'Signed', label: 'Signed', active: false }, { id: 'c-executed', label: 'Executed', active: true }] } } })
    await sync()
    await makeEligible()
    expect(main().status).toBe('accrued')
    booking({ ats: { status: 'c-executed' } })
    await sync()
    expect(main().status).toBe('eligible')
  })
  it('a paid entry never drops back to accrued when a condition goes away', async () => {
    await sync()
    await makeEligible()
    markPaid()
    booking({ kycComplete: false })
    await sync()
    expect(main().status).toBe('paid')
  })
})

describe('commission cancel and clawback', () => {
  it('cancel before payout reverses the accrual and any open adjustment; clawback marker is 0 and written once', async () => {
    await sync()
    booking({ status: 'cancelled' })
    for (let i = 0; i < 3; i++) await sync()
    expect(main().status).toBe('reversed')
    expect(row('crm_commissions/C-B-D1-CB')).toMatchObject({ accruedPaise: 0, status: 'reversed' })
    expect(commissions()).toHaveLength(2)
  })
  it('cancel after payout: clawback per policy, written once even if the value changes after the cancel', async () => {
    await sync()
    markPaid()
    booking({ status: 'cancelled' })
    await sync()
    const first = structuredClone(row('crm_commissions/C-B-D1-CB'))
    booking({ agreedValuePaise: 1 })
    await sync(); await sync()
    expect(row('crm_commissions/C-B-D1-CB')).toEqual(first)
    expect(first).toMatchObject({ kind: 'clawback', accruedPaise: 100000, status: 'eligible' })
    expect(commissions()).toHaveLength(2)
  })
  it('cancel after payout with a paid adjustment claws back on the paid total', async () => {
    await sync()
    markPaid()
    booking({ agreedValuePaise: 12000000 })
    await sync()
    fake.docs.set('crm_commissions/C-B-D1-A1', { ...row('crm_commissions/C-B-D1-A1'), status: 'paid', payoutId: 'P2' })
    booking({ status: 'cancelled' })
    await sync()
    expect(row('crm_commissions/C-B-D1-CB').accruedPaise).toBe(120000)
  })
  it('cancel after payout with an open (unpaid) adjustment reverses it and claws back only the paid part', async () => {
    await sync()
    markPaid()
    booking({ agreedValuePaise: 12000000 })
    await sync()
    booking({ status: 'cancelled' })
    await sync()
    expect(row('crm_commissions/C-B-D1-A1').status).toBe('reversed')
    expect(row('crm_commissions/C-B-D1-CB').accruedPaise).toBe(100000)
  })
  it('clawback disabled: no money clawed back, marker still written once', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { commission: { rules: [{ id: 'r1', partnerId: '*', projectId: '*', kind: 'percent', rateBp: 200 }], clawback: { enabled: false } } } })
    await sync()
    markPaid()
    booking({ status: 'cancelled' })
    await sync(); await sync()
    expect(row('crm_commissions/C-B-D1-CB')).toMatchObject({ accruedPaise: 0, status: 'reversed' })
  })
  // FINDING: an entry locked in a payout (status 'in-payout') is neither reversed nor counted as paid on cancel,
  // so the clawback is computed as 0; when the payout is then recorded the partner is paid for a cancelled booking.
  it('cancel while the commission is in a payout still ends with the paid amount clawed back', async () => {
    await sync()
    await makeEligible()
    const out = await call(payouts.commissionPayoutRequest, 'acc@x.com', { partnerId: 'cp1' })
    expect(main().status).toBe('in-payout')
    booking({ status: 'cancelled' })
    await sync()
    for (let step = 0; step < 2; step++) await call(crmApprovalDecide, 'adm@x.com', { id: out.approvalId, decision: 'approve' })
    await call(payouts.commissionPayoutRecord, 'acc@x.com', { payoutId: out.id, mode: 'NEFT', paidOn: '2026-12-20' })
    await sync()
    expect(main().status).toBe('paid')
    expect(row('crm_commissions/C-B-D1-CB')).toMatchObject({ accruedPaise: 100000, status: 'eligible' })
  })
})
