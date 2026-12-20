// Edge tests for P4-07 receiptLib, P4-08 demandLib, P4-09 collectionForecastLib and the Phase 4 Decisions (Q2, Q7).
// Tests marked it.fails document confirmed bugs; each names file:line and the fix.
import { describe, expect, it } from 'vitest'
import {
  ageing, allocate, dayNumber, istToday, outstandingPaise, reverse, rowAfter,
  type Allocation, type LedgerRow,
} from './receiptLib'
import { dueReminders, planDemand, reminderDates, reminderKey } from './demandLib'
import { forecastByMonth, forecastByWeek, overdueByOwner, weekStart, type ForecastRow } from './collectionForecastLib'

const sum = (a: Allocation[]) => a.reduce((s, x) => s + x.amountPaise, 0)
/** Apply allocations to rows (as the caller would persist them). */
const apply = (rows: LedgerRow[], allocs: Allocation[]): LedgerRow[] =>
  rows.map((r) => ({ ...r, paidPaise: (r.paidPaise ?? 0) + sum(allocs.filter((a) => a.rowId === r.id)) }))

const CR50 = 50 * 1_00_00_000 * 100 // Rs 50 crore in paise = 5e10

describe('P4-07 allocate: money', () => {
  const rows: LedgerRow[] = [
    { id: 'a', dueOn: '2026-01-10', amountPaise: 1 },
    { id: 'b', dueOn: '2026-02-10', amountPaise: 333_33 },
    { id: 'c', dueOn: '2026-03-10', amountPaise: 1 },
  ]

  it('allocations + advance sum exactly and stay integers for a range of amounts', () => {
    for (const amt of [0, 1, 2, 3, 333_33, 333_34, 333_35, 333_36, 1_000_000, 7_777_777]) {
      const r = allocate(amt, rows)
      expect(sum(r.allocations) + r.advancePaise).toBe(amt)
      for (const a of r.allocations) {
        expect(Number.isInteger(a.amountPaise)).toBe(true)
        expect(a.amountPaise).toBeGreaterThan(0)
      }
      expect(Number.isInteger(r.advancePaise)).toBe(true)
      expect(r.advancePaise).toBeGreaterThanOrEqual(0)
    }
  })

  it('1-paisa rows: 1 paisa fills the oldest only, 2 paise reach the next row', () => {
    expect(allocate(1, rows)).toEqual({ allocations: [{ rowId: 'a', amountPaise: 1 }], advancePaise: 0 })
    expect(allocate(2, rows).allocations).toEqual([{ rowId: 'a', amountPaise: 1 }, { rowId: 'b', amountPaise: 1 }])
  })

  it('Rs 50 Cr receipt against Rs 50 Cr of rows is exact, no advance', () => {
    const big: LedgerRow[] = [
      { id: 'x', dueOn: '2026-01-01', amountPaise: CR50 - 1 },
      { id: 'y', dueOn: '2026-02-01', amountPaise: 1 },
    ]
    const r = allocate(CR50, big)
    expect(r.allocations).toEqual([{ rowId: 'x', amountPaise: CR50 - 1 }, { rowId: 'y', amountPaise: 1 }])
    expect(r.advancePaise).toBe(0)
    expect(allocate(CR50 + 1, big).advancePaise).toBe(1)
  })

  it('zero receipt allocates nothing', () => {
    expect(allocate(0, rows)).toEqual({ allocations: [], advancePaise: 0 })
  })

  it('negative, fractional, NaN and Infinity receipts are rejected', () => {
    for (const bad of [-1, -CR50, 0.5, 100.01, NaN, Infinity, -Infinity]) {
      expect(() => allocate(bad, rows)).toThrow(/non-negative integer/)
    }
  })

  it('empty row list: whole receipt is advance', () => {
    expect(allocate(500, [])).toEqual({ allocations: [], advancePaise: 500 })
    expect(allocate(0, [])).toEqual({ allocations: [], advancePaise: 0 })
  })

  it('fully paid and overpaid rows are skipped', () => {
    const r = allocate(100, [
      { id: 'paid', dueOn: '2026-01-01', amountPaise: 50, paidPaise: 50 },
      { id: 'over', dueOn: '2026-01-02', amountPaise: 50, paidPaise: 80 },
      { id: 'open', dueOn: '2026-01-03', amountPaise: 40 },
    ])
    expect(r).toEqual({ allocations: [{ rowId: 'open', amountPaise: 40 }], advancePaise: 60 })
  })

  it('zero-amount rows are skipped', () => {
    expect(allocate(10, [{ id: 'z', dueOn: '2026-01-01', amountPaise: 0 }])).toEqual({ allocations: [], advancePaise: 10 })
  })

  it('does not mutate the input rows', () => {
    const copy = JSON.parse(JSON.stringify(rows))
    allocate(999_999, rows)
    expect(rows).toEqual(copy)
  })

  // BUG: receiptLib.ts:33 does not validate row money. A fractional row amount yields a non-paise allocation.
  // Fix: in allocate, throw when any row has a non-integer amountPaise/paidPaise or a negative paidPaise
  // (e.g. `if (!rows.every((r) => isPaise(r.amountPaise) && (r.paidPaise === undefined || (isPaise(r.paidPaise) && r.paidPaise >= 0)))) throw ...`).
  it('BUG: rejects a row with fractional amountPaise (allocations must be integer paise)', () => {
    expect(() => allocate(200, [{ id: 'f', dueOn: '2026-01-01', amountPaise: 100.5 }])).toThrow()
  })

  // BUG: receiptLib.ts:28 + :39. A negative paidPaise makes outstanding exceed amountPaise, so the row is over-allocated.
  // Fix: same row validation as above (reject paidPaise < 0).
  it('BUG: never allocates more than a row amount (negative paidPaise)', () => {
    expect(() => allocate(1000, [{ id: 'n', dueOn: '2026-01-01', amountPaise: 100, paidPaise: -50 }])).toThrow()
  })

  // BUG: receiptLib.ts:33/52. Duplicate row ids are accepted; allocate emits two allocations with the same rowId and
  // rowAfter (line 52) credits each duplicate with both, so 150 paise received shows as 300 paid.
  // Fix: allocate should throw on duplicate row ids (`if (new Set(rows.map((r) => r.id)).size !== rows.length) throw ...`).
  it('BUG: rejects duplicate row ids', () => {
    const dup: LedgerRow[] = [
      { id: 'x', dueOn: '2026-01-01', amountPaise: 100 },
      { id: 'x', dueOn: '2026-02-01', amountPaise: 100 },
    ]
    expect(() => allocate(150, dup)).toThrow()
  })

  it('duplicate ids can no longer overcount paid', () => {
    const dup: LedgerRow[] = [
      { id: 'x', dueOn: '2026-01-01', amountPaise: 100 },
      { id: 'x', dueOn: '2026-02-01', amountPaise: 100 },
    ]
    expect(() => allocate(150, dup)).toThrow() // fixed: duplicates rejected, no 300-for-150 overcount
  })
})

describe('P4-07 allocate: order', () => {
  const rows: LedgerRow[] = [
    { id: 'late', dueOn: '2026-05-01', amountPaise: 100 },
    { id: 'early', dueOn: '2026-01-01', amountPaise: 100 },
    { id: 'mid', dueOn: '2026-03-01', amountPaise: 100 },
  ]

  it('default order is oldest-due', () => {
    expect(allocate(150, rows).allocations.map((a) => a.rowId)).toEqual(['early', 'mid'])
    expect(allocate(150, rows)).toEqual(allocate(150, rows, 'oldest-due'))
  })

  it('schedule order keeps the input order regardless of dueOn', () => {
    expect(allocate(150, rows, 'schedule').allocations).toEqual([
      { rowId: 'late', amountPaise: 100 }, { rowId: 'early', amountPaise: 50 },
    ])
  })

  it('ties on dueOn keep the input order (stable)', () => {
    const tie: LedgerRow[] = [
      { id: 't2', dueOn: '2026-01-01', amountPaise: 100 },
      { id: 't1', dueOn: '2026-01-01', amountPaise: 100 },
      { id: 't0', dueOn: '2025-12-31', amountPaise: 100 },
      { id: 't3', dueOn: '2026-01-01', amountPaise: 100 },
    ]
    expect(allocate(400, tie).allocations.map((a) => a.rowId)).toEqual(['t0', 't2', 't1', 't3'])
  })

  it('advance comes only after every open row is full (both orders)', () => {
    for (const order of ['oldest-due', 'schedule'] as const) {
      const r = allocate(301, rows, order)
      expect(sum(r.allocations)).toBe(300)
      expect(r.advancePaise).toBe(1)
    }
  })

  // BUG: receiptLib.ts:34. With a row missing dueOn, the comparator is not transitive (undefined compares
  // neither < nor > a date, so it falls back to index), and the sort can pay a newer row before the oldest one.
  // Fix: put rows without a valid dueOn last, e.g. `const k = (r) => r.dueOn || '9999-12-31'` and compare k(a.r) vs k(b.r),
  // or reject rows without dueOn.
  it('BUG: a row without dueOn does not stop the oldest dated row being paid first', () => {
    const mixed = [
      { id: 'newer', dueOn: '2026-03-01', amountPaise: 100 },
      { id: 'nodate', amountPaise: 100 } as unknown as LedgerRow,
      { id: 'oldest', dueOn: '2026-01-01', amountPaise: 100 },
    ]
    expect(allocate(100, mixed).allocations[0].rowId).toBe('oldest')
  })
})

describe('P4-07 reverse', () => {
  it('returns the exact negative, same length and ids', () => {
    const a: Allocation[] = [{ rowId: 'a', amountPaise: 1 }, { rowId: 'b', amountPaise: CR50 }]
    expect(reverse(a)).toEqual([{ rowId: 'a', amountPaise: -1 }, { rowId: 'b', amountPaise: -CR50 }])
    expect(sum(a) + sum(reverse(a))).toBe(0)
  })

  it('empty in, empty out; does not mutate', () => {
    expect(reverse([])).toEqual([])
    const a: Allocation[] = [{ rowId: 'a', amountPaise: 5 }]
    reverse(a)
    expect(a).toEqual([{ rowId: 'a', amountPaise: 5 }])
  })

  it('reverse twice is identity', () => {
    const a: Allocation[] = [{ rowId: 'a', amountPaise: 7 }, { rowId: 'b', amountPaise: 3 }]
    expect(reverse(reverse(a))).toEqual(a)
  })

  it('allocate, reverse, re-allocate gives the original allocation and row states', () => {
    const rows: LedgerRow[] = [
      { id: 'm1', dueOn: '2026-01-01', amountPaise: 3000, paidPaise: 1000 },
      { id: 'm2', dueOn: '2026-02-01', amountPaise: 5000 },
      { id: 'm3', dueOn: '2026-03-01', amountPaise: 4000 },
    ]
    const first = allocate(6500, rows)
    const afterPay = apply(rows, first.allocations)
    const afterReverse = apply(afterPay, reverse(first.allocations))
    expect(afterReverse).toEqual(rows.map((r) => ({ ...r, paidPaise: r.paidPaise ?? 0 })))
    const again = allocate(6500, afterReverse)
    expect(again).toEqual(first)
    for (const r of rows) {
      expect(rowAfter(r, [...first.allocations, ...reverse(first.allocations)], '2026-01-15'))
        .toEqual(rowAfter(r, [], '2026-01-15'))
    }
  })
})

describe('P4-07 rowAfter: status and IST dates', () => {
  const row: LedgerRow = { id: 'r', dueOn: '2026-12-19', amountPaise: 1000 }
  // 2026-12-19 18:29:59.999Z = 2026-12-19 23:59:59.999 IST; 18:30:00Z = 2026-12-20 00:00 IST
  const before = Date.UTC(2026, 11, 19, 18, 29, 59, 999)
  const at = Date.UTC(2026, 11, 19, 18, 30, 0, 0)

  it('istToday flips at 18:30 UTC', () => {
    expect(istToday(before)).toBe('2026-12-19')
    expect(istToday(at)).toBe('2026-12-20')
  })

  it('istToday at IST year and month end', () => {
    expect(istToday(Date.UTC(2026, 11, 31, 18, 29))).toBe('2026-12-31')
    expect(istToday(Date.UTC(2026, 11, 31, 18, 30))).toBe('2027-01-01')
    expect(istToday(Date.UTC(2027, 1, 28, 18, 30))).toBe('2027-03-01')
  })

  it('not overdue on the due day itself (IST), overdue from the next IST day', () => {
    expect(rowAfter(row, [], istToday(before)).status).toBe('Pending')
    expect(rowAfter(row, [], istToday(at)).status).toBe('Overdue')
  })

  it('a UTC date that is still the due day would be wrong: 2026-12-19T20:00Z is already overdue in IST', () => {
    expect(rowAfter(row, [], istToday(Date.UTC(2026, 11, 19, 20, 0))).status).toBe('Overdue')
  })

  it('Partial before due, Overdue (not Partial) after due when part paid', () => {
    const a: Allocation[] = [{ rowId: 'r', amountPaise: 1 }]
    expect(rowAfter(row, a, '2026-12-19')).toEqual({ paidPaise: 1, balancePaise: 999, status: 'Partial' })
    expect(rowAfter(row, a, '2026-12-20').status).toBe('Overdue')
  })

  it('Paid when balance reaches zero, even past due; overpayment clamps balance at 0', () => {
    expect(rowAfter(row, [{ rowId: 'r', amountPaise: 1000 }], '2027-06-01')).toEqual({ paidPaise: 1000, balancePaise: 0, status: 'Paid' })
    expect(rowAfter(row, [{ rowId: 'r', amountPaise: 1500 }], '2026-01-01').balancePaise).toBe(0)
  })

  it('ignores allocations for other rows; counts existing paidPaise', () => {
    const r2 = { ...row, paidPaise: 400 }
    expect(rowAfter(r2, [{ rowId: 'other', amountPaise: 600 }], '2026-12-01')).toEqual({ paidPaise: 400, balancePaise: 600, status: 'Partial' })
  })

  it('reversal back to zero returns to Pending', () => {
    const a: Allocation[] = [{ rowId: 'r', amountPaise: 1000 }]
    expect(rowAfter(row, [...a, ...reverse(a)], '2026-12-01').status).toBe('Pending')
  })

  it('zero-amount row is Paid', () => {
    expect(rowAfter({ id: 'z', dueOn: '2026-01-01', amountPaise: 0 }, [], '2026-12-01').status).toBe('Paid')
  })
})

describe('P4-07 ageing', () => {
  const today = '2026-12-31'
  const due = (days: number) => new Date((dayNumber(today) - days) * 86_400_000).toISOString().slice(0, 10)
  const at = (days: number, track?: 'ats' | 'atb'): LedgerRow => ({ id: `d${days}`, dueOn: due(days), amountPaise: 100, track })
  const bucketOf = (days: number, bounds?: number[]) => {
    const b = ageing([at(days)], today, bounds)
    return b.find((x) => x.total > 0)?.label ?? null
  }

  it('default buckets and labels', () => {
    expect(ageing([], today).map((b) => [b.label, b.fromDays, b.toDays])).toEqual([
      ['0-30', 0, 30], ['31-60', 31, 60], ['61-90', 61, 90], ['90+', 91, null],
    ])
  })

  it('boundaries 30/31, 60/61, 90/91', () => {
    expect(bucketOf(30)).toBe('0-30')
    expect(bucketOf(31)).toBe('31-60')
    expect(bucketOf(60)).toBe('31-60')
    expect(bucketOf(61)).toBe('61-90')
    expect(bucketOf(90)).toBe('61-90')
    expect(bucketOf(91)).toBe('90+')
    expect(bucketOf(10_000)).toBe('90+')
  })

  it('only overdue balances are aged: due today and future are excluded, 1 day past due is included', () => {
    expect(bucketOf(0)).toBeNull()
    expect(bucketOf(-5)).toBeNull()
    expect(bucketOf(1)).toBe('0-30')
  })

  it('paid and zero balances are excluded', () => {
    const b = ageing([{ ...at(40), paidPaise: 100 }, { ...at(40), paidPaise: 150 }, { ...at(40), amountPaise: 0 }], today)
    expect(b.every((x) => x.total === 0)).toBe(true)
  })

  it('ages the outstanding balance, not the row amount', () => {
    const b = ageing([{ ...at(45), amountPaise: 1000, paidPaise: 999 }], today)
    expect(b[1].total).toBe(1)
  })

  it('unsorted, duplicated, negative, zero and fractional bounds are cleaned', () => {
    const b = ageing([], today, [90, 30, -10, 60, 30, 0, 45.5])
    expect(b.map((x) => x.label)).toEqual(['0-30', '31-60', '61-90', '90+'])
    expect(bucketOf(31, [90, 30, 60, 30])).toBe('31-60')
  })

  it('empty or all-invalid bounds give a single open bucket holding everything overdue', () => {
    for (const bounds of [[], [-1, 0]]) {
      const b = ageing([at(1), at(500)], today, bounds)
      expect(b).toHaveLength(1)
      expect(b[0]).toMatchObject({ toDays: null, fromDays: 1, total: 200 })
    }
  })

  it('custom single bound [7]', () => {
    expect(bucketOf(7, [7])).toBe('0-7')
    expect(bucketOf(8, [7])).toBe('7+')
  })

  it('ATS/ATB split follows track; missing track counts as ATS; totals reconcile', () => {
    const b = ageing([at(10, 'ats'), at(10, 'atb'), at(10), { ...at(70, 'atb'), amountPaise: CR50 }], today)
    expect(b[0]).toMatchObject({ ats: 200, atb: 100, total: 300 })
    expect(b[2]).toMatchObject({ ats: 0, atb: CR50, total: CR50 })
    for (const x of b) expect(x.ats + x.atb).toBe(x.total)
    expect(b.reduce((s, x) => s + x.total, 0)).toBe(300 + CR50)
  })

  it('across a leap day: 2028-03-31 minus 2028-02-29 is 31 days', () => {
    const b = ageing([{ id: 'l', dueOn: '2028-02-29', amountPaise: 1 }], '2028-03-31')
    expect(b.find((x) => x.total)!.label).toBe('31-60')
  })

  // BUG: receiptLib.ts:70-72. A row without dueOn gives days = NaN; `days < 1` is false so it is not skipped,
  // and find() falls through to the open bucket, so an undated row is reported as 90+ overdue.
  // (rowAfter at line 54 treats the same row as not overdue.) Fix: `if (bal <= 0 || !Number.isFinite(days) || days < 1) continue`.
  it('BUG: a row without dueOn is not aged as 90+', () => {
    const b = ageing([{ id: 'u', amountPaise: 100 } as unknown as LedgerRow], today)
    expect(b.every((x) => x.total === 0)).toBe(true)
  })
})

describe('P4-08 planDemand', () => {
  it('certified AND already demanded is skipped as demanded', () => {
    const p = planDemand([{ id: 'r', balancePaise: 100, needsCertification: true }], ['r'], ['r'])
    expect(p).toEqual({ eligible: [], skipped: [{ id: 'r', reason: 'demanded' }] })
  })

  it('needsCertification without certificate is never eligible, even if demanded list is empty', () => {
    const p = planDemand([{ id: 'r', balancePaise: 100, needsCertification: true }], [], [])
    expect(p.skipped).toEqual([{ id: 'r', reason: 'needs-certificate' }])
  })

  it('a certificate for another row does not unlock this one', () => {
    const p = planDemand([{ id: 'r', balancePaise: 100, needsCertification: true }], ['r2', 'R'], [])
    expect(p.eligible).toEqual([])
  })

  it('needsCertification with certificate is eligible; certificate on a row without the flag is harmless', () => {
    const p = planDemand([
      { id: 'a', balancePaise: 1, needsCertification: true },
      { id: 'b', balancePaise: 1 },
    ], new Set(['a', 'b']), new Set())
    expect(p.eligible.map((r) => r.id)).toEqual(['a', 'b'])
  })

  it('settled (zero or negative balance) wins over the other reasons', () => {
    const p = planDemand([
      { id: 'z', balancePaise: 0, needsCertification: true },
      { id: 'n', balancePaise: -5 },
    ], [], ['z', 'n'])
    expect(p.skipped).toEqual([{ id: 'z', reason: 'settled' }, { id: 'n', reason: 'settled' }])
  })

  it('1-paisa balance is eligible; empty rows give an empty plan', () => {
    expect(planDemand([{ id: 'p', balancePaise: 1 }], [], []).eligible).toHaveLength(1)
    expect(planDemand([], ['x'], ['y'])).toEqual({ eligible: [], skipped: [] })
  })

  it('accepts any iterable (generator) for the id lists', () => {
    function* ids() { yield 'r' }
    expect(planDemand([{ id: 'r', balancePaise: 1 }], [], ids()).skipped[0].reason).toBe('demanded')
  })

  it('ids with colons are matched exactly', () => {
    const p = planDemand([{ id: 'bk:1', balancePaise: 1 }, { id: 'bk', balancePaise: 1 }], [], ['bk:1'])
    expect(p.eligible.map((r) => r.id)).toEqual(['bk'])
  })
})

describe('P4-08 reminderDates / reminderKey / dueReminders', () => {
  it('offset 0 before and after collapse to a single a0 reminder', () => {
    expect(reminderDates('2026-12-20', { before: [0], after: [0] })).toEqual([
      { offset: 'a0', date: '2026-12-20' },
    ])
  })

  it('negative, fractional and duplicate offsets are dropped/deduped', () => {
    expect(reminderDates('2026-12-20', { before: [-1, 3, 3, 1.5], after: [-7, 2, 2] })).toEqual([
      { offset: 'b3', date: '2026-12-17' }, { offset: 'a2', date: '2026-12-22' },
    ])
  })

  it('empty offsets give no reminders', () => {
    expect(reminderDates('2026-12-20', { before: [], after: [] })).toEqual([])
  })

  it('across month end, year end and leap day (calendar days, IST date strings)', () => {
    expect(reminderDates('2026-03-01', { before: [1], after: [] })[0].date).toBe('2026-02-28')
    expect(reminderDates('2028-03-01', { before: [1], after: [] })[0].date).toBe('2028-02-29')
    expect(reminderDates('2026-12-30', { before: [], after: [3] })[0].date).toBe('2027-01-02')
    expect(reminderDates('2026-01-31', { before: [], after: [30] })[0].date).toBe('2026-03-02')
  })

  it('sorted by date: before offsets descending, then after', () => {
    expect(reminderDates('2026-12-20', { before: [1, 7], after: [14, 3] }).map((r) => r.offset))
      .toEqual(['b7', 'b1', 'a3', 'a14'])
  })

  it('reminderKey is demandId:offset; colon ids cannot collide because offsets are b<N>/a<N>', () => {
    expect(reminderKey('D1', 'b3')).toBe('D1:b3')
    const keysA = reminderDates('2026-12-20', { before: [3], after: [1] }).map((r) => reminderKey('x:a1', r.offset))
    const keysB = reminderDates('2026-12-20', { before: [3], after: [1] }).map((r) => reminderKey('x', r.offset))
    expect(keysA.filter((k) => keysB.includes(k))).toEqual([])
  })

  it('dueReminders: includes today, excludes tomorrow, one per offset', () => {
    const r = dueReminders('D', '2026-12-20', { before: [3, 3, 0], after: [1] }, '2026-12-20', [])
    expect(r.map((x) => x.key)).toEqual(['D:b3', 'D:b0'])
  })

  it('dueReminders dedupes by key: already-sent keys never repeat, later runs only add new ones', () => {
    const off = { before: [3], after: [1, 5] }
    const day1 = dueReminders('D', '2026-12-20', off, '2026-12-21', [])
    expect(day1.map((x) => x.key)).toEqual(['D:b3', 'D:a1'])
    const sent = day1.map((x) => x.key)
    expect(dueReminders('D', '2026-12-20', off, '2026-12-21', sent)).toEqual([])
    expect(dueReminders('D', '2026-12-20', off, '2026-12-31', sent).map((x) => x.key)).toEqual(['D:a5'])
  })

  it('sent keys from another demand (even a colon-prefixed one) do not suppress', () => {
    const r = dueReminders('bk:1', '2026-12-20', { before: [0], after: [] }, '2026-12-20', ['bk:b0', 'bk:1:b1'])
    expect(r.map((x) => x.key)).toEqual(['bk:1:b0'])
  })
})

describe('P4-09 forecast', () => {
  it('weekStart is the ISO Monday, across year boundaries', () => {
    expect(weekStart('2026-01-01')).toBe('2025-12-29') // Thursday
    expect(weekStart('2025-12-28')).toBe('2025-12-22') // Sunday belongs to previous Monday
    expect(weekStart('2025-12-29')).toBe('2025-12-29') // Monday
    expect(weekStart('2027-01-03')).toBe('2026-12-28') // Sunday
    expect(weekStart('2027-01-04')).toBe('2027-01-04') // Monday
    expect(weekStart('2028-02-29')).toBe('2028-02-28')
  })

  const today = '2026-12-28'
  const rows: ForecastRow[] = [
    { id: 'od', dueOn: '2026-12-27', balancePaise: 999 }, // overdue (yesterday)
    { id: 'td', dueOn: '2026-12-28', balancePaise: 100 }, // due today: not overdue
    { id: 'ye', dueOn: '2026-12-31', balancePaise: 200, needsCertification: true }, // uncertified
    { id: 'ny', dueOn: '2027-01-01', balancePaise: 300, needsCertification: true, certified: true },
    { id: 'pd', dueOn: '2027-01-02', balancePaise: 0 },
  ]

  it('by week: year-boundary week groups Dec and Jan rows under one Monday; overdue and settled excluded', () => {
    expect(forecastByWeek(rows, today)).toEqual([
      { key: '2026-12-28', certifiedPaise: 400, uncertifiedPaise: 200, totalPaise: 600 },
    ])
  })

  it('by month: 31 Dec and 1 Jan fall in different month keys', () => {
    expect(forecastByMonth(rows, today)).toEqual([
      { key: '2026-12', certifiedPaise: 100, uncertifiedPaise: 200, totalPaise: 300 },
      { key: '2027-01', certifiedPaise: 300, uncertifiedPaise: 0, totalPaise: 300 },
    ])
  })

  it('month key follows the IST date string at month end (istToday at 18:30Z on the 31st is next month)', () => {
    const t = istToday(Date.UTC(2026, 11, 31, 18, 30))
    expect(t).toBe('2027-01-01')
    expect(forecastByMonth(rows, t).map((b) => b.key)).toEqual(['2027-01'])
  })

  it('empty input gives empty forecasts', () => {
    expect(forecastByWeek([], today)).toEqual([])
    expect(forecastByMonth([], today)).toEqual([])
    expect(overdueByOwner([], today)).toEqual([])
  })

  it('buckets are sorted ascending by key regardless of input order', () => {
    const r: ForecastRow[] = [
      { id: '1', dueOn: '2027-03-10', balancePaise: 1 },
      { id: '2', dueOn: '2027-01-10', balancePaise: 1 },
      { id: '3', dueOn: '2027-02-10', balancePaise: 1 },
      { id: '4', dueOn: '2027-01-11', balancePaise: 1 },
    ]
    expect(forecastByMonth(r, today).map((b) => [b.key, b.totalPaise])).toEqual([['2027-01', 2], ['2027-02', 1], ['2027-03', 1]])
    expect(forecastByMonth([...r].reverse(), today)).toEqual(forecastByMonth(r, today))
  })

  it('certified + uncertified = total for every bucket, large amounts exact', () => {
    const r: ForecastRow[] = [
      { id: 'a', dueOn: '2027-01-05', balancePaise: CR50, needsCertification: true },
      { id: 'b', dueOn: '2027-01-06', balancePaise: CR50 + 1 },
    ]
    for (const b of [...forecastByWeek(r, today), ...forecastByMonth(r, today)]) {
      expect(b.certifiedPaise + b.uncertifiedPaise).toBe(b.totalPaise)
      expect(b.totalPaise).toBe(2 * CR50 + 1)
    }
  })

  // BUG: collectionForecastLib.ts:78-79. A row without dueOn is not skipped (`undefined < today` is false) and
  // keyOf(undefined) throws (weekStart: RangeError from toISOString; month: undefined.slice), so one bad row
  // breaks the whole forecast. Fix: `if (r.balancePaise <= 0 || !r.dueOn || r.dueOn < today) continue` (or an 'undated' bucket).
  it('BUG: a row without dueOn does not crash the forecast', () => {
    const bad = [{ id: 'u', balancePaise: 100 } as unknown as ForecastRow]
    expect(() => forecastByWeek(bad, today)).not.toThrow()
    expect(() => forecastByMonth(bad, today)).not.toThrow()
  })
})

describe('P4-09 overdueByOwner', () => {
  const today = '2026-12-20'
  it('excludes due-today and future rows and settled rows; groups unassigned (missing or empty email)', () => {
    const r: ForecastRow[] = [
      { id: '1', dueOn: '2026-12-19', balancePaise: 100, ownerEmail: 'a@x' },
      { id: '2', dueOn: '2026-12-20', balancePaise: 999, ownerEmail: 'a@x' },
      { id: '3', dueOn: '2026-12-01', balancePaise: 50 },
      { id: '4', dueOn: '2026-12-01', balancePaise: 25, ownerEmail: '' },
      { id: '5', dueOn: '2026-12-01', balancePaise: 0, ownerEmail: 'b@x' },
    ]
    expect(overdueByOwner(r, today)).toEqual([
      { owner: 'a@x', count: 1, paise: 100 },
      { owner: 'unassigned', count: 2, paise: 75 },
    ])
  })

  it('sorted by paise desc, ties by owner asc, independent of input order', () => {
    const r: ForecastRow[] = [
      { id: '1', dueOn: '2026-12-01', balancePaise: 10, ownerEmail: 'c@x' },
      { id: '2', dueOn: '2026-12-01', balancePaise: 10, ownerEmail: 'a@x' },
      { id: '3', dueOn: '2026-12-01', balancePaise: 20, ownerEmail: 'b@x' },
      { id: '4', dueOn: '2026-12-01', balancePaise: 10 },
    ]
    const want = ['b@x', 'a@x', 'c@x', 'unassigned']
    expect(overdueByOwner(r, today).map((o) => o.owner)).toEqual(want)
    expect(overdueByOwner([...r].reverse(), today).map((o) => o.owner)).toEqual(want)
  })

  // BUG: collectionForecastLib.ts:98. `undefined >= today` is false, so a row without dueOn is counted as overdue.
  // Fix: `if (r.balancePaise <= 0 || !r.dueOn || r.dueOn >= today) continue`.
  it('BUG: a row without dueOn is not counted as overdue', () => {
    expect(overdueByOwner([{ id: 'u', balancePaise: 100 } as unknown as ForecastRow], today)).toEqual([])
  })
})

describe('Decisions Q2/Q7: opening and TDS (26QB) receipts are ordinary receipts', () => {
  const rows: LedgerRow[] = [
    { id: 'm1', dueOn: '2026-01-01', amountPaise: 10_000 },
    { id: 'm2', dueOn: '2026-02-01', amountPaise: 10_000 },
  ]
  const receipts = [
    { no: 'OPEN-1', opening: true, mode: 'Cheque', amountPaise: 9_900 },
    { no: 'R-1', opening: false, mode: 'TDS (26QB)', amountPaise: 100, challanRef: 'C123' },
    { no: 'R-2', opening: false, mode: 'NEFT', amountPaise: 5_000 },
  ]

  it('opening receipt allocates exactly like a normal receipt of the same amount', () => {
    expect(allocate(receipts[0].amountPaise, rows)).toEqual(allocate(9_900, rows))
  })

  it('TDS (26QB) receipt reduces the balance; sequence opening -> TDS -> NEFT settles m1 and part of m2', () => {
    let cur = rows
    const all: Allocation[] = []
    for (const rc of receipts) {
      const r = allocate(rc.amountPaise, cur)
      expect(r.advancePaise).toBe(0)
      all.push(...r.allocations)
      cur = apply(cur, r.allocations)
    }
    expect(rowAfter(rows[0], all, '2026-01-15')).toEqual({ paidPaise: 10_000, balancePaise: 0, status: 'Paid' })
    expect(rowAfter(rows[1], all, '2026-01-15')).toEqual({ paidPaise: 5_000, balancePaise: 5_000, status: 'Partial' })
    expect(outstandingPaise(cur[0]) + outstandingPaise(cur[1])).toBe(20_000 - 15_000)
    expect(ageing(cur, '2026-02-02')[0].total).toBe(5_000)
  })
})
