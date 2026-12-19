import { describe, expect, it } from 'vitest'
import { DEFAULT_SCORING, MAX_RULES, SCORE_MARK, bandFor, computeScore, lastTouchMs, onlyScoreChanged, pinChange, planScore, sanitizeScoring, scoreRank, toMs, type ScoringSettings } from './scoringLib'

// Phase 2b edge cases for the automatic lead score.
const NOW = new Date('2026-12-19T12:00:00.000Z')
const DAY = 86_400_000
const NONE = { visitsDone: 0, callsConnected: 0 }
const settings = (extra: Partial<ScoringSettings> = {}): ScoringSettings => ({
  ...DEFAULT_SCORING,
  rules: [],
  events: { visitDone: { points: 20, max: 2 }, callConnected: { points: 5, max: 4 } },
  decayPerDay: 0,
  graceDays: 0,
  ...extra,
})
const ago = (days: number, extraMs = 0) => new Date(NOW.getTime() - days * DAY - extraMs).toISOString()

describe('score rules per list value', () => {
  it('gives points for source, config, budgetRange and a custom field', () => {
    const rules = [
      { field: 'source', value: 'Walk-in', points: 10 },
      { field: 'config', value: '4BHK', points: 7 },
      { field: 'budgetRange', value: '2-3Cr', points: 5 },
      { field: 'custom.timeline', value: 'now', points: 3 },
    ]
    const lead = { source: 'Walk-in', config: '4BHK', budgetRange: '2-3Cr', custom: { timeline: 'now' } }
    expect(computeScore(lead, settings({ rules }), NONE, NOW).score).toBe(25)
    expect(computeScore({ ...lead, config: '3BHK' }, settings({ rules }), NONE, NOW).score).toBe(18)
  })
  it('a rule for a deleted custom field scores nothing and does not throw', () => {
    const rules = [{ field: 'custom.goneField', value: 'x', points: 50 }]
    expect(computeScore({ custom: { other: 'x' } }, settings({ rules }), NONE, NOW).score).toBe(0)
    expect(computeScore({ custom: null }, settings({ rules }), NONE, NOW).score).toBe(0)
    expect(computeScore({ custom: 'x' }, settings({ rules }), NONE, NOW).score).toBe(0)
    expect(computeScore({}, settings({ rules }), NONE, NOW).score).toBe(0)
  })
  it('prototype keys in a custom rule match nothing', () => {
    const rules = sanitizeScoring({ rules: [{ field: 'custom.constructor', value: 'function Object() { [native code] }', points: 50 }, { field: 'custom.toString', value: 'x', points: 50 }] }).rules
    expect(computeScore({ custom: {} }, settings({ rules }), NONE, NOW).score).toBe(0)
  })
  it('negative rule points subtract but the total never drops below 0', () => {
    const rules = [{ field: 'source', value: 'Junk', points: -40 }, { field: 'config', value: '4BHK', points: 10 }]
    expect(computeScore({ source: 'Junk', config: '4BHK' }, settings({ rules }), NONE, NOW).score).toBe(0)
  })
})

describe('event points and caps', () => {
  it('caps each event at its max', () => {
    expect(computeScore({}, settings(), { visitsDone: 9, callsConnected: 0 }, NOW).score).toBe(40)
    expect(computeScore({}, settings(), { visitsDone: 0, callsConnected: 99 }, NOW).score).toBe(20)
    expect(computeScore({}, settings(), { visitsDone: 2, callsConnected: 4 }, NOW).score).toBe(60)
    expect(computeScore({}, settings(), { visitsDone: 1, callsConnected: 3 }, NOW).score).toBe(35)
  })
  it('a max of 0 turns an event off, negative counts score nothing', () => {
    const off = settings({ events: { visitDone: { points: 20, max: 0 }, callConnected: { points: 5, max: 4 } } })
    expect(computeScore({}, off, { visitsDone: 3, callsConnected: 0 }, NOW).score).toBe(0)
    expect(computeScore({}, settings(), { visitsDone: -5, callsConnected: -1 }, NOW).score).toBe(0)
  })
  it('NaN signals do not poison the score', () => {
    const score = computeScore({}, settings(), { visitsDone: NaN, callsConnected: 1 }, NOW).score
    expect(Number.isFinite(score)).toBe(true)
  })
})

describe('decay per quiet day after grace', () => {
  const rules = [{ field: 'source', value: 'Walk-in', points: 50 }]
  const decaying = settings({ rules, decayPerDay: 2, graceDays: 3 })
  it('no decay up to and including the grace days, then per whole day', () => {
    expect(computeScore({ source: 'Walk-in', lastContactAt: ago(3) }, decaying, NONE, NOW).score).toBe(50)
    expect(computeScore({ source: 'Walk-in', lastContactAt: ago(3, DAY - 1) }, decaying, NONE, NOW).score).toBe(50)
    expect(computeScore({ source: 'Walk-in', lastContactAt: ago(4) }, decaying, NONE, NOW).score).toBe(48)
    expect(computeScore({ source: 'Walk-in', lastContactAt: ago(10) }, decaying, NONE, NOW).score).toBe(36)
  })
  it('a lead with no created and no contact date does not decay', () => {
    expect(computeScore({ source: 'Walk-in' }, decaying, NONE, NOW).score).toBe(50)
    expect(computeScore({ source: 'Walk-in', created: 'not a date' }, decaying, NONE, NOW).score).toBe(50)
    expect(computeScore({ source: 'Walk-in', created: null, lastContactAt: '' }, decaying, NONE, NOW).score).toBe(50)
  })
  it('a contact date in the future never adds points', () => {
    expect(computeScore({ source: 'Walk-in', lastContactAt: new Date(NOW.getTime() + 30 * DAY).toISOString() }, decaying, NONE, NOW).score).toBe(50)
  })
  it('the last contact wins over the creation date; Firestore timestamps of both shapes are read', () => {
    expect(lastTouchMs({ created: ago(30), lastContactAt: ago(1) })).toBe(Date.parse(ago(1)))
    expect(toMs({ toMillis: () => 1234 })).toBe(1234)
    expect(toMs({ seconds: 2 })).toBe(2000)
    expect(toMs({ _seconds: 3 })).toBe(3000)
    expect(toMs(undefined)).toBeNaN()
    expect(toMs({})).toBeNaN()
    const created = { toMillis: () => NOW.getTime() - 10 * DAY }
    expect(computeScore({ source: 'Walk-in', created }, decaying, NONE, NOW).score).toBe(36)
  })
  it('decay large enough clamps at 0', () => {
    expect(computeScore({ source: 'Walk-in', lastContactAt: ago(365) }, decaying, NONE, NOW).score).toBe(0)
  })
})

describe('clamp and bands', () => {
  it('clamps to 0..100', () => {
    const rules = [{ field: 'source', value: 'A', points: 100 }, { field: 'config', value: 'B', points: 100 }]
    expect(computeScore({ source: 'A', config: 'B' }, settings({ rules }), NONE, NOW).score).toBe(100)
  })
  it('band thresholds are inclusive on both sides', () => {
    const bands = { hot: 60, warm: 30 }
    expect(bandFor(60, bands)).toBe('hot')
    expect(bandFor(59, bands)).toBe('warm')
    expect(bandFor(30, bands)).toBe('warm')
    expect(bandFor(29, bands)).toBe('cold')
    expect(bandFor(0, bands)).toBe('cold')
    expect(bandFor(100, bands)).toBe('hot')
  })
  it('inverted thresholds (warm above hot) are pulled down to hot', () => {
    const clean = sanitizeScoring({ bands: { hot: 40, warm: 80 } })
    expect(clean.bands).toEqual({ hot: 40, warm: 40 })
    expect(bandFor(40, clean.bands)).toBe('hot')
    expect(bandFor(39, clean.bands)).toBe('cold')
  })
  it('hot 0 is raised to 1 so a zero score is not hot', () => {
    const clean = sanitizeScoring({ bands: { hot: 0, warm: 0 } })
    expect(clean.bands.hot).toBe(1)
    expect(bandFor(0, clean.bands)).toBe('warm')
  })
})

describe('sanitizeScoring edge input', () => {
  it('NaN, Infinity and text points become 0; NaN event points fall back to the default', () => {
    const clean = sanitizeScoring({
      rules: [{ field: 'source', value: 'A', points: NaN }, { field: 'source', value: 'B', points: Infinity }, { field: 'source', value: 'C', points: 'abc' }, { field: 'source', value: 'D', points: '12.6' }],
      events: { visitDone: { points: NaN, max: 'x' }, callConnected: { points: 1e9, max: -3 } },
    })
    expect(clean.rules.map(rule => rule.points)).toEqual([0, 0, 0, 13])
    expect(clean.events.visitDone).toEqual(DEFAULT_SCORING.events.visitDone)
    expect(clean.events.callConnected).toEqual({ points: 100, max: 0 })
  })
  it('drops rules on unknown fields and blank values, and caps the table', () => {
    const clean = sanitizeScoring({ rules: [{ field: 'status', value: 'x', points: 1 }, { field: 'custom.', value: 'x', points: 1 }, { field: 'custom.1bad', value: 'x', points: 1 }, { field: '__proto__', value: 'x', points: 1 }, { field: 'source', value: '   ', points: 1 }, null, 'rule'] })
    expect(clean.rules).toEqual([])
    const many = sanitizeScoring({ rules: Array.from({ length: MAX_RULES + 50 }, (_, index) => ({ field: 'source', value: `v${index}`, points: 1 })) })
    expect(many.rules).toHaveLength(MAX_RULES)
  })
  it('negative decay and grace clamp to 0', () => {
    const clean = sanitizeScoring({ decayPerDay: -5, graceDays: -1 })
    expect(clean.decayPerDay).toBe(0)
    expect(clean.graceDays).toBe(0)
  })
})

describe('pin, manual temperature and write-on-change', () => {
  const rules = [{ field: 'source', value: 'Walk-in', points: 70 }]
  it('a valid pin overrides the band, the number stays computed', () => {
    expect(planScore({ source: 'Walk-in', scoreBandPin: 'cold' }, settings({ rules }), NONE, NOW)).toEqual({ score: 70, scoreBand: 'cold' })
  })
  it('an invalid pin is ignored', () => {
    for (const pin of ['HOT', 'boiling', '', null, 1, { band: 'hot' }]) {
      expect(planScore({ source: 'Walk-in', scoreBandPin: pin }, settings({ rules }), NONE, NOW)).toEqual({ score: 70, scoreBand: 'hot' })
    }
    expect(pinChange({ scoreBandPin: 'boiling' }, { scoreBandPin: 'HOT' })).toBeNull()
  })
  it('the manual temperature is never part of the write', () => {
    const next = planScore({ source: 'Walk-in', temperature: 'Cold' }, settings({ rules }), NONE, NOW)
    expect(Object.keys(next ?? {}).sort()).toEqual(['score', 'scoreBand'])
  })
  it('applying the planned write and planning again gives null (no loop)', () => {
    const lead = { source: 'Walk-in', scoreBandPin: 'warm' }
    const next = planScore(lead, settings({ rules }), NONE, NOW)!
    const written = { ...lead, ...next, scoreAt: 'ts', updatedBy: SCORE_MARK }
    expect(planScore(written, settings({ rules }), NONE, NOW)).toBeNull()
    expect(onlyScoreChanged(lead, written)).toBe(true)
  })
  it('a user write alongside score fields is not mistaken for our own', () => {
    expect(onlyScoreChanged({ status: 'a', score: 1 }, { status: 'b', score: 2 })).toBe(false)
    expect(onlyScoreChanged({ score: 1 }, { score: 1, scoreBandPin: 'hot' })).toBe(false)
    expect(onlyScoreChanged(null, { score: 1 })).toBe(false)
    expect(onlyScoreChanged({ temperature: 'Hot' }, { temperature: 'Cold' })).toBe(false)
  })
  it('a lead with an unchanged score but changed band is rewritten', () => {
    expect(planScore({ source: 'Walk-in', score: 70, scoreBand: 'warm' }, settings({ rules }), NONE, NOW)).toEqual({ score: 70, scoreBand: 'hot' })
  })
})

describe('scoreRank', () => {
  it('a hot 0 still outranks a warm 100, and junk bands sort last', () => {
    expect(scoreRank({ scoreBand: 'hot', score: 0 })).toBeGreaterThan(scoreRank({ scoreBand: 'warm', score: 100 }))
    expect(scoreRank({ scoreBand: 'boiling', score: 99 })).toBeLessThan(scoreRank({ scoreBand: 'cold', score: 0 }))
    expect(scoreRank({ scoreBand: 'cold', score: '50' })).toBe(scoreRank({ scoreBand: 'cold' }))
  })
})
