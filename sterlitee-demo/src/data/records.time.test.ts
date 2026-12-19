import { describe, expect, it } from 'vitest'
import { DEALS_STORE, UNITS_STORE } from './records'

const unit = (extra: Record<string, unknown> = {}) => ({ id: 'u1', unitNo: 'V-1', project: 'Sterlitee Regal Park', status: 'Available', ...extra })
const deal = (extra: Record<string, unknown> = {}) => ({ id: 'd1', customer: 'Asha', stage: 'Enquiry', created: '2026-12-01', ...extra })
const readUnit = (extra: Record<string, unknown>) => UNITS_STORE.fromRemote({ added: [unit(extra)] }).added[0] as Record<string, any>
const readDeal = (extra: Record<string, unknown>) => DEALS_STORE.fromRemote({ added: [deal(extra)] }).added[0] as Record<string, any>
const timesOf = (value: unknown) => {
  const row = readUnit({ block: { at: value, until: value }, restriction: { at: value } })
  return { blockAt: row.block?.at, blockUntil: row.block?.until, restrictionAt: row.restriction?.at }
}

describe('epoch-ms fields block.at, block.until, restriction.at', () => {
  it('keeps a real timestamp (about 1.8e12) untouched', () => {
    const now = Date.parse('2026-12-19T00:00:00.000Z')
    expect(timesOf(now)).toEqual({ blockAt: now, blockUntil: now, restrictionAt: now })
  })

  it.each([
    [1e12, 1e12],
    [1e12 + 1, 1e12 + 1],
    [1e14 - 1, 1e14 - 1],
    [1e14, 1e14],
    [1e14 + 1, 1e14],
    [Number.MAX_SAFE_INTEGER, 1e14],
  ])('%d is stored as %d', (input, expected) => {
    expect(timesOf(input)).toEqual({ blockAt: expected, blockUntil: expected, restrictionAt: expected })
  })

  it('zero stays zero and negatives clamp to zero', () => {
    expect(timesOf(0)).toEqual({ blockAt: 0, blockUntil: 0, restrictionAt: 0 })
    expect(timesOf(-1)).toEqual({ blockAt: 0, blockUntil: 0, restrictionAt: 0 })
    expect(timesOf(-1.8e12)).toEqual({ blockAt: 0, blockUntil: 0, restrictionAt: 0 })
  })

  it.each([
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['-Infinity', Number.NEGATIVE_INFINITY],
    ['an ISO string', '2026-12-19T00:00:00.000Z'],
    ['a numeric string', '1766102400000'],
    ['a Timestamp-like object', { seconds: 1766102400, nanoseconds: 0 }],
    ['a Timestamp-like object with toMillis', { seconds: 1766102400, nanoseconds: 0, toMillis: () => 1766102400000 }],
    ['a Date', new Date('2026-12-19T00:00:00.000Z')],
    ['null', null],
    ['a boolean', true],
  ])('%s is dropped (not converted), the rest of the object kept', (_label, value) => {
    const row = readUnit({ block: { by: 'a@x.in', at: value, until: value }, restriction: { typeId: 'Lien', at: value } })
    expect(row.block).toEqual({ by: 'a@x.in' })
    expect(row.restriction).toEqual({ typeId: 'Lien' })
  })

  it('a fractional timestamp is kept as is (no rounding)', () => {
    expect(timesOf(1766102400000.5).blockAt).toBe(1766102400000.5)
  })

  it('block.extensions is a plain number and keeps the 1e12 cap', () => {
    const row = readUnit({ block: { extensions: 1e12 + 1, at: 1e12 + 1 } })
    expect(row.block).toEqual({ extensions: 1e12, at: 1e12 + 1 })
  })

  it('the clamp also applies when a record update comes from the server', () => {
    const doc = UNITS_STORE.fromRemote({ added: [], updated: { u1: { block: { at: 1e14 + 1, until: 5e13 } } }, removed: [] })
    expect(doc.updated.u1).toEqual({ block: { at: 1e14, until: 5e13 } })
  })

  it('client writes still strip the server-only time fields', () => {
    const added = UNITS_STORE.add(UNITS_STORE.empty, unit({ block: { at: 5e13 }, restriction: { at: 5e13 } }))
    expect(added.added[0]).not.toHaveProperty('block')
    expect(added.added[0]).not.toHaveProperty('restriction')
    expect(UNITS_STORE.patch(UNITS_STORE.empty, 'u1', { block: { at: 5e13 } })).toBe(UNITS_STORE.empty)
  })
})

describe('money and area fields keep the 1e12 cap', () => {
  it.each([
    [1e12, 1e12],
    [1e12 + 1, 1e12],
    [1e14, 1e12],
    [-5, 0],
  ])('ownerSharePct and approvedDiscount: %d becomes %d', (input, expected) => {
    expect(readUnit({ ownerSharePct: input }).ownerSharePct).toBe(expected)
    expect(readDeal({ approvedDiscount: input }).approvedDiscount).toBe(expected)
  })

  it('ownerSharePct and approvedDiscount drop NaN and strings', () => {
    expect(readUnit({ ownerSharePct: Number.NaN })).not.toHaveProperty('ownerSharePct')
    expect(readUnit({ ownerSharePct: '60' })).not.toHaveProperty('ownerSharePct')
    expect(readDeal({ approvedDiscount: Number.NaN })).not.toHaveProperty('approvedDiscount')
    expect(readDeal({ approvedDiscount: '40000' })).not.toHaveProperty('approvedDiscount')
  })

  it('price, carpet, plotArea and deal value cap at 1e12', () => {
    const row = readUnit({ price: 1e14, carpet: 1e12 + 1, plotArea: 1e13 })
    expect([row.price, row.carpet, row.plotArea]).toEqual([1e12, 1e12, 1e12])
    expect(readDeal({ value: 1e14 }).value).toBe(1e12)
  })

  it('rate override value caps at 1e12', () => {
    expect(readUnit({ baseRateOverride: { basis: 'sqft', value: 1e14 } }).baseRateOverride).toEqual({ basis: 'sqft', value: 1e12 })
  })
})
