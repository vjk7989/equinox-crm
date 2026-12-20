import { describe, expect, it } from 'vitest'
import { allocate, applyAdvance, trackSplit, type LedgerRow } from './receiptLib'

const rows: LedgerRow[] = [
  { id: 'a1', dueOn: '2026-10-01', amountPaise: 3000, track: 'ats' },
  { id: 'b1', dueOn: '2026-09-01', amountPaise: 4000, track: 'atb' },
  { id: 'u1', dueOn: '2026-08-01', amountPaise: 1000 },
  { id: 'a2', dueOn: '2026-11-01', amountPaise: 2000, track: 'ats', paidPaise: 500 },
]
describe('allocate with track', () => {
  it('only rows of the track take money; untracked excluded', () => {
    const r = allocate(10_000, rows, 'oldest-due', { track: 'ats' })
    expect(r.allocations).toEqual([{ rowId: 'a1', amountPaise: 3000 }, { rowId: 'a2', amountPaise: 1500 }])
    expect(r.advancePaise).toBe(5500)
  })
})
describe('allocate with targets', () => {
  it('targets first, rest by order, excess to advance', () => {
    const r = allocate(5000, rows, 'oldest-due', { targets: [{ rowId: 'a1', amountPaise: 2000 }] })
    expect(r.allocations).toEqual([{ rowId: 'a1', amountPaise: 2000 }, { rowId: 'u1', amountPaise: 1000 }, { rowId: 'b1', amountPaise: 2000 }])
    expect(r.allocations.reduce((s, a) => s + a.amountPaise, 0) + r.advancePaise).toBe(5000)
  })
  it('rest fills the targeted row too once other rows are done', () => {
    const r = allocate(9000, rows, 'oldest-due', { targets: [{ rowId: 'a1', amountPaise: 1000 }] })
    expect(r.allocations.find((a) => a.rowId === 'a1')?.amountPaise).toBe(3000)
    expect(r.advancePaise).toBe(0)
  })
  it('throws on unknown row, over outstanding, over-sum, wrong track', () => {
    expect(() => allocate(5000, rows, 'oldest-due', { targets: [{ rowId: 'zz', amountPaise: 1 }] })).toThrow()
    expect(() => allocate(9000, rows, 'oldest-due', { targets: [{ rowId: 'a2', amountPaise: 1501 }] })).toThrow()
    expect(() => allocate(1000, rows, 'oldest-due', { targets: [{ rowId: 'a1', amountPaise: 600 }, { rowId: 'b1', amountPaise: 600 }] })).toThrow()
    expect(() => allocate(1000, rows, 'oldest-due', { track: 'atb', targets: [{ rowId: 'a1', amountPaise: 1 }] })).toThrow()
  })
})
describe('trackSplit', () => {
  it('splits exactly into ats, atb, none', () => {
    const r = allocate(10_500, rows)
    expect(trackSplit(r.allocations, rows)).toEqual({ ats: 4500, atb: 4000, none: 1000 })
  })
})
describe('applyAdvance', () => {
  it('applies advance to a track, remainder stays advance', () => {
    const r = applyAdvance(5000, rows, 'schedule', 'atb')
    expect(r.allocations).toEqual([{ rowId: 'b1', amountPaise: 4000 }])
    expect(r.advancePaise).toBe(1000)
  })
})
