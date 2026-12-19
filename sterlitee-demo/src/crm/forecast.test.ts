import { describe, expect, it } from 'vitest'
import { DEFAULT_STATUSES } from './leadStatuses'
import { bandScoreFactor, buildForecast, forecastMonthKeys } from './forecast'
import { DEFAULT_SCORING, sanitizeScoring } from '../../functions/src/crm/scoringLib'

const NOW = new Date('2026-12-19T10:00:00Z').getTime()
const statuses = DEFAULT_STATUSES.map(status => status.id === 'sm-negotiation' ? { ...status, probability: 50, bookInMonths: 0 } : status.id === 'sm-sv-scheduled' ? { ...status, probability: 20 } : { ...status, probability: undefined })

describe('sales forecast', () => {
  it('lists this IST month and the next two', () => {
    expect(forecastMonthKeys(NOW)).toEqual(['2026-12', '2027-01', '2027-02'])
    expect(forecastMonthKeys(new Date('2026-12-31T20:00:00Z').getTime())[0]).toBe('2027-01')
  })

  it('adds status chance per open lead into the status booking month', () => {
    const leads = [{ status: 'sm-negotiation' }, { status: 'sm-negotiation' }, { status: 'sm-sv-scheduled' }, { status: 'sm-lost' }, { status: 'sm-negotiation', archived: 1 }]
    const result = buildForecast({ leads, statuses, now: NOW })
    expect(result.months.map(month => month.expected)).toEqual([1, 0.2, 0])
    expect(result.total).toBe(1.2)
    expect(result.openLeads).toBe(3)
  })

  it('multiplies by the score factor hook and is unconfigured without probabilities', () => {
    const result = buildForecast({ leads: [{ status: 'sm-negotiation' }], statuses, now: NOW, scoreFactor: () => 0.5 })
    expect(result.months[0].expected).toBe(0.3)
    expect(buildForecast({ leads: [], statuses: statuses.map(status => ({ ...status, probability: undefined })), now: NOW }).configured).toBe(false)
  })
})

describe('score band factor (OA2.8 hook wired to scoring settings)', () => {
  const factors = { hot: 1.2, warm: 1, cold: 0.8 }
  it('maps the lead score band to the admin multiplier and uses 1 when there is no band', () => {
    const factor = bandScoreFactor(factors)
    expect(factor({ scoreBand: 'hot' })).toBe(1.2)
    expect(factor({ scoreBand: 'cold' })).toBe(0.8)
    expect(factor({})).toBe(1)
    expect(factor({ scoreBand: 'odd' })).toBe(1)
  })
  it('scales the expected bookings by band', () => {
    const leads = [{ status: 'sm-negotiation', scoreBand: 'hot' }, { status: 'sm-negotiation', scoreBand: 'cold' }, { status: 'sm-negotiation' }]
    expect(buildForecast({ leads, statuses, now: NOW, scoreFactor: bandScoreFactor(factors) }).months[0].expected).toBe(1.5)
  })
  it('defaults and sanitizing keep the multipliers in 0..3', () => {
    expect(DEFAULT_SCORING.forecastFactor).toEqual(factors)
    expect(sanitizeScoring({ forecastFactor: { hot: 9, warm: -1, cold: 'x' } }).forecastFactor).toEqual({ hot: 3, warm: 0, cold: 0.8 })
    expect(sanitizeScoring({}).forecastFactor).toEqual(factors)
  })
})
