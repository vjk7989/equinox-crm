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

const m = await import('./commissionPayouts')
const { crmApprovalDecide } = await import('../crmApprovals')
type Fn = (r: unknown) => Promise<any>
const call = (fn: unknown, email: string, data: unknown) => (fn as Fn)({ auth: { token: { email, email_verified: true } }, data })
const row = (path: string) => fake.docs.get(path) as Record<string, any>
const entry = (id: string, patch: Record<string, unknown> = {}) => fake.docs.set(`crm_commissions/${id}`, { bookingId: id, partnerId: 'cp1', entityId: 'E1', projectId: 'regal', kind: 'accrual', accruedPaise: 1000000, status: 'eligible', payoutId: '', fy: '2026-27', accruedOn: '2026-11-01', archived: false, ...patch })
// two steps: manager, then accounts (admin overrides each)
const approve = async (approvalId: string) => { for (let step = 0; step < 2; step++) await call(crmApprovalDecide, 'adm@x.com', { id: approvalId, decision: 'approve' }) }

beforeEach(() => {
  fake.reset()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-20T05:00:00Z'))
  fake.docs.set('allowlist/acc@x.com', { role: 'accounts' })
  fake.docs.set('allowlist/adm@x.com', { role: 'admin' })
  fake.docs.set('allowlist/exe@x.com', { role: 'executive' })
  fake.docs.set('shared_documents/crm_settings', { doc: { finance: { tax: { homeState: 'Telangana' } } } })
})

describe('commission payouts', () => {
  it('locks eligible entries, nets clawback, deducts TDS 194H and starts a commission-payout approval', async () => {
    entry('B1', { accruedPaise: 3000000 }); entry('B2', { accruedPaise: 1000000 })
    entry('B3-CB', { kind: 'clawback', accruedPaise: 200000, appliedPaise: 0 })
    const out = await call(m.commissionPayoutRequest, 'acc@x.com', { partnerId: 'cp1' })
    expect(out).toMatchObject({ grossPaise: 4000000, clawbackAppliedPaise: 200000, tdsPaise: 76000, gstPaise: 0, netPaise: 3724000 })
    expect(row(`approvals/${out.approvalId}`)).toMatchObject({ type: 'commission-payout', subjectId: out.id, amount: 3724000 })
    expect(['B1', 'B2', 'B3-CB'].map(id => row(`crm_commissions/${id}`).status)).toEqual(['in-payout', 'in-payout', 'in-payout'])
    await expect(call(m.commissionPayoutRequest, 'acc@x.com', { partnerId: 'cp1' })).rejects.toThrow('Nothing is payable')
  })
  it('adds GST when the partner has a GSTIN, igst when the state differs', async () => {
    await call(m.commissionPartnerSave, 'acc@x.com', { partnerId: 'cp1', name: 'Acme CP', gstin: '29ABCDE1234F1Z5', state: 'Karnataka', pan: 'ABCDE1234F' })
    entry('B1')
    const out = await call(m.commissionPayoutRequest, 'acc@x.com', { partnerId: 'cp1' })
    expect(row(`crm_commission_payouts/${out.id}`).gst).toMatchObject({ igst: 180000, cgst: 0, total: 180000 })
    expect(out.netPaise).toBe(1000000 + 180000)
  })
  it('carries clawback bigger than the payable and releases it on cancel', async () => {
    entry('B1', { accruedPaise: 100000 })
    entry('B9-CB', { kind: 'clawback', accruedPaise: 300000, appliedPaise: 0 })
    const out = await call(m.commissionPayoutRequest, 'acc@x.com', { partnerId: 'cp1' })
    expect(out.netPaise).toBe(0)
    expect(row('crm_commissions/B9-CB')).toMatchObject({ appliedPaise: 100000, status: 'eligible' })
    await call(m.commissionPayoutCancel, 'acc@x.com', { payoutId: out.id })
    expect(row('crm_commissions/B9-CB').appliedPaise).toBe(0)
    expect(row('crm_commissions/B1')).toMatchObject({ status: 'eligible', payoutId: '' })
    expect(row(`crm_commission_payouts/${out.id}`).status).toBe('cancelled')
  })
  it('records only after approval, numbers the payout and marks entries paid; once', async () => {
    entry('B1')
    const out = await call(m.commissionPayoutRequest, 'acc@x.com', { partnerId: 'cp1' })
    const pay = { payoutId: out.id, mode: 'NEFT', reference: 'UTR1', paidOn: '2026-12-20' }
    await expect(call(m.commissionPayoutRecord, 'acc@x.com', pay)).rejects.toThrow('not approved')
    await approve(out.approvalId)
    const done = await call(m.commissionPayoutRecord, 'acc@x.com', pay)
    expect(done.number).toMatch(/COMMISSION/i)
    expect(row('crm_commissions/B1').status).toBe('paid')
    expect(row(`crm_commission_payouts/${out.id}`)).toMatchObject({ status: 'paid', reconciled: false })
    await expect(call(m.commissionPayoutRecord, 'acc@x.com', pay)).rejects.toThrow('Already recorded')
    await expect(call(m.commissionPayoutCancel, 'acc@x.com', { payoutId: out.id })).rejects.toThrow('not paid')
  })
  it('needs the commission role', async () => {
    entry('B1')
    await expect(call(m.commissionPayoutRequest, 'exe@x.com', { partnerId: 'cp1' })).rejects.toThrow('Not permitted')
  })
  it('records the partner invoice, which makes a signed, KYC-valid commission eligible', async () => {
    fake.docs.set('crm_deals/D1', { leadId: 'L1' })
    fake.docs.set('crm_leads/L1', { partner: 'cp1' })
    fake.docs.set('crm_bookings/B-D1', { dealId: 'D1', status: 'confirmed', bookedOn: '2026-11-01', agreedValuePaise: 10000000, projectId: 'regal', ats: { status: 'Signed' }, kycComplete: true })
    entry('B-D1', { status: 'accrued', kind: 'accrual', ruleSnapshot: { id: 'r', kind: 'percent', basis: 'agreement', rateBp: 200, partnerId: '*', projectId: '*', active: true } })
    fake.docs.set('crm_commissions/C-B-D1', { ...row('crm_commissions/B-D1'), bookingId: 'B-D1', basePaise: 10000000, accruedPaise: 200000 })
    await call(m.commissionInvoiceRecord, 'acc@x.com', { bookingId: 'B-D1', invoiceNo: 'INV-1', invoiceOn: '2026-12-01' })
    expect(row('crm_commissions/C-B-D1')).toMatchObject({ status: 'eligible', invoiceNo: 'INV-1' })
  })
  it('statement shows accruals, clawback, payouts with a running balance and a PDF on request', async () => {
    entry('B1', { accruedOn: '2026-11-01' })
    entry('B2-CB', { kind: 'clawback', accruedPaise: 200000, accruedOn: '2026-11-05', appliedPaise: 0 })
    const out = await call(m.commissionPayoutRequest, 'acc@x.com', { partnerId: 'cp1' })
    await approve(out.approvalId)
    await call(m.commissionPayoutRecord, 'acc@x.com', { payoutId: out.id, mode: 'NEFT', reference: 'U', paidOn: '2026-12-20' })
    const s = await call(m.commissionStatement, 'acc@x.com', { partnerId: 'cp1', pdf: true })
    expect(s.rows.map((r: any) => r.kind)).toEqual(['accrual', 'clawback', 'payout'])
    expect(s.closingPaise).toBe(0)
    expect(s.pdfBase64).toBe(Buffer.from([1, 2, 3]).toString('base64'))
  })
  it('cancelling a payout reverses entries of a booking cancelled meanwhile and re-checks eligibility of the rest', async () => {
    fake.docs.set('crm_bookings/B1', { status: 'cancelled', dealId: '' })
    fake.docs.set('crm_bookings/B2', { status: 'confirmed', dealId: 'D', projectId: 'regal', ats: { status: 'Not started' }, kycComplete: false, agreedValuePaise: 1 })
    fake.docs.set('crm_deals/D', { leadId: 'L' })
    fake.docs.set('crm_leads/L', { partner: 'cp1' })
    entry('B1', { accruedPaise: 200000 })
    entry('C-B2', { bookingId: 'B2', accruedPaise: 100000, basePaise: 1, ruleSnapshot: { id: 'r', kind: 'percent', basis: 'agreement', rateBp: 100, partnerId: '*', projectId: '*', active: true }, invoiceReceivedOn: '2026-12-01' })
    const out = await call(m.commissionPayoutRequest, 'acc@x.com', { partnerId: 'cp1' })
    fake.docs.set('crm_commissions/B1-CB', { bookingId: 'B1', partnerId: 'cp1', entityId: 'E1', kind: 'clawback', accruedPaise: 100000, appliedPaise: 0, status: 'reversed', payoutId: '' })
    fake.docs.set('crm_commissions/C-B1-CB', { ...row('crm_commissions/B1-CB') })
    await call(m.commissionPayoutCancel, 'acc@x.com', { payoutId: out.id })
    expect(row('crm_commissions/B1').status).toBe('reversed')
    expect(row('crm_commissions/C-B1-CB')).toMatchObject({ accruedPaise: 0, status: 'reversed' })
    expect(row('crm_commissions/C-B2').status).toBe('accrued')
  })
})
