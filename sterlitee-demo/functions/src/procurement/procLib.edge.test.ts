import { describe, expect, it } from 'vitest'
import { keepItems, lineAmount, MAX_PAISE, overRequisition, sanitizeProcSettings, validQty, validRate, type Line } from './procLib'

const settings = (qtyTolerancePct = 0, amountTolerancePct = 0) => sanitizeProcSettings({ qtyTolerancePct, amountTolerancePct })
const line = (itemId: string, qty: number): Line => ({ itemId, name: itemId, unitId: 'nos', qty })
const over = (qty: number, orders: number[], pct = 0) => overRequisition({ lines: [line('a', qty)], totalPaise: 100 }, orders.map(value => ({ lines: [line('a', value)], taxablePaise: 0 })), settings(pct))
const overAmount = (total: number, taxable: number[], pct = 0) => overRequisition({ lines: [line('a', 1)], totalPaise: total }, taxable.map(taxablePaise => ({ lines: [], taxablePaise })), settings(0, pct))

describe('quantities and rates', () => {
  it.each([0, -1, -0.001, NaN, Infinity, 1_000_000_001, 0.0001, 1.2345, '1', null, undefined])('refuses quantity %s', value => expect(validQty(value)).toBe(false))
  it.each([0.001, 0.1, 2.675, 1_000_000_000, 123_456.789])('accepts quantity %s', value => expect(validQty(value)).toBe(true))
  it.each([0, -1, 1.5, NaN, Infinity, MAX_PAISE + 1, '1', null])('refuses rate %s', value => expect(validRate(value)).toBe(false))
  it.each([1, MAX_PAISE])('accepts rate %s', value => expect(validRate(value)).toBe(true))
  it('rounds a line to whole paise', () => {
    expect(lineAmount(0.005, 100)).toBe(1)
    expect(lineAmount(0.004, 100)).toBe(0)
    expect(lineAmount(1.005, 1000)).toBe(1005)
    expect(lineAmount(0.001, MAX_PAISE)).toBe(MAX_PAISE / 1000)
  })
})

describe('staying within the requisition', () => {
  it('adds decimal quantities exactly', () => {
    expect(over(0.3, [0.1, 0.2])).toBe('')
    expect(over(1, Array.from({ length: 10 }, () => 0.1))).toBe('')
    expect(over(0.3, [0.1, 0.201])).toMatch(/More a/)
  })
  it('applies a quantity tolerance on both sides of its limit', () => {
    expect(over(10, [10.5], 5)).toBe('')
    expect(over(10, [10.501], 5)).not.toBe('')
    expect(over(1, [1.001], 0.1)).toBe('')
    expect(over(1, [1.002], 0.1)).not.toBe('')
  })
  it('never rounds a tolerance up', () => {
    expect(overAmount(99, [103], 5)).toBe('')
    expect(overAmount(99, [104], 5)).not.toBe('')
    expect(overAmount(10, [10, 1], 9.99)).not.toBe('')
  })
  it('sums the same item when it appears twice', () => expect(overRequisition({ lines: [line('a', 2)], totalPaise: 1 }, [{ lines: [line('a', 1.5), line('a', 1)], taxablePaise: 0 }], settings())).toMatch(/More/))
  it('refuses an unknown item, prototype names included', () => {
    for (const id of ['b', '__proto__', 'constructor']) expect(overRequisition({ lines: [line('a', 2)], totalPaise: 1 }, [{ lines: [line(id, 1)], taxablePaise: 0 }], settings())).toMatch(/not on/)
  })
  it('allows exactly the tolerated amount on large totals', () => {
    const wrong: string[] = []
    for (const tenths of [1, 3, 7, 11, 25, 33, 99]) {
      for (let total = MAX_PAISE - 200_000; total <= MAX_PAISE; total += 1000) {
        const limit = Number((BigInt(total) * BigInt(1000 + tenths)) / 1000n)
        if (overAmount(total, [limit], tenths / 10)) wrong.push(`${total} +${tenths / 10}% refuses ${limit}`)
        if (!overAmount(total, [limit + 1], tenths / 10)) wrong.push(`${total} +${tenths / 10}% allows ${limit + 1}`)
      }
    }
    expect(wrong).toEqual([])
  })
})

describe('settings', () => {
  it.each([null, undefined, 7, 'x', []])('fall back to closed defaults for %s', raw =>
    expect(sanitizeProcSettings(raw)).toMatchObject({ buyRoles: [], requestRoles: [], viewRoles: [], qtyTolerancePct: 0, amountTolerancePct: 0 }))
  it.each([-1, NaN, Infinity, '5', 100.5])('read tolerance %s as none', value => expect(settings(value as number, value as number)).toMatchObject({ qtyTolerancePct: 0, amountTolerancePct: 0 }))
  it('ignore blank and unreadable roles', () => expect(sanitizeProcSettings({ buyRoles: ['', '  ', 4, null, 'x', 'x '] }).buyRoles).toEqual(['x']))
  it('keep a removed item switched off', () => {
    const kept = keepItems([{ id: 'a', label: 'A', active: true }], [{ id: 'b', label: 'B', active: true }])
    expect(kept).toEqual([{ id: 'a', label: 'A', active: true }, { id: 'b', label: 'B', active: false }])
  })
})
