import { describe, expect, it } from 'vitest'
import { behindPlan, computeMetrics, istDate, kpiLabel, periodRange, effectiveRule, rollDown, suggestIncentive, weightedScore, type KpiData } from './kpi'

describe('periodRange', () => {
  it('daily is the anchor date', () => {
    expect(periodRange('daily', '2026-12-17')).toEqual({ start: '2026-12-17', end: '2026-12-17' })
  })

  it.each([
    ['2026-12-17', '2026-12-14', '2026-12-20'], // Thursday
    ['2026-12-14', '2026-12-14', '2026-12-20'], // Monday
    ['2026-12-20', '2026-12-14', '2026-12-20'], // Sunday belongs to the week before it
    ['2027-01-01', '2026-12-28', '2027-01-03'], // across the year end
  ])('weekly (Mon-Sun) around %s = %s..%s', (anchor, start, end) => {
    expect(periodRange('weekly', anchor)).toEqual({ start, end })
  })

  it('monthly: Feb 2028 ends on the 29th, Feb 2027 on the 28th, December on the 31st', () => {
    expect(periodRange('monthly', '2028-02-10')).toEqual({ start: '2028-02-01', end: '2028-02-29' })
    expect(periodRange('monthly', '2027-02-10')).toEqual({ start: '2027-02-01', end: '2027-02-28' })
    expect(periodRange('monthly', '2026-12-31')).toEqual({ start: '2026-12-01', end: '2026-12-31' })
  })

  it.each([
    ['2026-04-01', '2026-04-01', '2026-06-30'],
    ['2026-05-15', '2026-04-01', '2026-06-30'],
    ['2026-06-30', '2026-04-01', '2026-06-30'],
    ['2026-07-01', '2026-07-01', '2026-09-30'],
    ['2026-09-30', '2026-07-01', '2026-09-30'],
    ['2026-12-17', '2026-10-01', '2026-12-31'],
    ['2027-01-01', '2027-01-01', '2027-03-31'],
    ['2027-03-31', '2027-01-01', '2027-03-31'],
  ])('FY quarter of %s = %s..%s', (anchor, start, end) => {
    expect(periodRange('quarterly', anchor)).toEqual({ start, end })
  })

  it('launch uses the custom range, or the anchor day without one', () => {
    expect(periodRange('launch', '2026-12-17', { start: '2026-11-01', end: '2027-01-15' })).toEqual({ start: '2026-11-01', end: '2027-01-15' })
    expect(periodRange('launch', '2026-12-17')).toEqual({ start: '2026-12-17', end: '2026-12-17' })
  })
})

describe('istDate', () => {
  it('19:00 UTC on 31 Dec is 1 Jan in IST; 18:29 UTC is still 31 Dec', () => {
    expect(istDate('2026-12-31T19:00:00Z')).toBe('2027-01-01')
    expect(istDate('2026-12-31T18:29:00Z')).toBe('2026-12-31')
  })

  it('a bare date is unchanged', () => {
    expect(istDate('2026-12-17')).toBe('2026-12-17')
  })
})

describe('computeMetrics (H13)', () => {
  const DEC = { start: '2026-12-01', end: '2026-12-31' }
  const base: KpiData = { crmName: 'Ravi', email: 'Ravi@Sterlitee.com', range: DEC, activities: [], visits: [], deals: [], payments: [] }

  it('leads handled = distinct leads with my activity in the period (email case-insensitive)', () => {
    const activities = [
      { lead_id: 'L1', at: '2026-12-02T05:00:00Z', author_email: 'ravi@sterlitee.com' },
      { lead_id: 'L1', at: '2026-12-03T05:00:00Z', author_email: ' RAVI@sterlitee.com ' },
      { lead_id: 'L2', at: '2026-12-04T05:00:00Z', author_email: 'ravi@sterlitee.com' },
      { lead_id: 'L3', at: '2026-12-04T05:00:00Z', author_email: 'priya@sterlitee.com' },
      { lead_id: 'L4', at: '2026-11-15T05:00:00Z', author_email: 'ravi@sterlitee.com' },
    ]
    expect(computeMetrics({ ...base, activities }).leadsHandled).toBe(2)
  })

  it('period edges use IST: 30 Nov 19:00 UTC counts for December; 31 Dec 19:00 UTC does not', () => {
    const activities = [
      { lead_id: 'L1', at: '2026-11-30T19:00:00Z', author_email: 'ravi@sterlitee.com' },
      { lead_id: 'L2', at: '2026-12-31T19:00:00Z', author_email: 'ravi@sterlitee.com' },
    ]
    expect(computeMetrics({ ...base, activities }).leadsHandled).toBe(1)
  })

  it('site visits = my completed visits in the period', () => {
    const visits = [
      { exec: 'Ravi', when: '2026-12-05T10:00', status: 'Completed' },
      { exec: 'Ravi', when: '2026-12-06T10:00', status: 'Scheduled' },
      { exec: 'Priya', when: '2026-12-06T10:00', status: 'Completed' },
      { exec: 'Ravi', when: '2027-01-02T10:00', status: 'Completed' },
    ]
    expect(computeMetrics({ ...base, visits }).siteVisits).toBe(1)
  })

  it('bookings = deals I created in the period', () => {
    const deals = [{ id: 'D1', exec: 'Ravi', created: '2026-12-10' }, { id: 'D2', exec: 'Ravi', created: '2026-11-10' }, { id: 'D3', exec: 'Priya', created: '2026-12-10' }]
    expect(computeMetrics({ ...base, deals }).bookings).toBe(1)
  })

  it("collections = paid amounts with paidOn in the period, credited to the deal's exec even if the deal is older", () => {
    const deals = [{ id: 'D1', exec: 'Ravi', created: '2026-06-10' }, { id: 'D2', exec: 'Priya', created: '2026-12-01' }]
    const payments = [
      { booking: 'D1 · A-101', status: 'Paid', paid: 100000, paidOn: '2026-12-05' },
      { booking: 'D1', status: 'Paid', paid: 50000, paidOn: '2026-12-31' },
      { booking: 'D1 · A-101', status: 'Paid', paid: 70000, paidOn: '2026-11-30' },
      { booking: 'D1 · A-101', status: 'Paid', paid: 9000 },
      { booking: 'D1 · A-101', status: 'Due', paid: 0, paidOn: '2026-12-05' },
      { booking: 'D2 · B-201', status: 'Paid', paid: 30000, paidOn: '2026-12-05' },
      { booking: 'D9 · X', status: 'Paid', paid: 1, paidOn: '2026-12-05' },
    ]
    expect(computeMetrics({ ...base, deals, payments }).collections).toBe(150000)
  })

  it('no data -> all zero', () => {
    expect(computeMetrics(base)).toEqual({ leadsHandled: 0, siteVisits: 0, bookings: 0, collections: 0 })
  })
})

describe('weightedScore', () => {
  const defs = [{ key: 'visits', label: 'Visits', weight: 60, source: 'auto' as const }, { key: 'bookings', label: 'Bookings', weight: 40, source: 'auto' as const }]

  it('150% of visits is capped at 100%: 60 x 1 + 40 x 0.5 = 80', () => {
    expect(weightedScore(defs, { visits: 10, bookings: 20 }, { visits: 15, bookings: 10 })).toBe(80)
  })

  it('a KPI without a target is left out: only visits counts -> 100', () => {
    expect(weightedScore(defs, { visits: 10 }, { visits: 10, bookings: 0 })).toBe(100)
  })

  it('weights are normalised: 30 + 20 with half of each -> 50', () => {
    expect(weightedScore([{ ...defs[0], weight: 30 }, { ...defs[1], weight: 20 }], { visits: 10, bookings: 10 }, { visits: 5, bookings: 5 })).toBe(50)
  })

  it('a missing or negative actual counts 0', () => {
    expect(weightedScore(defs, { visits: 10, bookings: 10 }, { visits: -5 })).toBe(0)
  })

  it('no defs, no targets or zero weights -> 0', () => {
    expect(weightedScore([], {}, {})).toBe(0)
    expect(weightedScore(defs, {}, { visits: 5 })).toBe(0)
    expect(weightedScore(defs.map(def => ({ ...def, weight: 0 })), { visits: 10 }, { visits: 10 })).toBe(0)
  })

  it('kpiLabel marks manual KPIs', () => {
    expect(kpiLabel({ key: 'x', label: 'Referrals', weight: 10, source: 'manual' })).toBe('Referrals (manual)')
    expect(kpiLabel(defs[0])).toBe('Visits')
  })
})

describe('rollDown', () => {
  const total = (parts: Record<string, number>) => Object.values(parts).reduce((a, b) => a + b, 0)

  it('10 across three equally -> 4, 3, 3 (remainder handed out, parts add up)', () => {
    expect(rollDown(10, ['a', 'b', 'c'])).toEqual({ a: 4, b: 3, c: 3 })
  })

  it('10 with weights 2:1:1 -> 5, 3, 2', () => {
    const parts = rollDown(10, ['a', 'b', 'c'], { a: 2, b: 1, c: 1 })
    expect(parts).toEqual({ a: 5, b: 3, c: 2 })
  })

  it('weights 1:2 on 7 -> 2, 5 (largest remainder first)', () => {
    expect(rollDown(7, ['a', 'b'], { a: 1, b: 2 })).toEqual({ a: 2, b: 5 })
  })

  it('a zero weight gets nothing', () => {
    expect(rollDown(9, ['a', 'b'], { a: 0, b: 1 })).toEqual({ a: 0, b: 9 })
  })

  it('all-zero weights still split the whole target equally (parts add up)', () => {
    const parts = rollDown(10, ['a', 'b', 'c'], { a: 0, b: 0, c: 0 })
    expect(total(parts)).toBe(10)
  })

  it('no people -> {}; target 0 -> zeros', () => {
    expect(rollDown(10, [])).toEqual({})
    expect(rollDown(0, ['a', 'b'])).toEqual({ a: 0, b: 0 })
  })
})

describe('behindPlan (actual < target x elapsed fraction; today counts)', () => {
  const DEC = { start: '2026-12-01', end: '2026-12-31' }

  it('target 31 on 10 Dec expects 10: 9 is behind, 10 is not', () => {
    expect(behindPlan(9, 31, DEC, '2026-12-10')).toBe(true)
    expect(behindPlan(10, 31, DEC, '2026-12-10')).toBe(false)
  })

  it('on the first day 1/31 is already expected', () => {
    expect(behindPlan(0, 31, DEC, '2026-12-01')).toBe(true)
  })

  it('before the period nothing is expected', () => {
    expect(behindPlan(0, 31, DEC, '2026-11-20')).toBe(false)
  })

  it('after the period the full target is expected', () => {
    expect(behindPlan(30, 31, DEC, '2027-01-05')).toBe(true)
    expect(behindPlan(31, 31, DEC, '2027-01-05')).toBe(false)
  })

  it('target 0 is never behind', () => {
    expect(behindPlan(0, 0, DEC, '2026-12-31')).toBe(false)
  })
})

describe('suggestIncentive (A15)', () => {
  const range = { start: '2026-12-01', end: '2026-12-31' }
  const stages = ['Token Paid', 'Agreement']
  const deal = (extra: Record<string, unknown> = {}) => ({ execEmail: 'ravi@x.com', stage: 'Token Paid', value: 10_000_000, created: '2026-12-10T05:00:00.000Z', ...extra })

  it('counts the person\'s bookings in the period and applies per-deal and percent rules', () => {
    const deals = [deal(), deal({ value: 5_000_000, stage: 'Agreement' }), deal({ stage: 'Negotiation' }), deal({ created: '2026-11-30T05:00:00.000Z' }), deal({ execEmail: 'other@x.com' })]
    expect(suggestIncentive(deals, 'ravi@x.com', range, stages, { perDeal: 1000, percentOfValue: 0.5 })).toEqual({ amount: 2000 + 75_000, deals: 2 })
    expect(suggestIncentive(deals, 'ravi@x.com', range, stages, { perDeal: 0, percentOfValue: 1 })).toEqual({ amount: 150_000, deals: 2 })
  })

  it('matches the email case-insensitively and uses India dates, including Firestore timestamps', () => {
    const stamp = { toDate: () => new Date('2026-12-31T19:00:00.000Z') } // 1 Jan IST: outside
    const inside = { toDate: () => new Date('2026-11-30T19:00:00.000Z') } // 1 Dec IST: inside
    const deals = [deal({ execEmail: 'Ravi@X.com', created: inside }), deal({ created: stamp })]
    expect(suggestIncentive(deals, ' RAVI@x.com ', range, stages, { perDeal: 500, percentOfValue: 0 })).toEqual({ amount: 500, deals: 1 })
  })

  it('suggests nothing without a rule, deals or an email', () => {
    expect(suggestIncentive([deal()], 'ravi@x.com', range, stages, { perDeal: 0, percentOfValue: 0 }).amount).toBe(0)
    expect(suggestIncentive([], 'ravi@x.com', range, stages, { perDeal: 100, percentOfValue: 1 })).toEqual({ amount: 0, deals: 0 })
    expect(suggestIncentive([deal({ execEmail: '' })], '', range, stages, { perDeal: 100, percentOfValue: 0 }).deals).toBe(0)
  })
})

describe('effectiveRule (default incentive rule)', () => {
  const defaults = { defaultPerBooking: 10000, defaultPercent: 0 }
  it('uses the employee rule when one is set, else the HR default and says so', () => {
    expect(effectiveRule({ perDeal: 2000, percentOfValue: 0 }, defaults)).toEqual({ rule: { perDeal: 2000, percentOfValue: 0 }, isDefault: false })
    expect(effectiveRule({ percentOfValue: 1 }, defaults).isDefault).toBe(false)
    expect(effectiveRule(undefined, defaults)).toEqual({ rule: { perDeal: 10000, percentOfValue: 0 }, isDefault: true })
    expect(effectiveRule({ perDeal: 0, percentOfValue: 0 }, { defaultPerBooking: 500, defaultPercent: 1 })).toEqual({ rule: { perDeal: 500, percentOfValue: 1 }, isDefault: true })
  })
  it('the default rule drives the suggestion', () => {
    const range = { start: '2026-12-01', end: '2026-12-31' }
    const deals = [{ execEmail: 'ravi@x.com', stage: 'Token Paid', value: 1_000_000, created: '2026-12-10T05:00:00.000Z' }]
    expect(suggestIncentive(deals, 'ravi@x.com', range, ['Token Paid'], effectiveRule(undefined, defaults).rule)).toEqual({ amount: 10000, deals: 1 })
  })
  it('non-finite or non-number rule values count as 0', () => {
    const range = { start: '2026-12-01', end: '2026-12-31' }
    const deals = [{ execEmail: 'ravi@x.com', stage: 'Token Paid', value: 1_000_000, created: '2026-12-10T05:00:00.000Z' }]
    expect(suggestIncentive(deals, 'ravi@x.com', range, ['Token Paid'], { perDeal: NaN, percentOfValue: '5' as never })).toEqual({ amount: 0, deals: 1 })
    expect(effectiveRule({ perDeal: NaN, percentOfValue: 'x' as never }, defaults).isDefault).toBe(true)
  })
})
