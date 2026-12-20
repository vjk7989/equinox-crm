import { describe, expect, it } from 'vitest'
import { allocate, applyAdvance, outstandingPaise, trackSplit, type LedgerRow } from './receiptLib'

const rng = (seed: number) => () => ((seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648)

const rows: LedgerRow[] = [
  { id: 'a1', dueOn: '2026-10-01', amountPaise: 3000, track: 'ats' },
  { id: 'b1', dueOn: '2026-09-01', amountPaise: 4000, track: 'atb' },
  { id: 'u1', dueOn: '2026-08-01', amountPaise: 1000 },
  { id: 'a2', dueOn: '2026-11-01', amountPaise: 2000, track: 'ats', paidPaise: 500 },
]

// Plain greedy oldest-due fill (stable on ties): the behaviour callers relied on before opts existed.
function reference(amount: number, rs: LedgerRow[], order: 'oldest-due' | 'schedule') {
  const open = rs.map((r, i) => ({ r, i })).filter(({ r }) => outstandingPaise(r) > 0)
  if (order === 'oldest-due') open.sort((a, b) => (a.r.dueOn < b.r.dueOn ? -1 : a.r.dueOn > b.r.dueOn ? 1 : a.i - b.i))
  let left = amount
  const allocations: { rowId: string; amountPaise: number }[] = []
  for (const { r } of open) {
    if (left <= 0) break
    const take = Math.min(left, outstandingPaise(r))
    allocations.push({ rowId: r.id, amountPaise: take })
    left -= take
  }
  return { allocations, advancePaise: left }
}

describe('allocate targets', () => {
  it('a target equal to the outstanding fills the row and order skips it', () => {
    const r = allocate(5000, rows, 'oldest-due', { targets: [{ rowId: 'a2', amountPaise: 1500 }] })
    expect(r.allocations).toEqual([{ rowId: 'a2', amountPaise: 1500 }, { rowId: 'u1', amountPaise: 1000 }, { rowId: 'b1', amountPaise: 2500 }])
    expect(r.advancePaise).toBe(0)
  })
  it('one paise over the outstanding throws', () => {
    expect(() => allocate(5000, rows, 'oldest-due', { targets: [{ rowId: 'a2', amountPaise: 1501 }] })).toThrow(/exceeds outstanding/)
  })
  it('split targets on the same row summing over the outstanding throw', () => {
    expect(() => allocate(5000, rows, 'oldest-due', { targets: [{ rowId: 'a2', amountPaise: 1000 }, { rowId: 'a2', amountPaise: 501 }] })).toThrow(/exceeds outstanding/)
  })
  it('targets summing exactly to the amount: no order allocation, no advance', () => {
    const r = allocate(2500, rows, 'oldest-due', { targets: [{ rowId: 'a1', amountPaise: 1000 }, { rowId: 'b1', amountPaise: 1500 }] })
    expect(r.allocations).toEqual([{ rowId: 'a1', amountPaise: 1000 }, { rowId: 'b1', amountPaise: 1500 }])
    expect(r.advancePaise).toBe(0)
  })
  it('targets one paise over the amount throw', () => {
    expect(() => allocate(2499, rows, 'oldest-due', { targets: [{ rowId: 'a1', amountPaise: 1000 }, { rowId: 'b1', amountPaise: 1500 }] })).toThrow(/exceed the receipt/)
  })
  it('targets plus order, remainder becomes advance; partly targeted row is topped up', () => {
    const r = allocate(20_000, rows, 'oldest-due', { targets: [{ rowId: 'a1', amountPaise: 1000 }] })
    expect(r.allocations).toEqual([{ rowId: 'a1', amountPaise: 3000 }, { rowId: 'u1', amountPaise: 1000 }, { rowId: 'b1', amountPaise: 4000 }, { rowId: 'a2', amountPaise: 1500 }])
    expect(r.advancePaise).toBe(10_500)
    expect(r.allocations.reduce((s, a) => s + a.amountPaise, 0) + r.advancePaise).toBe(20_000)
  })
  it('zero, negative, fractional and unknown targets throw', () => {
    expect(() => allocate(100, rows, 'oldest-due', { targets: [{ rowId: 'a1', amountPaise: 0 }] })).toThrow()
    expect(() => allocate(100, rows, 'oldest-due', { targets: [{ rowId: 'a1', amountPaise: -1 }] })).toThrow()
    expect(() => allocate(100, rows, 'oldest-due', { targets: [{ rowId: 'a1', amountPaise: 1.5 }] })).toThrow()
    expect(() => allocate(100, rows, 'oldest-due', { targets: [{ rowId: 'zz', amountPaise: 1 }] })).toThrow(/unknown target/)
  })
  it('target on a fully paid row throws', () => {
    const paid: LedgerRow[] = [{ id: 'p', dueOn: '2026-01-01', amountPaise: 100, paidPaise: 100 }]
    expect(() => allocate(1, paid, 'oldest-due', { targets: [{ rowId: 'p', amountPaise: 1 }] })).toThrow(/exceeds outstanding/)
  })
  it('empty targets array = no targets', () => {
    expect(allocate(7777, rows, 'oldest-due', { targets: [] })).toEqual(allocate(7777, rows, 'oldest-due'))
  })
})

describe('allocate track', () => {
  it('untracked and other-track rows are excluded; excess is advance', () => {
    const r = allocate(100_000, rows, 'schedule', { track: 'atb' })
    expect(r.allocations).toEqual([{ rowId: 'b1', amountPaise: 4000 }])
    expect(r.advancePaise).toBe(96_000)
  })
  it('a target on an untracked row under a track throws', () => {
    expect(() => allocate(1000, rows, 'oldest-due', { track: 'ats', targets: [{ rowId: 'u1', amountPaise: 500 }] })).toThrow(/unknown target/)
  })
  it('track with no matching rows: everything is advance', () => {
    const only = rows.filter((r) => r.track !== 'atb')
    expect(allocate(500, only, 'oldest-due', { track: 'atb' })).toEqual({ allocations: [], advancePaise: 500 })
  })
  it('row validation still runs on rows outside the track', () => {
    expect(() => allocate(1, [...rows, { id: 'bad', dueOn: '2026-01-01', amountPaise: -5 }], 'oldest-due', { track: 'ats' })).toThrow()
  })
})

describe('allocate without opts is unchanged', () => {
  it('random ledgers: no 4th argument == {} == undefined == plain greedy reference', () => {
    const r = rng(11)
    for (let n = 0; n < 500; n++) {
      const rs: LedgerRow[] = Array.from({ length: 1 + Math.floor(r() * 8) }, (_, i) => {
        const amount = Math.floor(r() * 100_000)
        return {
          id: `r${i}`, dueOn: `2026-${String(1 + Math.floor(r() * 12)).padStart(2, '0')}-${String(1 + Math.floor(r() * 28)).padStart(2, '0')}`,
          amountPaise: amount, paidPaise: r() < 0.3 ? Math.floor(r() * amount) : undefined,
          track: r() < 0.33 ? 'ats' : r() < 0.5 ? 'atb' : undefined,
        }
      })
      const amount = Math.floor(r() * 400_000)
      for (const order of ['oldest-due', 'schedule'] as const) {
        const base = allocate(amount, rs, order)
        expect(allocate(amount, rs, order, {})).toEqual(base)
        expect(allocate(amount, rs, order, undefined)).toEqual(base)
        expect(base).toEqual(reference(amount, rs, order))
      }
    }
  })
  it('does not mutate rows or targets', () => {
    const copy = JSON.parse(JSON.stringify(rows))
    const targets = [{ rowId: 'a1', amountPaise: 100 }]
    allocate(9000, rows, 'oldest-due', { targets })
    expect(rows).toEqual(copy)
    expect(targets).toEqual([{ rowId: 'a1', amountPaise: 100 }])
  })
})

describe('applyAdvance', () => {
  it('more advance than outstanding: rows filled, rest stays advance', () => {
    const r = applyAdvance(50_000, rows)
    expect(r.allocations.reduce((s, a) => s + a.amountPaise, 0)).toBe(9500)
    expect(r.advancePaise).toBe(40_500)
  })
  it('zero advance: nothing allocated', () => {
    expect(applyAdvance(0, rows)).toEqual({ allocations: [], advancePaise: 0 })
    expect(applyAdvance(0, rows, 'schedule', 'ats')).toEqual({ allocations: [], advancePaise: 0 })
  })
  it('track-scoped advance only touches that track', () => {
    const r = applyAdvance(50_000, rows, 'oldest-due', 'ats')
    expect(r.allocations.map((a) => a.rowId)).toEqual(['a1', 'a2'])
    expect(r.advancePaise).toBe(45_500)
  })
  it('negative advance throws', () => {
    expect(() => applyAdvance(-1, rows)).toThrow()
  })
})

describe('trackSplit', () => {
  it('exact by track; unknown rows count as none; sum preserved', () => {
    const allocs = [{ rowId: 'a1', amountPaise: 3001 }, { rowId: 'b1', amountPaise: 7 }, { rowId: 'u1', amountPaise: 1 }, { rowId: 'ghost', amountPaise: 2 }]
    expect(trackSplit(allocs, rows)).toEqual({ ats: 3001, atb: 7, none: 3 })
  })
  it('empty input', () => {
    expect(trackSplit([], rows)).toEqual({ ats: 0, atb: 0, none: 0 })
  })
})
