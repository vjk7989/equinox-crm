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
const approve = async (approvalId: string) => { for (let step = 0; step < 2; step++) await call(crmApprovalDecide, 'adm@x.com', { id: approvalId, decision: 'approve' }) }
const request = (data: Record<string, unknown> = {}, email = 'acc@x.com') => call(m.commissionPayoutRequest, email, { partnerId: 'cp1', ...data })
const record = (payoutId: string, patch: Record<string, unknown> = {}) => call(m.commissionPayoutRecord, 'acc@x.com', { payoutId, mode: 'NEFT', reference: 'UTR', paidOn: '2026-12-20', ...patch })
const requestApproveRecord = async () => { const out = await request(); await approve(out.approvalId); await record(out.id); return out }
const pastPayout = (id: string, patch: Record<string, unknown>) => fake.docs.set(`crm_commission_payouts/${id}`, { partnerId: 'cp1', entityId: 'E1', fy: '2026-27', status: 'paid', tdsBasePaise: 0, grossPaise: 0, clawbackAppliedPaise: 0, paidOn: '2026-06-01', number: 'X', ...patch })

beforeEach(() => {
  fake.reset()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-20T05:00:00Z'))
  fake.docs.set('allowlist/acc@x.com', { role: 'accounts' })
  fake.docs.set('allowlist/adm@x.com', { role: 'admin' })
  fake.docs.set('allowlist/exe@x.com', { role: 'executive' })
  fake.docs.set('allowlist/odd@x.com', { role: 'astronaut' })
  fake.docs.set('shared_documents/crm_settings', { doc: { finance: { tax: { homeState: 'Telangana' } } } })
})

describe('commission payouts: roles', () => {
  it('refuses no auth, an unknown role and a role without commission on every callable', async () => {
    entry('B1')
    await expect((m.commissionPayoutRequest as Fn)({ data: { partnerId: 'cp1' } })).rejects.toThrow('Sign in')
    for (const email of ['exe@x.com', 'odd@x.com']) {
      await expect(call(m.commissionPartnerSave, email, { partnerId: 'cp1' })).rejects.toThrow('Not permitted')
      await expect(call(m.commissionInvoiceRecord, email, { bookingId: 'B1', invoiceOn: '2026-12-01' })).rejects.toThrow('Not permitted')
      await expect(request({}, email)).rejects.toThrow('Not permitted')
      await expect(call(m.commissionPayoutCancel, email, { payoutId: 'P1' })).rejects.toThrow('Not permitted')
      await expect(call(m.commissionPayoutRecord, email, { payoutId: 'P1', mode: 'NEFT', paidOn: '2026-12-20' })).rejects.toThrow('Not permitted')
      await expect(call(m.commissionStatement, email, { partnerId: 'cp1' })).rejects.toThrow('Not permitted')
    }
    expect(row('crm_commissions/B1').status).toBe('eligible')
  })
  it('admin passes even when the commission role list is emptied', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { finance: { tax: { homeState: 'Telangana' }, roles: { commission: [] } } } })
    entry('B1')
    await expect(request({}, 'acc@x.com')).rejects.toThrow('Not permitted')
    await expect(request({}, 'adm@x.com')).resolves.toHaveProperty('id')
  })
})

describe('commission payouts: locking', () => {
  it('locks only eligible, unlocked, unarchived entries of this partner', async () => {
    entry('OK')
    entry('ACC', { status: 'accrued' })
    entry('REV', { status: 'reversed' })
    entry('PAID', { status: 'paid', payoutId: 'P0' })
    entry('LOCK', { status: 'in-payout', payoutId: 'P0' })
    entry('ARCH', { archived: true })
    entry('OTHER', { partnerId: 'cp2' })
    entry('STALE', { payoutId: 'P0' })
    const out = await request()
    expect(out.grossPaise).toBe(1000000)
    expect(row(`crm_commission_payouts/${out.id}`).entryIds).toEqual(['OK'])
    expect(row('crm_commissions/ACC').status).toBe('accrued')
    expect(row('crm_commissions/OTHER')).toMatchObject({ status: 'eligible', payoutId: '' })
    expect(row('crm_commissions/ARCH')).toMatchObject({ status: 'eligible', payoutId: '' })
  })
  it('entryIds limits the set and cannot reach another partner\'s entry', async () => {
    entry('B1'); entry('B2', { accruedPaise: 500000 }); entry('X', { partnerId: 'cp2' })
    const out = await request({ entryIds: ['B2', 'X'] })
    expect(row(`crm_commission_payouts/${out.id}`).entryIds).toEqual(['B2'])
    expect(row('crm_commissions/B1').status).toBe('eligible')
    expect(row('crm_commissions/X').payoutId).toBe('')
    await expect(request({ entryIds: [] })).rejects.toThrow('Nothing is payable')
  })
  it('refuses when only clawbacks are open, or nothing exists, or the partner id is bad', async () => {
    entry('CB', { kind: 'clawback', accruedPaise: 100, appliedPaise: 0 })
    await expect(request()).rejects.toThrow('Nothing is payable')
    await expect(request({ partnerId: 'nobody' })).rejects.toThrow('Nothing is payable')
    await expect(request({ partnerId: 'a/b' })).rejects.toThrow('Partner')
    await expect(call(m.commissionPayoutRequest, 'acc@x.com', null)).rejects.toThrow('Partner')
  })
  it('refuses entries of two companies, including a clawback from another company', async () => {
    entry('B1'); entry('B2', { entityId: 'E2' })
    await expect(request()).rejects.toThrow('different companies')
    fake.docs.delete('crm_commissions/B2')
    entry('CB', { kind: 'clawback', entityId: 'E2', accruedPaise: 100, appliedPaise: 0 })
    await expect(request()).rejects.toThrow('different companies')
    expect(row('crm_commissions/B1').status).toBe('eligible')
  })
  it('two concurrent requests for the same partner: one locks, the other is refused', async () => {
    entry('B1')
    const results = await Promise.allSettled([request(), request()])
    expect(results.map(r => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect([...fake.docs.keys()].filter(k => k.startsWith('crm_commission_payouts/'))).toHaveLength(1)
  })
})

describe('commission payouts: clawback', () => {
  it('a clawback equal to the payable nets to zero and closes the clawback', async () => {
    entry('B1', { accruedPaise: 300000 })
    entry('CB', { kind: 'clawback', accruedPaise: 300000, appliedPaise: 0 })
    const out = await request()
    expect(out).toMatchObject({ grossPaise: 300000, clawbackAppliedPaise: 300000, netPaise: 0 })
    expect(row('crm_commissions/CB')).toMatchObject({ appliedPaise: 300000, status: 'in-payout', payoutId: out.id })
  })
  it('a clawback larger than the payable carries forward on the payout row', async () => {
    entry('B1', { accruedPaise: 100000 })
    entry('CB', { kind: 'clawback', accruedPaise: 300000, appliedPaise: 0 })
    const out = await request()
    expect(row(`crm_commission_payouts/${out.id}`)).toMatchObject({ clawbackAppliedPaise: 100000, clawbackCarriedPaise: 200000, netPaise: 0, tdsPaise: 0 })
  })
  it('two clawbacks: the first is used up, the second partly', async () => {
    entry('B1', { accruedPaise: 250000 })
    entry('CB1', { kind: 'clawback', accruedPaise: 100000, appliedPaise: 0 })
    entry('CB2', { kind: 'clawback', accruedPaise: 300000, appliedPaise: 0 })
    const out = await request()
    expect(row(`crm_commission_payouts/${out.id}`).clawbackIds).toEqual([{ id: 'CB1', applied: 100000 }, { id: 'CB2', applied: 150000 }])
    expect(row('crm_commissions/CB1').status).toBe('in-payout')
    expect(row('crm_commissions/CB2')).toMatchObject({ status: 'eligible', appliedPaise: 150000 })
  })
  // FINDING: commissionPayoutRecord marks every entryId 'paid', including a partly applied clawback, so the
  // carried-forward balance is never deducted from the next payout.
  it('the carried-forward clawback is deducted from the next payout after the first is recorded', async () => {
    entry('B1', { accruedPaise: 100000 })
    entry('CB', { kind: 'clawback', accruedPaise: 300000, appliedPaise: 0 })
    await requestApproveRecord()
    expect(row('crm_commissions/CB')).toMatchObject({ appliedPaise: 100000 })
    expect(row('crm_commissions/CB').status).not.toBe('paid')
    entry('B2', { accruedPaise: 500000 })
    const next = await request()
    expect(next).toMatchObject({ grossPaise: 500000, clawbackAppliedPaise: 200000, netPaise: 300000 })
  })
  // FINDING: a net-negative set of adjustments is added to the clawback and carried, but the adjustment rows are
  // then marked paid and nothing records the carry, so the next payout pays in full.
  it('a negative adjustment alone carries forward to the next payout', async () => {
    entry('B1-A1', { kind: 'adjustment', accruedPaise: -20000 })
    const out = await request()
    expect(row(`crm_commission_payouts/${out.id}`)).toMatchObject({ grossPaise: 0, clawbackCarriedPaise: 20000, netPaise: 0 })
    await approve(out.approvalId)
    await record(out.id)
    entry('B2', { accruedPaise: 500000 })
    const next = await request()
    expect(next).toMatchObject({ clawbackAppliedPaise: 20000, netPaise: 480000 })
  })
  it('a negative adjustment next to a positive accrual nets inside the same payout', async () => {
    entry('B1', { accruedPaise: 500000 }); entry('B9-A1', { kind: 'adjustment', accruedPaise: -20000 })
    expect(await request()).toMatchObject({ grossPaise: 480000, netPaise: 480000 })
  })
})

describe('commission payouts: TDS 194H (annual limit Rs 20,000)', () => {
  it('no TDS when year-to-date plus this payout is exactly the limit', async () => {
    pastPayout('P0', { tdsBasePaise: 1500000 })
    entry('B1', { accruedPaise: 500000 })
    expect((await request()).tdsPaise).toBe(0)
  })
  it('TDS at 2% once year-to-date plus this payout crosses the limit by 1 paisa', async () => {
    pastPayout('P0', { tdsBasePaise: 1500000 })
    entry('B1', { accruedPaise: 500001 })
    expect((await request()).tdsPaise).toBe(10000)
  })
  it('a single payout of exactly the limit has no TDS; 1 paisa more has TDS', async () => {
    entry('B1', { accruedPaise: 2000000 })
    expect((await request()).tdsPaise).toBe(0)
    fake.reset()
    fake.docs.set('allowlist/acc@x.com', { role: 'accounts' })
    entry('B2', { accruedPaise: 2000001 })
    expect((await request()).tdsPaise).toBe(40000)
  })
  it('requested and approved payouts count toward year-to-date; cancelled and last-year ones do not', async () => {
    pastPayout('P1', { tdsBasePaise: 600000, status: 'requested' })
    pastPayout('P2', { tdsBasePaise: 600000, status: 'approved' })
    pastPayout('P3', { tdsBasePaise: 9000000, status: 'cancelled' })
    pastPayout('P4', { tdsBasePaise: 9000000, fy: '2025-26' })
    pastPayout('P5', { tdsBasePaise: 9000000, partnerId: 'cp2' })
    entry('B1', { accruedPaise: 800000 })
    expect((await request()).tdsPaise).toBe(0)
    entry('B2', { accruedPaise: 1 })
    expect((await request()).tdsPaise).toBe(0)
  })
  it('TDS is on the commission after clawback, and the net is commission + GST - TDS', async () => {
    await call(m.commissionPartnerSave, 'acc@x.com', { partnerId: 'cp1', gstin: '36ABCDE1234F1Z5', state: 'Telangana' })
    entry('B1', { accruedPaise: 3000000 })
    entry('CB', { kind: 'clawback', accruedPaise: 500000, appliedPaise: 0 })
    const out = await request()
    const p = row(`crm_commission_payouts/${out.id}`)
    expect(p).toMatchObject({ tdsBasePaise: 2500000, tdsPaise: 50000, gstPaise: 450000, tdsSection: '194H' })
    expect(p.netPaise).toBe(2500000 + 450000 - 50000)
  })
})

describe('commission payouts: GST', () => {
  it('no GST without a GSTIN, even with a state set', async () => {
    await call(m.commissionPartnerSave, 'acc@x.com', { partnerId: 'cp1', state: 'Karnataka' })
    entry('B1')
    expect((await request()).gstPaise).toBe(0)
  })
  it('CGST + SGST within the home state (case-insensitive), IGST across states', async () => {
    await call(m.commissionPartnerSave, 'acc@x.com', { partnerId: 'cp1', gstin: '36abcde1234f1z5', state: ' telangana ' })
    entry('B1')
    const out = await request()
    expect(row(`crm_commission_payouts/${out.id}`).gst).toEqual({ cgst: 90000, sgst: 90000, igst: 0, total: 180000 })
  })
  it('GSTIN with no partner state is treated as intra-state', async () => {
    await call(m.commissionPartnerSave, 'acc@x.com', { partnerId: 'cp1', gstin: '36ABCDE1234F1Z5' })
    entry('B1')
    const out = await request()
    expect(row(`crm_commission_payouts/${out.id}`).gst).toMatchObject({ igst: 0, total: 180000 })
  })
  it('uses the partner GST rate, including 0', async () => {
    await call(m.commissionPartnerSave, 'acc@x.com', { partnerId: 'cp1', gstin: '36ABCDE1234F1Z5', gstRateBp: 0 })
    entry('B1')
    expect((await request()).gstPaise).toBe(0)
  })
  it('partner profile refuses a bad PAN, a bad GSTIN and GST rates outside 0..10000', async () => {
    await expect(call(m.commissionPartnerSave, 'acc@x.com', { partnerId: 'cp1', pan: 'ABCDE1234' })).rejects.toThrow('PAN')
    await expect(call(m.commissionPartnerSave, 'acc@x.com', { partnerId: 'cp1', gstin: '36ABCDE1234F1Y5' })).rejects.toThrow('GSTIN')
    await expect(call(m.commissionPartnerSave, 'acc@x.com', { partnerId: 'cp1', gstRateBp: 10001 })).rejects.toThrow('GST rate')
    await expect(call(m.commissionPartnerSave, 'acc@x.com', { partnerId: 'cp1', gstRateBp: -1 })).rejects.toThrow('GST rate')
    await expect(call(m.commissionPartnerSave, 'acc@x.com', { partnerId: 'cp1', gstRateBp: 12.5 })).rejects.toThrow('GST rate')
    await expect(call(m.commissionPartnerSave, 'acc@x.com', { partnerId: 'cp1', gstRateBp: 10000 })).resolves.toEqual({ partnerId: 'cp1' })
    await expect(call(m.commissionPartnerSave, 'acc@x.com', { partnerId: '' })).rejects.toThrow('Partner')
  })
})

describe('commission payouts: record and cancel', () => {
  it('recording a requested, cancelled or missing payout is refused', async () => {
    entry('B1')
    const out = await request()
    await expect(record(out.id)).rejects.toThrow('not approved')
    expect(row('crm_commissions/B1').status).toBe('in-payout')
    await call(m.commissionPayoutCancel, 'acc@x.com', { payoutId: out.id })
    await expect(record(out.id)).rejects.toThrow('not approved')
    await expect(record('ghost')).rejects.toThrow('not found')
  })
  it('refuses a future paid-on date (IST tomorrow) and a missing mode; today is fine', async () => {
    entry('B1')
    const out = await request()
    await approve(out.approvalId)
    await expect(record(out.id, { paidOn: '2026-12-21' })).rejects.toThrow('future')
    await expect(record(out.id, { mode: '  ' })).rejects.toThrow('Mode')
    await expect(record(out.id, { paidOn: '20-12-2026' })).rejects.toThrow('valid date')
    await expect(record(out.id)).resolves.toHaveProperty('number')
  })
  it('double recording is refused and does not take a second number', async () => {
    entry('B1')
    const out = await request()
    await approve(out.approvalId)
    const first = await record(out.id)
    await expect(record(out.id)).rejects.toThrow('Already recorded')
    expect(row(`crm_commission_payouts/${out.id}`).number).toBe(first.number)
  })
  it('two concurrent records: one numbers the payout, the other is refused', async () => {
    entry('B1')
    const out = await request()
    await approve(out.approvalId)
    const results = await Promise.allSettled([record(out.id), record(out.id)])
    expect(results.map(r => r.status).sort()).toEqual(['fulfilled', 'rejected'])
  })
  it('numbers come from the commission series and increase', async () => {
    entry('B1')
    const a = await requestApproveRecord()
    entry('B2')
    const b = await requestApproveRecord()
    const na = row(`crm_commission_payouts/${a.id}`).number, nb = row(`crm_commission_payouts/${b.id}`).number
    expect(na).toMatch(/COMMISSION/i)
    expect(nb).toMatch(/COMMISSION/i)
    expect(na).not.toBe(nb)
    expect(String(nb).localeCompare(String(na), undefined, { numeric: true })).toBe(1)
  })
  it('cancel an approved payout releases entries and clawback; the entries can be paid again', async () => {
    entry('B1', { accruedPaise: 500000 })
    entry('CB', { kind: 'clawback', accruedPaise: 100000, appliedPaise: 0 })
    const out = await request()
    await approve(out.approvalId)
    await call(m.commissionPayoutCancel, 'acc@x.com', { payoutId: out.id, reason: 'wrong bank' })
    expect(row('crm_commissions/B1')).toMatchObject({ status: 'eligible', payoutId: '' })
    expect(row('crm_commissions/CB')).toMatchObject({ status: 'eligible', payoutId: '', appliedPaise: 0 })
    expect(row(`crm_commission_payouts/${out.id}`)).toMatchObject({ status: 'cancelled', cancelReason: 'wrong bank' })
    const again = await request()
    expect(again).toMatchObject({ grossPaise: 500000, clawbackAppliedPaise: 100000 })
  })
  it('cancel twice, cancel a paid payout and cancel a missing payout are refused', async () => {
    entry('B1')
    const out = await request()
    await call(m.commissionPayoutCancel, 'acc@x.com', { payoutId: out.id })
    await expect(call(m.commissionPayoutCancel, 'acc@x.com', { payoutId: out.id })).rejects.toThrow('not paid')
    await expect(call(m.commissionPayoutCancel, 'acc@x.com', { payoutId: 'ghost' })).rejects.toThrow('not paid')
    await expect(call(m.commissionPayoutCancel, 'acc@x.com', {})).rejects.toThrow('Payout')
  })
  it('a cancelled payout no longer counts toward year-to-date TDS', async () => {
    entry('B1', { accruedPaise: 1500000 })
    const out = await request()
    await call(m.commissionPayoutCancel, 'acc@x.com', { payoutId: out.id })
    entry('B2', { accruedPaise: 500000 })
    expect((await request({ entryIds: ['B2'] })).tdsPaise).toBe(0)
  })
})

describe('commission invoice record', () => {
  it('refuses a booking without a commission row and a bad invoice date', async () => {
    await expect(call(m.commissionInvoiceRecord, 'acc@x.com', { bookingId: 'NONE', invoiceOn: '2026-12-01' })).rejects.toThrow('No commission')
    entry('C-B1')
    await expect(call(m.commissionInvoiceRecord, 'acc@x.com', { bookingId: 'B1', invoiceOn: '2026-13-01' })).rejects.toThrow('valid date')
    expect(row('crm_commissions/C-B1').invoiceReceivedOn).toBeUndefined()
  })
})

describe('commission statement', () => {
  it('an unknown partner gets an empty statement with 0 closing', async () => {
    expect(await call(m.commissionStatement, 'acc@x.com', { partnerId: 'nobody' })).toEqual({ rows: [], closingPaise: 0 })
  })
  it('totals: accruals in, negative adjustments and clawbacks out, payouts out; reversed, archived, zero clawback and unpaid payouts left out', async () => {
    entry('B1', { accruedPaise: 1000000, accruedOn: '2026-10-01' })
    entry('B2', { accruedPaise: 400000, accruedOn: '2026-10-02', status: 'reversed' })
    entry('B3', { accruedPaise: 400000, accruedOn: '2026-10-03', archived: true })
    entry('B1-A1', { kind: 'adjustment', accruedPaise: -50000, accruedOn: '2026-10-04', status: 'accrued' })
    entry('B4-CB', { kind: 'clawback', accruedPaise: 0, accruedOn: '2026-10-05', status: 'reversed' })
    entry('B5-CB', { kind: 'clawback', accruedPaise: 100000, accruedOn: '2026-10-06', appliedPaise: 0, status: 'accrued' })
    pastPayout('P1', { grossPaise: 600000, clawbackAppliedPaise: 100000, paidOn: '2026-11-01', number: 'COMMISSION-1' })
    pastPayout('P2', { grossPaise: 999999, status: 'requested' })
    pastPayout('P3', { grossPaise: 999999, status: 'cancelled' })
    const s = await call(m.commissionStatement, 'acc@x.com', { partnerId: 'cp1' })
    expect(s.rows.map((r: any) => [r.kind, r.amountPaise])).toEqual([['accrual', 1000000], ['clawback', 50000], ['clawback', 100000], ['payout', 500000]])
    expect(s.closingPaise).toBe(1000000 - 50000 - 100000 - 500000)
    expect(s.rows.at(-1).ref).toBe('COMMISSION-1')
    expect(s.pdfBase64).toBeUndefined()
  })
  it('after a recorded payout with clawback the statement closes at zero', async () => {
    entry('B1', { accruedPaise: 700000 })
    entry('CB', { kind: 'clawback', accruedPaise: 200000, appliedPaise: 0, accruedOn: '2026-11-02' })
    await requestApproveRecord()
    const s = await call(m.commissionStatement, 'acc@x.com', { partnerId: 'cp1' })
    expect(s.closingPaise).toBe(0)
  })
})
