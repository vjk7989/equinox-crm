import { describe, expect, it } from 'vitest'
import { sanitizeFinance } from './financeSettingsLib'
import { allocatePayment, isDuplicateBill, isInterState, parseBillInput, payablesAgeing, type BillContext, type StoredBill } from './payablesLib'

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
const vendor = (over: Partial<BillContext['vendor']> = {}): BillContext['vendor'] => ({ id: 'v1', state: 'Telangana', termsDays: 30, tdsSection: '194C', payeeKind: 'company', ...over })

describe('payablesLib edge: bill date', () => {
  it('today is allowed, tomorrow is in the future', () => {
    expect(ok(parseBillInput(input({ billDate: '2026-12-21' }), ctx())).billDate).toBe('2026-12-21')
    expect(errs(parseBillInput(input({ billDate: '2026-12-22' }), ctx()))).toContain('bill date cannot be in the future')
  })
  it('29 Feb: rejected in a non-leap year, accepted in a leap year', () => {
    expect(errs(parseBillInput(input({ billDate: '2025-02-29' }), ctx()))).toContain('bill date is invalid')
    expect(ok(parseBillInput(input({ billDate: '2024-02-29' }), ctx({ vendor: vendor({ termsDays: 1 }) }))).dueOn).toBe('2024-03-01')
  })
  it.each([['2026-13-01'], ['2026-12-32'], ['01/12/2026'], ['not a date'], [''], [20261201], [null], [undefined], [{}]])('malformed date %s is refused, not thrown', (d) => {
    const r = parseBillInput(input({ billDate: d }), ctx())
    expect(r.ok).toBe(false)
  })
  it('a timestamp instead of YYYY-MM-DD is refused', () => {
    expect(errs(parseBillInput(input({ billDate: '2026-12-01T10:00:00Z' }), ctx()))).toContain('bill date must be YYYY-MM-DD')
  })
  it('due date: terms 0 = bill date; crosses month and year ends', () => {
    expect(ok(parseBillInput(input(), ctx({ vendor: vendor({ termsDays: 0 }) }))).dueOn).toBe('2026-12-01')
    expect(ok(parseBillInput(input({ billDate: '2026-12-15' }), ctx({ vendor: vendor({ termsDays: 30 }) }))).dueOn).toBe('2027-01-14')
    expect(ok(parseBillInput(input(), ctx({ vendor: vendor({ termsDays: undefined }) }))).dueOn).toBe('2026-12-01')
  })
  it('bad vendor terms are refused', () => {
    expect(errs(parseBillInput(input(), ctx({ vendor: vendor({ termsDays: -1 }) })))).toContain('vendor payment terms are invalid')
    expect(errs(parseBillInput(input(), ctx({ vendor: vendor({ termsDays: 1.5 }) })))).toContain('vendor payment terms are invalid')
  })
  it('absurdly long vendor terms do not throw', () => {
    expect(() => parseBillInput(input(), ctx({ vendor: vendor({ termsDays: 1e12 }) }))).not.toThrow()
  })
})

describe('payablesLib edge: GST', () => {
  it('interstate vs intrastate, case and spaces ignored', () => {
    expect(isInterState(' telangana ', 'TELANGANA')).toBe(false)
    expect(isInterState('Karnataka', 'Telangana')).toBe(true)
  })
  it('empty or missing state on either side: intrastate CGST+SGST', () => {
    expect(isInterState('', 'Telangana')).toBe(false)
    expect(isInterState('Karnataka', '')).toBe(false)
    expect(isInterState(undefined, undefined)).toBe(false)
    expect(isInterState('   ', 'Telangana')).toBe(false)
    const b = ok(parseBillInput(input(), ctx({ vendor: vendor({ state: 'Karnataka' }), settings: sanitizeFinance({}) })))
    expect(b.tax).toEqual({ cgst: 900_000, sgst: 900_000, igst: 0 })
  })
  it('cgst + sgst equals the GST total exactly for odd paise, and total = taxable + GST', () => {
    for (const rate of [500, 1200, 1800, 2800, 1]) {
      for (let taxable = 1; taxable <= 301; taxable += 3) {
        const b = ok(parseBillInput(input({ taxablePaise: taxable, gstRateBp: rate, tdsSection: '' }), ctx()))
        const gst = b.totalPaise - b.taxablePaise
        expect(b.tax.cgst + b.tax.sgst).toBe(gst)
        expect(Math.abs(b.tax.cgst - b.tax.sgst)).toBeLessThanOrEqual(1)
        expect(b.tax.igst).toBe(0)
        expect(b.netPayablePaise).toBe(b.totalPaise)
      }
    }
  })
  it('interstate puts the whole GST in IGST for odd paise', () => {
    const b = ok(parseBillInput(input({ taxablePaise: 12_345, gstRateBp: 1800, tdsSection: '' }), ctx({ vendor: vendor({ state: 'Kerala' }) })))
    expect(b.tax).toEqual({ cgst: 0, sgst: 0, igst: 2222 })
    expect(b.totalPaise).toBe(14_567)
  })
  it('GST rate boundaries: 0 and 10000 ok; -1, 10001, fractional, string refused; omitted = 0', () => {
    expect(ok(parseBillInput(input({ gstRateBp: 0 }), ctx())).totalPaise).toBe(10_000_000)
    expect(ok(parseBillInput(input({ gstRateBp: 10_000 }), ctx())).totalPaise).toBe(20_000_000)
    expect(ok(parseBillInput(input({ gstRateBp: undefined }), ctx())).gstRateBp).toBe(0)
    for (const g of [-1, 10_001, 18.5, '1800', NaN, null]) expect(parseBillInput(input({ gstRateBp: g }), ctx()).ok).toBe(false)
  })
  it('taxable amount: 1 paisa ok; 0, negative, fractional, string, NaN refused', () => {
    expect(parseBillInput(input({ taxablePaise: 1 }), ctx()).ok).toBe(true)
    for (const t of [0, -1, 1.5, '100', NaN, Infinity, undefined]) expect(parseBillInput(input({ taxablePaise: t }), ctx()).ok).toBe(false)
  })
})

describe('payablesLib edge: TDS', () => {
  // 194C: single 30,000 (3,000,000 paise), annual 1,00,000 (10,000,000 paise); company 2%.
  it('single-bill limit: at the limit no TDS, 1 paisa over taxes the whole bill', () => {
    expect(ok(parseBillInput(input({ taxablePaise: 3_000_000 }), ctx())).tdsPaise).toBe(0)
    expect(ok(parseBillInput(input({ taxablePaise: 3_000_001 }), ctx())).tdsPaise).toBe(60_000)
  })
  it('annual limit: ytd + bill at the limit no TDS, 1 paisa over taxes the bill', () => {
    expect(ok(parseBillInput(input({ taxablePaise: 3_000_000 }), ctx({ ytdTdsBasePaise: 7_000_000 }))).tdsPaise).toBe(0)
    expect(ok(parseBillInput(input({ taxablePaise: 3_000_000 }), ctx({ ytdTdsBasePaise: 7_000_001 }))).tdsPaise).toBe(60_000)
  })
  it('TDS is on taxable, not on GST; net = total - TDS', () => {
    const b = ok(parseBillInput(input({ taxablePaise: 5_000_000, gstRateBp: 1800 }), ctx()))
    expect(b.tdsPaise).toBe(100_000)
    expect(b.netPayablePaise).toBe(b.totalPaise - b.tdsPaise)
  })
  it('omitted tdsSection uses the vendor default; explicit "" means none', () => {
    expect(ok(parseBillInput(input(), ctx())).tdsSection).toBe('194C')
    const none = ok(parseBillInput(input({ tdsSection: '' }), ctx()))
    expect([none.tdsSection, none.tdsPaise]).toEqual(['', 0])
    const blank = ok(parseBillInput(input({ tdsSection: '   ' }), ctx()))
    expect([blank.tdsSection, blank.tdsPaise]).toEqual(['', 0])
  })
  it('explicit section overrides the vendor default and is trimmed', () => {
    const b = ok(parseBillInput(input({ tdsSection: ' 194J ' }), ctx()))
    expect([b.tdsSection, b.tdsPaise]).toEqual(['194J', 1_000_000])
  })
  it('vendor without a default and section omitted: no TDS', () => {
    expect(ok(parseBillInput(input(), ctx({ vendor: vendor({ tdsSection: undefined }) }))).tdsPaise).toBe(0)
  })
  it('unknown or inactive section is refused', () => {
    expect(errs(parseBillInput(input({ tdsSection: '194Z' }), ctx()))).toContain('TDS section 194Z is not active')
    const inactive = sanitizeFinance({ tax: { homeState: 'Telangana', tdsSections: [{ id: '194C', label: 'C', rateBp: { individual: 100, company: 200 }, active: false }] } })
    expect(parseBillInput(input(), ctx({ settings: inactive })).ok).toBe(false)
  })
  it('individual payee uses the individual rate; missing payee kind uses company', () => {
    expect(ok(parseBillInput(input(), ctx({ vendor: vendor({ payeeKind: 'individual' }) }))).tdsPaise).toBe(100_000)
    expect(ok(parseBillInput(input(), ctx({ vendor: vendor({ payeeKind: undefined }) }))).tdsPaise).toBe(200_000)
  })
  it.each(['constructor', 'toString', '__proto__', 'hasOwnProperty'])('an inherited name as TDS section (%s) is refused, not thrown', (sec) => {
    expect(() => parseBillInput(input({ tdsSection: sec }), ctx())).not.toThrow()
    expect(parseBillInput(input({ tdsSection: sec }), ctx()).ok).toBe(false)
  })
})

describe('payablesLib edge: vendor, department, head, kind', () => {
  it('archived vendor is refused', () => {
    expect(errs(parseBillInput(input(), ctx({ vendor: vendor({ archived: true }) })))).toContain('vendor is archived')
  })
  it('archived department and head are refused; unknown and blank too', () => {
    expect(errs(parseBillInput(input({ departmentId: 'd2' }), ctx()))).toContain('department must be an active department')
    expect(errs(parseBillInput(input({ headId: 'h2' }), ctx()))).toContain('expense head must be an active head')
    expect(errs(parseBillInput(input({ departmentId: 'dx', headId: '' }), ctx()))).toEqual(['department must be an active department', 'expense head must be an active head'])
  })
  it('department id with surrounding spaces matches after trimming', () => {
    expect(ok(parseBillInput(input({ departmentId: ' d1 ' }), ctx())).departmentId).toBe('d1')
  })
  it('empty lists refuse everything', () => {
    expect(parseBillInput(input(), ctx({ departments: [], heads: [] })).ok).toBe(false)
  })
  it('expense needs no bill number; bill does; unknown kind refused', () => {
    expect(ok(parseBillInput(input({ kind: 'expense', vendorBillNo: '' }), ctx())).vendorBillNo).toBe('')
    expect(errs(parseBillInput(input({ vendorBillNo: '  ' }), ctx()))).toContain('vendor bill number is required')
    expect(errs(parseBillInput(input({ kind: 'Bill' }), ctx()))).toContain('kind must be bill or expense')
  })
  it('empty input collects all errors without throwing', () => {
    const e = errs(parseBillInput({}, ctx()))
    expect(e.length).toBeGreaterThanOrEqual(6)
  })
})

describe('payablesLib edge: isDuplicateBill', () => {
  const existing = [{ id: 'b1', vendorId: 'v1', vendorBillNo: 'INV-001' }, { id: 'b2', vendorId: 'v1', vendorBillNo: 'inv-009', status: 'cancelled' }]
  it('case and surrounding whitespace do not matter', () => {
    expect(isDuplicateBill(existing, 'v1', ' inv-001 ')).toBe(true)
    expect(isDuplicateBill([{ vendorId: 'v1', vendorBillNo: '  Inv-001\t' }], 'v1', 'INV-001')).toBe(true)
  })
  it('another vendor, a cancelled bill, or the excluded bill is not a duplicate', () => {
    expect(isDuplicateBill(existing, 'v2', 'INV-001')).toBe(false)
    expect(isDuplicateBill(existing, 'v1', 'INV-009')).toBe(false)
    expect(isDuplicateBill(existing, 'v1', 'INV-001', 'b1')).toBe(false)
  })
  it('blank numbers never clash', () => {
    expect(isDuplicateBill([{ vendorId: 'v1', vendorBillNo: '' }], 'v1', '   ')).toBe(false)
    expect(isDuplicateBill([], 'v1', 'X')).toBe(false)
  })
  it('different numbers are not duplicates', () => {
    expect(isDuplicateBill(existing, 'v1', 'INV-0010')).toBe(false)
  })
})

const sb = (id: string, dueOn: string, net: number, over: Partial<StoredBill> = {}): StoredBill => ({ id, vendorId: 'v1', dueOn, netPayablePaise: net, ...over })

describe('payablesLib edge: allocatePayment', () => {
  it('exact outstanding settles everything oldest due first', () => {
    expect(allocatePayment(300, [sb('b', '2026-12-10', 200), sb('a', '2026-11-01', 100)])).toEqual([{ rowId: 'a', amountPaise: 100 }, { rowId: 'b', amountPaise: 200 }])
  })
  it('1 paisa over the outstanding is refused', () => {
    expect(() => allocatePayment(301, [sb('a', '2026-11-01', 100), sb('b', '2026-12-10', 200)])).toThrow('payment exceeds the outstanding bills')
  })
  it('already-paid amounts reduce the room', () => {
    expect(() => allocatePayment(51, [sb('a', '2026-11-01', 100, { paidPaise: 50 })])).toThrow()
    expect(allocatePayment(50, [sb('a', '2026-11-01', 100, { paidPaise: 50 })])).toEqual([{ rowId: 'a', amountPaise: 50 }])
  })
  it('cancelled bills take no money', () => {
    expect(() => allocatePayment(150, [sb('a', '2026-11-01', 100), sb('c', '2026-10-01', 500, { status: 'cancelled' })])).toThrow()
    expect(allocatePayment(100, [sb('a', '2026-11-01', 100), sb('c', '2026-10-01', 500, { status: 'cancelled' })])).toEqual([{ rowId: 'a', amountPaise: 100 }])
  })
  it('mixed vendors are refused', () => {
    expect(() => allocatePayment(10, [sb('a', '2026-11-01', 100), sb('b', '2026-11-01', 100, { vendorId: 'v2' })])).toThrow("a payment can settle only one vendor's bills")
  })
  it('targets fill first, the rest goes oldest due', () => {
    const bills = [sb('a', '2026-11-01', 100), sb('b', '2026-12-01', 100), sb('c', '2026-12-15', 100)]
    expect(allocatePayment(150, bills, 'oldest-due', [{ rowId: 'c', amountPaise: 100 }])).toEqual([{ rowId: 'c', amountPaise: 100 }, { rowId: 'a', amountPaise: 50 }])
  })
  it('a target above its outstanding, an unknown target, or a cancelled target is refused', () => {
    const bills = [sb('a', '2026-11-01', 100), sb('x', '2026-11-01', 100, { status: 'cancelled' })]
    expect(() => allocatePayment(100, bills, 'oldest-due', [{ rowId: 'a', amountPaise: 101 }])).toThrow()
    expect(() => allocatePayment(100, bills, 'oldest-due', [{ rowId: 'zz', amountPaise: 1 }])).toThrow()
    expect(() => allocatePayment(100, bills, 'oldest-due', [{ rowId: 'x', amountPaise: 1 }])).toThrow()
  })
  it('targets summing above the payment are refused', () => {
    const bills = [sb('a', '2026-11-01', 100), sb('b', '2026-11-01', 100)]
    expect(() => allocatePayment(100, bills, 'oldest-due', [{ rowId: 'a', amountPaise: 60 }, { rowId: 'b', amountPaise: 60 }])).toThrow()
  })
  it('zero payment / no bills; negative and fractional payments refused', () => {
    expect(allocatePayment(0, [])).toEqual([])
    expect(() => allocatePayment(1, [])).toThrow()
    expect(() => allocatePayment(-1, [sb('a', '2026-11-01', 100)])).toThrow()
    expect(() => allocatePayment(0.5, [sb('a', '2026-11-01', 100)])).toThrow()
  })
})

describe('payablesLib edge: ageing boundaries', () => {
  const today = '2026-12-21'
  const at = (daysPast: number) => new Date(Date.parse(`${today}T00:00:00Z`) - daysPast * 86_400_000).toISOString().slice(0, 10)
  const bucketOf = (daysPast: number) => payablesAgeing([sb('a', at(daysPast), 100)], today).buckets.find((b) => b.total > 0)?.label ?? 'none'
  it.each([
    [-1, 'none'], [0, 'none'], [1, '0-30'], [30, '0-30'], [31, '31-60'], [60, '31-60'], [61, '61-90'], [90, '61-90'], [91, '90+'], [400, '90+'],
  ])('%i days past due -> %s', (d, label) => {
    expect(bucketOf(d)).toBe(label)
  })
  it('outstanding counts not-yet-due bills; cancelled and paid are left out', () => {
    const a = payablesAgeing([sb('a', at(-10), 100), sb('b', at(5), 200, { paidPaise: 200 }), sb('c', at(5), 999, { status: 'cancelled' }), sb('d', at(5), 50, { paidPaise: 20 })], today)
    expect(a.outstandingPaise).toBe(130)
    expect(a.buckets.reduce((n, b) => n + b.total, 0)).toBe(30)
  })
  it('byVendor is sorted and adds up to the totals', () => {
    const a = payablesAgeing([sb('a', at(40), 100, { vendorId: 'vz' }), sb('b', at(10), 50, { vendorId: 'va' })], today)
    expect(a.byVendor.map((v) => [v.vendorId, v.outstandingPaise])).toEqual([['va', 50], ['vz', 100]])
    expect(a.byVendor.reduce((n, v) => n + v.outstandingPaise, 0)).toBe(a.outstandingPaise)
  })
  it('custom bounds; empty list gives empty buckets', () => {
    const a = payablesAgeing([sb('a', at(15), 100)], today, [15, 45])
    expect(a.buckets.map((b) => [b.label, b.total])).toEqual([['0-15', 100], ['16-45', 0], ['45+', 0]])
    expect(payablesAgeing([], today)).toMatchObject({ outstandingPaise: 0, byVendor: [] })
  })
})
