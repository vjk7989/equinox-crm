import { describe, expect, it } from 'vitest'
import { buildForecast, forecastMonthKeys } from './forecast'
import { LEAD_SETTINGS_SPEC, sanitizeBookInMonths, sanitizeProbability, updateStatus, type LeadStatus } from './leadStatuses'

const status = (id: string, extra: Partial<LeadStatus> = {}): LeadStatus => ({ id, label: id, group: 'Sales', color: 'blue', order: 0, ...extra })
const STATUSES: LeadStatus[] = [
  status('now50', { probability: 50, bookInMonths: 0 }),
  status('next20', { probability: 20, bookInMonths: 1 }),
  status('later80', { probability: 80, bookInMonths: 2 }),
  status('unset40', { probability: 40 }),
  status('zero', { probability: 0, bookInMonths: 0 }),
  status('noprob', { bookInMonths: 0 }),
  status('sold', { probability: 100, bookInMonths: 0, isFinal: true }),
]
const NOW = Date.parse('2026-12-19T06:00:00Z')
const forecast = (leads: Record<string, unknown>[], extra: { statuses?: LeadStatus[]; now?: number; scoreFactor?: (lead: Record<string, unknown>) => number } = {}) => buildForecast({ leads, statuses: extra.statuses ?? STATUSES, now: extra.now ?? NOW, scoreFactor: extra.scoreFactor })

describe('OA2.8 IST month keys', () => {
  it('current and next two months', () => expect(forecastMonthKeys(NOW)).toEqual(['2026-12', '2027-01', '2027-02']))
  it('31 Dec 23:59 IST is still December', () => expect(forecastMonthKeys(Date.parse('2026-12-31T23:59:00+05:30'))[0]).toBe('2026-12'))
  it('1 Jan 00:00 IST (31 Dec 18:30 UTC) is already January', () => expect(forecastMonthKeys(Date.parse('2026-12-31T18:30:00Z'))).toEqual(['2027-01', '2027-02', '2027-03']))
  it('31 Dec 18:29 UTC is still December IST', () => expect(forecastMonthKeys(Date.parse('2026-12-31T18:29:59Z'))[0]).toBe('2026-12'))
  it('31 Jan does not skip February (no day overflow)', () => expect(forecastMonthKeys(Date.parse('2027-01-31T12:00:00+05:30'))).toEqual(['2027-01', '2027-02', '2027-03']))
  it('leap February 29 rolls to March and April', () => expect(forecastMonthKeys(Date.parse('2028-02-29T23:00:00+05:30'))).toEqual(['2028-02', '2028-03', '2028-04']))
  it('count 0 gives no keys', () => expect(forecastMonthKeys(NOW, 0)).toEqual([]))
})

describe('OA2.8 buildForecast sums', () => {
  it('empty leads: three zero months, configured from statuses', () => {
    const result = forecast([])
    expect(result.months.map(month => [month.key, month.expected, month.leads])).toEqual([['2026-12', 0, 0], ['2027-01', 0, 0], ['2027-02', 0, 0]])
    expect(result).toMatchObject({ total: 0, openLeads: 0, configured: true })
  })
  it('places leads by bookInMonths, unset = next month', () => {
    const result = forecast([{ id: 'a', status: 'now50' }, { id: 'b', status: 'next20' }, { id: 'c', status: 'later80' }, { id: 'd', status: 'unset40' }])
    expect(result.months.map(month => month.expected)).toEqual([0.5, 0.6, 0.8])
    expect(result.months.map(month => month.leads)).toEqual([1, 2, 1])
    expect(result.total).toBe(1.9)
    expect(result.openLeads).toBe(4)
  })
  it('excludes final and archived leads; zero / unset probability counts as open but adds nothing', () => {
    const result = forecast([{ id: 'a', status: 'sold' }, { id: 'b', status: 'now50', archived: 1 }, { id: 'c', status: 'zero' }, { id: 'd', status: 'noprob' }, { id: 'e', status: 'unknown' }])
    expect(result.total).toBe(0)
    expect(result.openLeads).toBe(2)
  })
  it('archived: true is excluded too', () => expect(forecast([{ id: 'b', status: 'now50', archived: true }]).total).toBe(0))
  it('applies scoreFactor per lead', () => {
    const result = forecast([{ id: 'a', status: 'now50', factor: 2 }, { id: 'b', status: 'now50', factor: 0.5 }], { scoreFactor: lead => Number(lead.factor) })
    expect(result.months[0].expected).toBe(1.3)
  })
  it('negative scoreFactor is clamped to 0', () => expect(forecast([{ id: 'a', status: 'now50' }], { scoreFactor: () => -3 }).total).toBe(0))
  it('scoreFactor NaN does not poison the month total', () => {
    const result = forecast([{ id: 'a', status: 'now50' }, { id: 'b', status: 'now50' }], { scoreFactor: lead => (lead.id === 'a' ? NaN : 1) })
    expect(Number.isFinite(result.months[0].expected)).toBe(true)
    expect(Number.isFinite(result.total)).toBe(true)
  })
  it('scoreFactor Infinity does not produce an infinite forecast', () => expect(Number.isFinite(forecast([{ id: 'a', status: 'now50' }], { scoreFactor: () => Infinity }).total)).toBe(true))
  it('configured is false when no open status has a probability', () => expect(forecast([], { statuses: [status('x'), status('y', { probability: 90, isFinal: true })] }).configured).toBe(false))
  it('rounds to one decimal across many small chances', () => {
    const leads = Array.from({ length: 7 }, (_, index) => ({ id: String(index), status: 'next20' }))
    expect(forecast(leads).months[1].expected).toBe(1.4)
  })
})

describe('OA2.8 out-of-range status values reaching buildForecast unsanitized', () => {
  it('bookInMonths 3 drops the lead from every month but it still counts as open', () => {
    const result = forecast([{ id: 'a', status: 'x' }], { statuses: [status('x', { probability: 50, bookInMonths: 3 })] })
    expect(result.total).toBe(0)
    expect(result.openLeads).toBe(1)
  })
  it('bookInMonths -1 / 1.5 are dropped, never land in a NaN month', () => {
    for (const bookInMonths of [-1, 1.5]) expect(forecast([{ id: 'a', status: 'x' }], { statuses: [status('x', { probability: 50, bookInMonths })] }).months.every(month => month.expected === 0)).toBe(true)
  })
  it('probability > 100 should not produce more than one booking per lead', () => {
    const result = forecast([{ id: 'a', status: 'x' }], { statuses: [status('x', { probability: 150, bookInMonths: 0 })] })
    expect(result.total).toBeLessThanOrEqual(1)
  })
  it('probability as a string or NaN does not give NaN', () => {
    for (const probability of ['50' as never, NaN]) expect(Number.isFinite(forecast([{ id: 'a', status: 'x' }], { statuses: [status('x', { probability, bookInMonths: 0 })] }).total)).toBe(true)
  })
})

describe('OA2.8 sanitizers (probability 0-100, bookInMonths 0-2)', () => {
  it.each([[0, 0], [100, 100], [55.4, 55], [55.5, 56], ['70', 70], [' 30 ', 30]])('probability %j -> %j', (input, expected) => expect(sanitizeProbability(input)).toBe(expected))
  it.each([-1, 100.6, 101, NaN, Infinity, '', '  ', 'abc', null, undefined, true, {}])('probability %j rejected', input => expect(sanitizeProbability(input)).toBeUndefined())
  it('probability -0.4 rounds to -0 or is rejected, never negative', () => {
    const value = sanitizeProbability(-0.4)
    expect(value === undefined || value === 0).toBe(true)
  })
  it.each([[0, 0], [1, 1], [2, 2], ['2', 2]])('bookInMonths %j -> %j', (input, expected) => expect(sanitizeBookInMonths(input)).toBe(expected))
  it.each([3, -1, 1.5, NaN, '', 'x', null, undefined, false])('bookInMonths %j rejected', input => expect(sanitizeBookInMonths(input)).toBeUndefined())
  it('fromRemote drops bad values and keeps good ones', () => {
    const doc = LEAD_SETTINGS_SPEC.fromRemote({ groups: ['Sales'], statuses: [{ id: 'a', label: 'A', group: 'Sales', probability: 150, bookInMonths: 3 }, { id: 'b', label: 'B', group: 'Sales', probability: '40', bookInMonths: '2' }] })
    const byId = Object.fromEntries(doc.statuses.map(item => [item.id, item]))
    expect(byId.a.probability).toBeUndefined()
    expect(byId.a.bookInMonths).toBeUndefined()
    expect(byId.b).toMatchObject({ probability: 40, bookInMonths: 2 })
  })
  it('updateStatus strips out-of-range values the editor might send', () => {
    const doc = LEAD_SETTINGS_SPEC.fromRemote({ groups: ['Sales'], statuses: [{ id: 'a', label: 'A', group: 'Sales', probability: 10, bookInMonths: 1 }] })
    const next = updateStatus(doc, 'a', { probability: -5, bookInMonths: 1.5 })
    expect(next.statuses[0].probability).toBeUndefined()
    expect(next.statuses[0].bookInMonths).toBeUndefined()
  })
})
