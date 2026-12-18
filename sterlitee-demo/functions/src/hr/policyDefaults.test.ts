import { describe, expect, it } from 'vitest'
import { DEFAULT_CHAINS, DEFAULT_COMPOFF, DEFAULT_INCENTIVES, DEFAULT_REGULARIZE, MAX_CHAIN_STEPS, sanitizeChains, sanitizeCompOff, sanitizeIncentives, sanitizeRegularize } from './policyDefaults'
import { REQUEST_TYPES } from './types'

describe('defaults', () => {
  it('every request type has a default chain', () => {
    expect(Object.keys(DEFAULT_CHAINS).sort()).toEqual([...REQUEST_TYPES].sort())
  })

  it('comp-off: on, claim within 30 days, never expires, half days allowed', () => {
    expect(DEFAULT_COMPOFF).toEqual({ enabled: true, claimWindowDays: 30, expiryDays: 0, halfDayAllowed: true })
  })

  it('regularize: on, up to 30 days back', () => {
    expect(DEFAULT_REGULARIZE).toEqual({ enabled: true, maxDaysBack: 30 })
  })

  it('incentives: paid through payroll, in ESI/PT/TDS, not in PF', () => {
    expect(DEFAULT_INCENTIVES).toEqual({ enabled: true, label: 'Incentive', inEsi: true, inPt: true, inTds: true, inPf: false, defaultPerBooking: 10000, defaultPercent: 0 })
  })
})

describe('sanitizeChains', () => {
  it.each([undefined, null, 'x', 7, [['hr']]])('%p -> defaults', raw => {
    expect(sanitizeChains(raw)).toEqual(DEFAULT_CHAINS)
  })

  it('keeps valid steps in order', () => {
    expect(sanitizeChains({ leave: ['hr', 'manager', 'role:site-lead_2'] }).leave).toEqual(['hr', 'manager', 'role:site-lead_2'])
  })

  it('drops invalid steps: wrong case, blank role, spaces, non-strings, over-long role id', () => {
    const steps = ['Manager', 'role:', 'role:a b', 5, null, `role:${'r'.repeat(61)}`, `role:${'r'.repeat(60)}`, 'admin']
    expect(sanitizeChains({ advance: steps }).advance).toEqual([`role:${'r'.repeat(60)}`, 'admin'])
  })

  it('a type with no valid step falls back to its default; others are untouched', () => {
    const result = sanitizeChains({ leave: ['nope'], revision: [], requisition: 'hr' })
    expect(result.leave).toEqual(DEFAULT_CHAINS.leave)
    expect(result.revision).toEqual(DEFAULT_CHAINS.revision)
    expect(result.requisition).toEqual(DEFAULT_CHAINS.requisition)
  })

  it(`keeps at most ${MAX_CHAIN_STEPS} steps`, () => {
    const steps = Array.from({ length: 12 }, (_, i) => `role:r${i}`)
    expect(sanitizeChains({ leave: steps }).leave).toHaveLength(8)
  })

  it('unknown request types are ignored', () => {
    expect(Object.keys(sanitizeChains({ party: ['hr'] })).sort()).toEqual([...REQUEST_TYPES].sort())
  })
})

describe('sanitizeCompOff', () => {
  it('bad input -> defaults', () => {
    expect(sanitizeCompOff(undefined)).toEqual(DEFAULT_COMPOFF)
    expect(sanitizeCompOff([])).toEqual(DEFAULT_COMPOFF)
    expect(sanitizeCompOff({ enabled: 'no', claimWindowDays: '10', expiryDays: Number.NaN, halfDayAllowed: 1 })).toEqual(DEFAULT_COMPOFF)
  })

  it('explicit values are kept; 0 expiry means never', () => {
    expect(sanitizeCompOff({ enabled: false, claimWindowDays: 7, expiryDays: 0, halfDayAllowed: false })).toEqual({ enabled: false, claimWindowDays: 7, expiryDays: 0, halfDayAllowed: false })
  })

  it.each([
    ['claimWindowDays', 365, 365], ['claimWindowDays', 366, 365], ['claimWindowDays', 0, 0], ['claimWindowDays', -1, 30], ['claimWindowDays', 2.6, 3],
    ['expiryDays', 3650, 3650], ['expiryDays', 3651, 3650], ['expiryDays', -5, 0], ['expiryDays', Infinity, 0],
  ] as const)('%s = %p -> %p', (key, value, expected) => {
    expect(sanitizeCompOff({ [key]: value })[key]).toBe(expected)
  })
})

describe('sanitizeRegularize', () => {
  it('bounds: 0..365, negative or non-number -> 30', () => {
    expect(sanitizeRegularize({ maxDaysBack: 0 }).maxDaysBack).toBe(0)
    expect(sanitizeRegularize({ maxDaysBack: 365 }).maxDaysBack).toBe(365)
    expect(sanitizeRegularize({ maxDaysBack: 400 }).maxDaysBack).toBe(365)
    expect(sanitizeRegularize({ maxDaysBack: -1 }).maxDaysBack).toBe(30)
    expect(sanitizeRegularize({ maxDaysBack: '7' }).maxDaysBack).toBe(30)
  })

  it('enabled flag kept when boolean', () => {
    expect(sanitizeRegularize({ enabled: false })).toEqual({ enabled: false, maxDaysBack: 30 })
    expect(sanitizeRegularize(null)).toEqual(DEFAULT_REGULARIZE)
  })
})

describe('sanitizeIncentives', () => {
  it('label trimmed and clipped to 40; blank or non-string -> "Incentive"', () => {
    expect(sanitizeIncentives({ label: '  Sales bonus  ' }).label).toBe('Sales bonus')
    expect(sanitizeIncentives({ label: 'x'.repeat(50) }).label).toHaveLength(40)
    expect(sanitizeIncentives({ label: '   ' }).label).toBe('Incentive')
    expect(sanitizeIncentives({ label: 3 }).label).toBe('Incentive')
  })

  it('statutory flags kept when boolean, defaults otherwise', () => {
    expect(sanitizeIncentives({ enabled: false, inEsi: false, inPt: false, inTds: false, inPf: true })).toEqual({ enabled: false, label: 'Incentive', inEsi: false, inPt: false, inTds: false, inPf: true, defaultPerBooking: 10000, defaultPercent: 0 })
    expect(sanitizeIncentives({ inPf: 'yes', inTds: 0 })).toEqual(DEFAULT_INCENTIVES)
  })
})

describe('sanitizeIncentives default rule', () => {
  it('keeps valid default amounts, including 0, and falls back for invalid ones', () => {
    expect(sanitizeIncentives({ defaultPerBooking: 0, defaultPercent: 2.5 })).toMatchObject({ defaultPerBooking: 0, defaultPercent: 2.5 })
    expect(sanitizeIncentives({ defaultPerBooking: -1, defaultPercent: 101 })).toMatchObject({ defaultPerBooking: 10000, defaultPercent: 0 })
    expect(sanitizeIncentives({ defaultPerBooking: '5000', defaultPercent: NaN })).toMatchObject({ defaultPerBooking: 10000, defaultPercent: 0 })
  })
})
