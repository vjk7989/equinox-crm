import { describe, expect, it } from 'vitest'
import { DEFAULT_SCORING, computeScore, isConnectedCall, onlyScoreChanged, pinChange, planScore, sanitizeScoring, scoreRank, type ScoringSettings } from './scoringLib'

const NOW = new Date('2026-12-19T10:00:00.000Z')
const settings: ScoringSettings = {
  enabled: true,
  rules: [{ field: 'source', value: 'Walk-in', points: 20 }, { field: 'custom.purchaseTimeline', value: 'c-03months', points: 30 }, { field: 'custom.tags', value: 'vip', points: 10 }],
  events: { visitDone: { points: 20, max: 2 }, callConnected: { points: 5, max: 3 } },
  decayPerDay: 2, graceDays: 3, bands: { hot: 60, warm: 30 },
}
const fresh = { source: 'Walk-in', custom: { purchaseTimeline: 'c-03months' }, lastContactAt: '2026-12-19T08:00:00.000Z' }

describe('computeScore', () => {
  it('adds list points and capped event points, and picks the band', () => {
    expect(computeScore(fresh, settings, { visitsDone: 0, callsConnected: 0 }, NOW)).toEqual({ score: 50, scoreBand: 'warm' })
    expect(computeScore(fresh, settings, { visitsDone: 5, callsConnected: 1 }, NOW)).toEqual({ score: 95, scoreBand: 'hot' })
  })
  it('matches any value of a multi-select custom field', () => {
    expect(computeScore({ custom: { tags: ['a', 'vip'] }, lastContactAt: NOW.toISOString() }, settings, { visitsDone: 0, callsConnected: 0 }, NOW).score).toBe(10)
  })
  it('decays per quiet day after the grace days and never goes below zero', () => {
    const quiet = { ...fresh, lastContactAt: '2026-12-09T10:00:00.000Z' } // 10 days
    expect(computeScore(quiet, settings, { visitsDone: 0, callsConnected: 0 }, NOW).score).toBe(50 - 7 * 2)
    expect(computeScore({ ...fresh, lastContactAt: '2025-01-01T00:00:00.000Z' }, settings, { visitsDone: 0, callsConnected: 0 }, NOW)).toEqual({ score: 0, scoreBand: 'cold' })
  })
  it('ages a never-contacted lead from its creation', () => {
    const lead = { source: 'Walk-in', created: { seconds: Date.parse('2026-12-09T10:00:00.000Z') / 1000 } }
    expect(computeScore(lead, settings, { visitsDone: 0, callsConnected: 0 }, NOW).score).toBe(20 - 14)
  })
  it('caps at 100', () => {
    expect(computeScore(fresh, { ...settings, rules: [{ field: 'source', value: 'Walk-in', points: 100 }, ...settings.rules] }, { visitsDone: 2, callsConnected: 0 }, NOW).score).toBe(100)
  })
})

describe('planScore', () => {
  const signals = { visitsDone: 0, callsConnected: 0 }
  it('returns the new values, and null when nothing changed', () => {
    const next = planScore(fresh, settings, signals, NOW)
    expect(next).toEqual({ score: 50, scoreBand: 'warm' })
    expect(planScore({ ...fresh, ...next }, settings, signals, NOW)).toBeNull()
  })
  it('does nothing when scoring is off', () => {
    expect(planScore(fresh, { ...settings, enabled: false }, signals, NOW)).toBeNull()
  })
  it('a pinned band wins over the computed one, the number stays computed', () => {
    expect(planScore({ ...fresh, scoreBandPin: 'hot' }, settings, signals, NOW)).toEqual({ score: 50, scoreBand: 'hot' })
    expect(planScore({ ...fresh, scoreBandPin: 'bogus' }, settings, signals, NOW)).toEqual({ score: 50, scoreBand: 'warm' })
  })
  it('leaves the manual temperature alone', () => {
    expect(Object.keys(planScore({ ...fresh, temperature: 'Cold' }, settings, signals, NOW) ?? {}).sort()).toEqual(['score', 'scoreBand'])
  })
})

describe('onlyScoreChanged', () => {
  it('is true only when the sole differences are our own fields', () => {
    expect(onlyScoreChanged({ a: 1 }, { a: 1, score: 5, scoreBand: 'cold', updatedBy: 'system:score' })).toBe(true)
    expect(onlyScoreChanged({ a: 1 }, { a: 2, score: 5 })).toBe(false)
    expect(onlyScoreChanged(null, { a: 1 })).toBe(false)
  })
})

describe('pinChange', () => {
  it('reports a pin, a re-pin and a release, and ignores no change', () => {
    expect(pinChange({}, { scoreBandPin: 'hot', updatedBy: 'm@x.com' })).toEqual({ from: null, to: 'hot', by: 'm@x.com' })
    expect(pinChange({ scoreBandPin: 'hot' }, { scoreBandPin: '', updatedBy: 'm@x.com' })).toEqual({ from: 'hot', to: null, by: 'm@x.com' })
    expect(pinChange({ scoreBandPin: 'hot' }, { scoreBandPin: 'hot' })).toBeNull()
    expect(pinChange(null, { scoreBandPin: 'hot' })).toBeNull()
  })
})

describe('sanitizeScoring', () => {
  it('falls back to the defaults for missing or damaged data', () => {
    expect(sanitizeScoring(undefined)).toEqual(DEFAULT_SCORING)
    expect(sanitizeScoring('x')).toEqual(DEFAULT_SCORING)
  })
  it('keeps an explicitly empty rule table, drops bad rules, clamps numbers and keeps warm at or below hot', () => {
    expect(sanitizeScoring({ rules: [] }).rules).toEqual([])
    const clean = sanitizeScoring({ rules: [{ field: 'nope', value: 'x', points: 1 }, { field: 'source', value: '', points: 1 }, { field: 'source', value: 'Meta', points: 500 }], bands: { hot: 40, warm: 90 }, decayPerDay: -3 })
    expect(clean.rules).toEqual([{ field: 'source', value: 'Meta', points: 100 }])
    expect(clean.bands).toEqual({ hot: 40, warm: 40 })
    expect(clean.decayPerDay).toBe(0)
  })
})

describe('scoreRank and isConnectedCall', () => {
  it('sorts by band then score, unscored last', () => {
    const rows = [{ id: 'none' }, { id: 'cold', scoreBand: 'cold', score: 5 }, { id: 'hot-low', scoreBand: 'hot', score: 61 }, { id: 'hot-high', scoreBand: 'hot', score: 90 }]
    expect([...rows].sort((a, b) => scoreRank(b) - scoreRank(a)).map(row => row.id)).toEqual(['hot-high', 'hot-low', 'cold', 'none'])
  })
  it('counts a call as connected unless it was not answered', () => {
    expect(isConnectedCall({ kind: 'call', body: 'Inbound call answered, 2 min', meta: { durationSec: 120 } })).toBe(true)
    expect(isConnectedCall({ kind: 'call', body: 'Outbound call not answered (NOANSWER)', meta: { durationSec: 0 } })).toBe(false)
    expect(isConnectedCall({ kind: 'call', body: 'Spoke to client' })).toBe(true)
    expect(isConnectedCall({ kind: 'note', body: 'x' })).toBe(false)
  })
})
