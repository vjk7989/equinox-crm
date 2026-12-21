import { describe, expect, it } from 'vitest'
import { DEFAULT_FINANCE, sanitizeFinance } from './financeSettingsLib'
import { addDays, allocatePayment, billLedgerRow, isDuplicateBill, isOwed, isInterState, parseBillInput, payablesAgeing, type BillContext, type StoredBill } from './payablesLib'

const settings = sanitizeFinance({ tax: { homeState: 'Telangana' } })
const ctx = (over: Partial<BillContext> = {}): BillContext => ({
  today: '2026-12-21',
  vendor: { id: 'v1', state: 'Telangana', termsDays: 30, tdsSection: '194C', payeeKind: 'company' },
  settings,
  departments: [{ id: 'd1' }, { id: 'd2', archived: true }],
  heads: [{ id: 'h1' }, { id: 'h2', archived: true }],
  ...over,
})
const input = (over: Record<string, unknown> = {}) => ({
  entityId: 'e1', projectId: 'p1', vendorBillNo: 'INV-1', billDate: '2026-12-01', departmentId: 'd1', headId: 'h1', taxablePaise: 10_000_000, gstRateBp: 1800, ...over,
})
const ok = (r: ReturnType<typeof parseBillInput>) => { if (!r.ok) throw new Error(r.errors.join(';')); return r.bill }
const errs = (r: ReturnType<typeof parseBillInput>) => (r.ok ? [] : r.errors)

describe('payablesLib parseBillInput', () => {
  it('same state: CGST+SGST, TDS on taxable, net = total - TDS', () => {
    const b = ok(parseBillInput(input(), ctx()))
    expect(b.tax).toEqual({ cgst: 900_000, sgst: 900_000, igst: 0 })
    expect(b.tdsPaise).toBe(200_000) // 194C company 2% of 1,00,000
    expect(b.totalPaise).toBe(11_800_000)
    expect(b.netPayablePaise).toBe(11_600_000)
    expect(b.dueOn).toBe('2026-12-31')
    expect(b.vendorId).toBe('v1')
  })
  it('other state: IGST only', () => {
    const b = ok(parseBillInput(input(), ctx({ vendor: { id: 'v1', state: 'Karnataka', tdsSection: '194C' } })))
    expect(b.tax).toEqual({ cgst: 0, sgst: 0, igst: 1_800_000 })
    expect(b.totalPaise).toBe(11_800_000)
  })
  it('odd GST keeps cgst+sgst equal to the total', () => {
    const b = ok(parseBillInput(input({ taxablePaise: 12_345, gstRateBp: 500 }), ctx()))
    expect(b.tax.cgst + b.tax.sgst).toBe(b.totalPaise - b.taxablePaise)
  })
  it('payee kind picks the rate; TDS below the limits is zero', () => {
    expect(ok(parseBillInput(input(), ctx({ vendor: { id: 'v1', state: 'Telangana', tdsSection: '194C', payeeKind: 'individual' } }))).tdsPaise).toBe(100_000)
    expect(ok(parseBillInput(input({ taxablePaise: 2_000_000 }), ctx())).tdsPaise).toBe(0)
    expect(ok(parseBillInput(input({ taxablePaise: 2_000_000 }), ctx({ ytdTdsBasePaise: 9_000_000 }))).tdsPaise).toBe(40_000)
  })
  it('tdsSection: vendor default, override, or none', () => {
    expect(ok(parseBillInput(input({ tdsSection: '' }), ctx())).tdsPaise).toBe(0)
    expect(ok(parseBillInput(input({ tdsSection: '194J' }), ctx())).tdsSection).toBe('194J')
    expect(errs(parseBillInput(input({ tdsSection: '999' }), ctx()))[0]).toMatch(/not active/)
    const off = sanitizeFinance({ tax: { tdsSections: DEFAULT_FINANCE.tax.tdsSections.map((s) => ({ ...s, active: false })) } })
    expect(errs(parseBillInput(input(), ctx({ settings: off })))[0]).toMatch(/194C/)
  })
  it('due date = bill date + vendor terms; zero terms due same day', () => {
    expect(ok(parseBillInput(input({ billDate: '2026-12-20' }), ctx({ vendor: { id: 'v1', termsDays: 15 } }))).dueOn).toBe('2027-01-04')
    expect(ok(parseBillInput(input(), ctx({ vendor: { id: 'v1' } }))).dueOn).toBe('2026-12-01')
    expect(addDays('2026-02-28', 1)).toBe('2026-03-01')
  })
  it('bill date: not in the future, today ok, must be a real date', () => {
    expect(ok(parseBillInput(input({ billDate: '2026-12-21' }), ctx())).billDate).toBe('2026-12-21')
    expect(errs(parseBillInput(input({ billDate: '2026-12-22' }), ctx()))).toContain('bill date cannot be in the future')
    expect(errs(parseBillInput(input({ billDate: '2026-02-30' }), ctx()))).toContain('bill date is invalid')
    expect(errs(parseBillInput(input({ billDate: undefined }), ctx()))).toContain('bill date is invalid')
    expect(errs(parseBillInput(input({ billDate: '2026-12-01T10:00:00' }), ctx()))).toContain('bill date must be YYYY-MM-DD')
  })
  it('department and head must be active', () => {
    expect(errs(parseBillInput(input({ departmentId: 'd2' }), ctx()))).toContain('department must be an active department')
    expect(errs(parseBillInput(input({ headId: 'h2' }), ctx()))).toContain('expense head must be an active head')
    expect(errs(parseBillInput(input({ headId: 'nope' }), ctx()))).toHaveLength(1)
  })
  it('rejects bad money and rates, collects all errors', () => {
    expect(errs(parseBillInput(input({ taxablePaise: 10.5 }), ctx()))[0]).toMatch(/taxable/)
    expect(errs(parseBillInput(input({ taxablePaise: 0 }), ctx()))[0]).toMatch(/taxable/)
    expect(errs(parseBillInput(input({ taxablePaise: -5 }), ctx()))[0]).toMatch(/taxable/)
    expect(errs(parseBillInput(input({ gstRateBp: 20_000 }), ctx()))[0]).toMatch(/GST rate/)
    expect(errs(parseBillInput({}, ctx())).length).toBeGreaterThan(4)
  })
  it('archived vendor refused; expense may omit the vendor bill number', () => {
    expect(errs(parseBillInput(input(), ctx({ vendor: { id: 'v1', archived: true } })))).toContain('vendor is archived')
    expect(errs(parseBillInput(input({ vendorBillNo: '' }), ctx()))).toContain('vendor bill number is required')
    expect(ok(parseBillInput(input({ kind: 'expense', vendorBillNo: '' }), ctx())).kind).toBe('expense')
    expect(errs(parseBillInput(input({ kind: 'weird' }), ctx()))).toContain('kind must be bill or expense')
  })
  it('isInterState: unknown states count as the same state', () => {
    expect(isInterState('telangana ', 'Telangana')).toBe(false)
    expect(isInterState('Goa', 'Telangana')).toBe(true)
    expect(isInterState('', 'Telangana')).toBe(false)
    expect(isInterState('Goa', '')).toBe(false)
  })
})

const B = (id: string, vendorId: string, dueOn: string, net: number, over: Partial<StoredBill> = {}): StoredBill => ({ id, vendorId, dueOn, netPayablePaise: net, ...over })

describe('payablesLib duplicates, ageing, allocation', () => {
  const existing = [
    { id: 'a', vendorId: 'v1', vendorBillNo: 'Inv-001 ' },
    { id: 'b', vendorId: 'v1', vendorBillNo: 'X-9', status: 'cancelled' },
  ]
  it('isDuplicateBill: case-insensitive, per vendor, cancelled ignored', () => {
    expect(isDuplicateBill(existing, 'v1', 'INV-001')).toBe(true)
    expect(isDuplicateBill(existing, 'v2', 'INV-001')).toBe(false)
    expect(isDuplicateBill(existing, 'v1', 'x-9')).toBe(false)
    expect(isDuplicateBill(existing, 'v1', 'inv-001', 'a')).toBe(false)
    expect(isDuplicateBill(existing, 'v1', '  ')).toBe(false)
  })
  it('billLedgerRow uses net payable; cancelled has none', () => {
    expect(billLedgerRow(B('a', 'v1', '2026-12-01', 900, { paidPaise: 100 }))).toEqual({ id: 'a', dueOn: '2026-12-01', amountPaise: 900, paidPaise: 100 })
    expect(billLedgerRow(B('a', 'v1', '2026-12-01', 900, { status: 'cancelled' }))).toBeNull()
  })
  it('payablesAgeing: overdue buckets total and by vendor, cancelled out, undue only in outstanding', () => {
    const bills = [
      B('1', 'v1', '2026-12-01', 1000), // 20 days over
      B('2', 'v1', '2026-10-01', 500, { paidPaise: 100 }), // 81 days over, 400 left
      B('3', 'v2', '2026-12-31', 700), // not due
      B('4', 'v2', '2026-01-01', 300, { status: 'cancelled' }),
    ]
    const a = payablesAgeing(bills, '2026-12-21')
    expect(a.buckets.map((b) => b.total)).toEqual([1000, 0, 400, 0])
    expect(a.outstandingPaise).toBe(2100)
    expect(a.byVendor.map((v) => [v.vendorId, v.outstandingPaise])).toEqual([['v1', 1400], ['v2', 700]])
    expect(a.byVendor[1].buckets.every((b) => b.total === 0)).toBe(true)
  })
  it('allocatePayment: oldest due first, partial, targets', () => {
    const bills = [B('late', 'v1', '2026-12-10', 600), B('early', 'v1', '2026-11-01', 500, { paidPaise: 200 })]
    expect(allocatePayment(700, bills)).toEqual([{ rowId: 'early', amountPaise: 300 }, { rowId: 'late', amountPaise: 400 }])
    expect(allocatePayment(100, bills, 'oldest-due', [{ rowId: 'late', amountPaise: 100 }])).toEqual([{ rowId: 'late', amountPaise: 100 }])
  })
  it('allocatePayment refuses over-payment, mixed vendors, cancelled bills, bad targets', () => {
    const bills = [B('a', 'v1', '2026-12-10', 600)]
    expect(() => allocatePayment(601, bills)).toThrow(/exceeds/)
    expect(allocatePayment(600, bills)).toEqual([{ rowId: 'a', amountPaise: 600 }])
    expect(() => allocatePayment(10, [...bills, B('b', 'v2', '2026-12-10', 5)])).toThrow(/one vendor/)
    expect(() => allocatePayment(10, [B('c', 'v1', '2026-12-10', 600, { status: 'cancelled' })])).toThrow()
    expect(() => allocatePayment(10, bills, 'oldest-due', [{ rowId: 'a', amountPaise: 700 }])).toThrow()
    expect(() => allocatePayment(1.5, bills)).toThrow()
  })
  it('a bill is owed unless it is cancelled, rejected or waiting for approval', () => {
    const bill = (status: string): StoredBill => ({ id: status, vendorId: 'v1', dueOn: '2026-10-01', netPayablePaise: 100_000, paidPaise: 0, status })
    expect(['open', 'part-paid', 'paid'].every(status => isOwed({ status }))).toBe(true)
    expect(['cancelled', 'rejected', 'pending-approval'].some(status => isOwed({ status }))).toBe(false)
    const out = payablesAgeing(['open', 'cancelled', 'rejected', 'pending-approval'].map(bill), '2026-12-21')
    expect(out.outstandingPaise).toBe(100_000)
    expect(out.byVendor).toHaveLength(1)
    expect(billLedgerRow(bill('rejected'))).toBeNull()
    expect(billLedgerRow(bill('pending-approval'))).toBeNull()
    expect(allocatePayment(50_000, ['open', 'pending-approval', 'rejected'].map(bill)).map(line => line.rowId)).toEqual(['open'])
  })
})
