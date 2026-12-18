import { describe, expect, it } from 'vitest'
import { computeSlots, DEFAULT_VISIT_SLOTS, isSlotOpen, sanitizeVisitSlots, sanitizeWebsite, slotInstant, type VisitSlotSettings } from './websiteLib'

const ALL_TIMES = ['10:00', '10:30', '11:00', '11:30', '12:00', '12:30', '13:00', '13:30', '14:00', '14:30', '15:00', '15:30', '16:00', '16:30', '17:00', '17:30', '18:00']
const settings = (extra: Partial<VisitSlotSettings> = {}): VisitSlotSettings => ({ ...DEFAULT_VISIT_SLOTS, ...extra })
const addDays = (date: string, days: number) => new Date(Date.parse(date + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10)

describe('sanitizeVisitSlots defaults', () => {
  it.each([undefined, null, 'x', 42, [], {}])('%j → full defaults', raw => {
    expect(sanitizeVisitSlots(raw)).toEqual({ enabled: true, days: [0, 1, 2, 3, 4, 5, 6], times: ALL_TIMES, daysAhead: 30, minLeadHours: 2 })
  })

  it('default times are 17 half-hour steps 10:00–18:00', () => {
    expect(DEFAULT_VISIT_SLOTS.times).toEqual(ALL_TIMES)
    expect(DEFAULT_VISIT_SLOTS.times).toHaveLength(17)
  })

  it('has no perSlot capacity field, even when one is stored', () => {
    expect(sanitizeVisitSlots({ perSlot: 1 })).not.toHaveProperty('perSlot')
    expect(Object.keys(sanitizeVisitSlots({})).sort()).toEqual(['days', 'daysAhead', 'enabled', 'minLeadHours', 'times'])
    expect(sanitizeWebsite({ visitSlots: { perSlot: 1, capacity: 1 } }).visitSlots).toEqual(DEFAULT_VISIT_SLOTS)
  })

  it('only an explicit false disables', () => {
    expect(sanitizeVisitSlots({ enabled: false }).enabled).toBe(false)
    for (const enabled of [true, 'false', 0, null, undefined]) expect(sanitizeVisitSlots({ enabled }).enabled).toBe(true)
  })
})

describe('sanitizeVisitSlots clamps and cleans', () => {
  it('times: drops invalid, trims, dedupes, sorts', () => {
    expect(sanitizeVisitSlots({ times: ['18:00', ' 10:00 ', '10:00', '24:00', '9:30', '23:60', '12:5', 1000, null, '00:00', '23:59'] }).times).toEqual(['00:00', '10:00', '18:00', '23:59'])
  })

  it('times: empty array stays empty, non-array falls back to defaults', () => {
    expect(sanitizeVisitSlots({ times: [] }).times).toEqual([])
    expect(sanitizeVisitSlots({ times: '10:00' }).times).toEqual(ALL_TIMES)
  })

  it('days: out of range, fractional, strings and duplicates are dropped; result sorted', () => {
    expect(sanitizeVisitSlots({ days: [7, -1, 1.5, '2', 6, 3, 3, 0] }).days).toEqual([0, 3, 6])
    expect(sanitizeVisitSlots({ days: 'weekdays' }).days).toEqual([0, 1, 2, 3, 4, 5, 6])
  })

  it.each([[0, 30], [1, 1], [60, 60], [61, 30], [-5, 30], [1.5, 30], ['10', 30], [NaN, 30], [Infinity, 30]])('daysAhead %j → %j', (daysAhead, expected) => {
    expect(sanitizeVisitSlots({ daysAhead }).daysAhead).toBe(expected)
  })

  it.each([[-1, 2], [0, 0], [72, 72], [73, 2], [2.5, 2], ['4', 2]])('minLeadHours %j → %j', (minLeadHours, expected) => {
    expect(sanitizeVisitSlots({ minLeadHours }).minLeadHours).toBe(expected)
  })
})

describe('slotInstant', () => {
  it('is the IST instant', () => {
    expect(slotInstant('2026-12-17', '10:00')?.toISOString()).toBe('2026-12-17T04:30:00.000Z')
    expect(slotInstant('2026-12-17', '00:00')?.toISOString()).toBe('2026-12-16T18:30:00.000Z')
  })
  it.each([['2026-02-30', '10:00'], ['2026-13-01', '10:00'], ['2026-12-17', '24:00'], ['2026-12-17', '10:60'], ['', ''], ['2026-12-17', '9:00']])('%s %s → null', (date, time) => {
    expect(slotInstant(date, time)).toBeNull()
  })
})

describe('computeSlots', () => {
  const one = (extra: Partial<VisitSlotSettings> = {}) => settings({ times: ['10:00'], minLeadHours: 0, daysAhead: 1, ...extra })

  it('IST day boundary: 18:29Z is still the previous IST day, 18:31Z is the next', () => {
    expect(computeSlots(one(), new Date('2026-12-16T18:29:00Z')).map(day => day.date)).toEqual(['2026-12-17'])
    expect(computeSlots(one(), new Date('2026-12-16T18:31:00Z')).map(day => day.date)).toEqual(['2026-12-17', '2026-12-18'])
  })

  it('minLeadHours cutoff: exactly now+lead is open, 1 ms later is closed', () => {
    const now = new Date('2026-12-17T02:30:00.000Z') // 08:00 IST, slot 10:00 IST = 04:30Z
    const s = one({ minLeadHours: 2, daysAhead: 0 })
    expect(computeSlots(s, now)).toEqual([{ date: '2026-12-17', times: ['10:00'] }])
    expect(computeSlots(s, new Date(now.getTime() + 1))).toEqual([])
    expect(isSlotOpen(s, '2026-12-17', '10:00', now)).toBe(true)
    expect(isSlotOpen(s, '2026-12-17', '10:00', new Date(now.getTime() + 1))).toBe(false)
  })

  it('minLeadHours 0: a slot starting right now is open, one a minute ago is not', () => {
    const s = settings({ times: ['10:00', '10:30'], minLeadHours: 0, daysAhead: 0 })
    expect(computeSlots(s, new Date('2026-12-17T05:00:00.000Z'))).toEqual([{ date: '2026-12-17', times: ['10:30'] }])
    expect(computeSlots(s, new Date('2026-12-17T05:01:00.000Z'))).toEqual([])
  })

  it('daysAhead is inclusive: today + daysAhead is offered, the day after is not', () => {
    const now = new Date('2026-12-16T00:00:00Z') // 05:30 IST
    for (const daysAhead of [1, 30, 60]) {
      const dates = computeSlots(one({ daysAhead }), now).map(day => day.date)
      expect(dates[0]).toBe('2026-12-16')
      expect(dates.at(-1)).toBe(addDays('2026-12-16', daysAhead))
      expect(dates).toHaveLength(daysAhead + 1)
      expect(isSlotOpen(one({ daysAhead }), addDays('2026-12-16', daysAhead + 1), '10:00', now)).toBe(false)
    }
  })

  it('only enabled weekdays are offered', () => {
    const dates = computeSlots(one({ days: [0, 6], daysAhead: 13 }), new Date('2026-12-16T00:00:00Z')).map(day => day.date)
    expect(dates.length).toBe(4)
    for (const date of dates) expect([0, 6]).toContain(new Date(date + 'T00:00:00Z').getUTCDay())
  })

  it('disabled, no days or no times → []', () => {
    const now = new Date('2026-12-16T00:00:00Z')
    expect(computeSlots(settings({ enabled: false }), now)).toEqual([])
    expect(computeSlots(settings({ days: [] }), now)).toEqual([])
    expect(computeSlots(settings({ times: [] }), now)).toEqual([])
  })

  it('defaults: every day has all 17 times except a partially-elapsed today', () => {
    const now = new Date('2026-12-16T00:00:00Z')
    const out = computeSlots(DEFAULT_VISIT_SLOTS, now)
    expect(out).toHaveLength(31)
    for (const day of out) expect(day.times).toEqual(ALL_TIMES)
  })

  it('is pure: same input twice gives identical output (no capacity state)', () => {
    const now = new Date('2026-12-16T00:00:00Z')
    expect(computeSlots(DEFAULT_VISIT_SLOTS, now)).toEqual(computeSlots(DEFAULT_VISIT_SLOTS, now))
  })

  it('isSlotOpen rejects times not in the configured list', () => {
    expect(isSlotOpen(DEFAULT_VISIT_SLOTS, '2026-12-20', '10:15', new Date('2026-12-16T00:00:00Z'))).toBe(false)
  })
})
