import { describe, expect, it } from 'vitest'
import { suggestIncentive } from './kpi'

// A15: incentive suggestion from the person's booking deals created in the period (IST), never applied automatically.
const RANGE = { start: '2026-12-01', end: '2026-12-31' }
const STAGES = ['Token Paid', 'Agreement']
const RULE = { perDeal: 10_000, percentOfValue: 1 }
const ts = (iso: string) => ({ toDate: () => new Date(iso) })
const deal = (extra: Record<string, unknown> = {}) => ({ execEmail: 'ravi@x.com', stage: 'Token Paid', value: 1_000_000, created: '2026-12-10T10:00:00.000Z', ...extra })

describe('A15 suggestIncentive', () => {
  it('per-booking + percent of value', () => {
    expect(suggestIncentive([deal(), deal({ value: 2_000_000 })], 'ravi@x.com', RANGE, STAGES, RULE)).toEqual({ amount: 20_000 + 30_000, deals: 2 })
  })

  it('execEmail match is case- and space-insensitive', () => {
    expect(suggestIncentive([deal({ execEmail: ' Ravi@X.com ' })], 'RAVI@x.com ', RANGE, STAGES, RULE).deals).toBe(1)
  })

  it('other people, non-booking stages and missing stage are ignored', () => {
    const deals = [deal({ execEmail: 'meera@x.com' }), deal({ stage: 'Negotiation' }), deal({ stage: undefined }), deal({ execEmail: undefined })]
    expect(suggestIncentive(deals, 'ravi@x.com', RANGE, STAGES, RULE)).toEqual({ amount: 0, deals: 0 })
  })

  it('empty email never matches deals without an execEmail', () => {
    expect(suggestIncentive([deal({ execEmail: '' })], '', RANGE, STAGES, RULE)).toEqual({ amount: 0, deals: 0 })
  })

  it.each([
    ['IST start: 30 Nov 18:30Z is 1 Dec 00:00 IST (in)', '2026-11-30T18:30:00.000Z', 1],
    ['30 Nov 18:29Z is 30 Nov 23:59 IST (out)', '2026-11-30T18:29:00.000Z', 0],
    ['31 Dec 18:29Z is 31 Dec 23:59 IST (in)', '2026-12-31T18:29:00.000Z', 1],
    ['31 Dec 18:30Z is 1 Jan IST (out)', '2026-12-31T18:30:00.000Z', 0],
  ])('%s', (_label, created, count) => {
    expect(suggestIncentive([deal({ created })], 'ravi@x.com', RANGE, STAGES, RULE).deals).toBe(count)
    expect(suggestIncentive([deal({ created: ts(created) })], 'ravi@x.com', RANGE, STAGES, RULE).deals).toBe(count)
  })

  it.each([['missing', undefined], ['garbage', 'not a date'], ['number', 1765000000000], ['empty', '']])('created %s is not counted and does not throw', (_label, created) => {
    expect(suggestIncentive([deal({ created })], 'ravi@x.com', RANGE, STAGES, RULE)).toEqual({ amount: 0, deals: 0 })
  })

  it('date-only created on the boundary counts', () => {
    expect(suggestIncentive([deal({ created: '2026-12-31' })], 'ravi@x.com', RANGE, STAGES, RULE).deals).toBe(1)
  })

  it('zero bookings -> zero, even with a percentage rule', () => {
    expect(suggestIncentive([], 'ravi@x.com', RANGE, STAGES, RULE)).toEqual({ amount: 0, deals: 0 })
  })

  it('non-numeric or NaN values add nothing to the percentage part', () => {
    expect(suggestIncentive([deal({ value: '1000000' }), deal({ value: NaN })], 'ravi@x.com', RANGE, STAGES, RULE)).toEqual({ amount: 20_000, deals: 2 })
  })

  it('negative rules are clamped to 0', () => {
    expect(suggestIncentive([deal()], 'ravi@x.com', RANGE, STAGES, { perDeal: -500, percentOfValue: -2 })).toEqual({ amount: 0, deals: 1 })
  })

  it('NaN rule does not produce NaN', () => {
    expect(Number.isNaN(suggestIncentive([deal()], 'ravi@x.com', RANGE, STAGES, { perDeal: NaN, percentOfValue: 1 }).amount)).toBe(false)
  })

  it('never mutates the input deals (suggestion only)', () => {
    const deals = [deal()]
    const before = JSON.stringify(deals)
    suggestIncentive(deals, 'ravi@x.com', RANGE, STAGES, RULE)
    expect(JSON.stringify(deals)).toBe(before)
  })
})
