import { describe, expect, it } from 'vitest'
import { DEFAULT_LEAD_VIEWS, DEFAULT_NEGLECTED_DAYS, sanitizeLeadViews } from './crmSettings'
import { buildLeadViewContext, isArchived, isNeglected, matchesLeadView, visibleLeadViews } from './leadViews'

const NOW = Date.parse('2026-12-19T12:00:00Z')
const DAY = 86_400_000
const ago = (days: number) => new Date(NOW - days * DAY).toISOString()
const FINAL = new Set(['sold', 'lost'])
const REACT = new Set(['lost', 'nope'])
const ctx = (neglectedDays?: number) => buildLeadViewContext({ email: 'me@x.com', today: '2026-12-19', tasks: [], visits: [], doneVisitStatuses: [], isFinal: lead => FINAL.has(String(lead.status)), neglectedDays, now: NOW, isReactivatable: lead => REACT.has(String(lead.status)) })
const neglected = (lead: Record<string, unknown>, days?: number) => matchesLeadView('neglected', { id: 'L', status: 'open', ...lead }, ctx(days))

describe('OA2.3 neglected view', () => {
  it('defaults to 7 days', () => {
    expect(DEFAULT_NEGLECTED_DAYS).toBe(7)
    expect(ctx().neglectedDays).toBe(7)
    expect(DEFAULT_LEAD_VIEWS.neglected.days).toBe(7)
  })
  it('exactly N days quiet is not yet neglected; just over is', () => {
    expect(neglected({ lastContactAt: ago(7) })).toBe(false)
    expect(neglected({ lastContactAt: new Date(NOW - 7 * DAY - 1).toISOString() })).toBe(true)
  })
  it('uses lastContactAt over created', () => {
    expect(neglected({ lastContactAt: ago(1), created: ago(100) })).toBe(false)
    expect(neglected({ lastContactAt: ago(10), created: ago(1) })).toBe(true)
  })
  it('falls back to created when lastContactAt is empty or missing', () => {
    expect(neglected({ lastContactAt: '', created: ago(10) })).toBe(true)
    expect(neglected({ created: ago(3) })).toBe(false)
  })
  it('a lead with neither date is never neglected', () => expect(neglected({})).toBe(false))
  it('excludes final leads', () => expect(neglected({ status: 'sold', lastContactAt: ago(30) })).toBe(false))
  it('excludes archived leads', () => expect(neglected({ archived: 1, lastContactAt: ago(30) })).toBe(false))
  it('respects an admin-set N', () => {
    expect(neglected({ lastContactAt: ago(3) }, 2)).toBe(true)
    expect(neglected({ lastContactAt: ago(3) }, 30)).toBe(false)
  })
  it('lastContactAt in the future is not neglected', () => expect(neglected({ lastContactAt: new Date(NOW + 5 * DAY).toISOString() })).toBe(false))
  it('accepts a plain YYYY-MM-DD date', () => expect(neglected({ lastContactAt: '2026-12-01' })).toBe(true))
  it('an invalid lastContactAt falls back to created instead of hiding the lead', () => expect(neglected({ lastContactAt: 'garbage', created: ago(30) })).toBe(true))
  it('a non-ISO DD/MM/YYYY lastContactAt is not misread as a different month', () => {
    // 10/12/2026 is 10 Dec (9 days ago) in India; Date reads it as 12 Oct (68 days ago).
    expect(neglected({ lastContactAt: '10/12/2026', created: ago(30) }, 14)).toBe(false)
  })
  it('a Firestore-like timestamp object does not throw', () => expect(() => neglected({ lastContactAt: { seconds: 1, nanoseconds: 0 } })).not.toThrow())
  it('isNeglected with N=0 flags any past contact', () => expect(isNeglected({ lastContactAt: ago(0.01) }, 0, NOW)).toBe(true))
  it('isNeglected with a negative N does not flag a lead contacted just now', () => expect(isNeglected({ lastContactAt: new Date(NOW).toISOString() }, -5, NOW)).toBe(false))
})

describe('OA2.3 neglected days setting', () => {
  const days = (raw: unknown) => sanitizeLeadViews({ neglected: { days: raw } }).neglected.days
  it.each([[1, 1], [365, 365], [14, 14], ['10', 10], [6.6, 7]])('days %j -> %j', (input, expected) => expect(days(input)).toBe(expected))
  it.each([0, -1, 366, NaN, 'abc', null, undefined, ''])('days %j falls back to 7', input => expect(days(input)).toBe(7))
  it('missing settings fall back to default views with neglected and reactivation visible', () => {
    const views = sanitizeLeadViews(undefined)
    expect(views.neglected).toEqual({ label: 'Neglected', visible: true, days: 7 })
    expect(views.reactivation).toEqual({ label: 'Reactivation', visible: true })
    expect(visibleLeadViews(views).map(view => view.id)).toEqual(expect.arrayContaining(['neglected', 'reactivation']))
  })
  it('only the neglected view carries days', () => expect(sanitizeLeadViews({ reactivation: { days: 9 } }).reactivation).not.toHaveProperty('days'))
  it('hidden views drop out of the visible list', () => expect(visibleLeadViews(sanitizeLeadViews({ reactivation: { visible: false } })).map(view => view.id)).not.toContain('reactivation'))
})

describe('OA2.3 reactivation view', () => {
  const reactivation = (lead: Record<string, unknown>) => matchesLeadView('reactivation', { id: 'L', ...lead }, ctx())
  it('shows leads in reactivatable statuses', () => {
    expect(reactivation({ status: 'lost' })).toBe(true)
    expect(reactivation({ status: 'nope' })).toBe(true)
  })
  it('hides leads in other statuses', () => {
    expect(reactivation({ status: 'open' })).toBe(false)
    expect(reactivation({ status: 'sold' })).toBe(false)
  })
  it('defaults to nobody when no predicate is given', () => {
    const context = buildLeadViewContext({ email: '', today: '2026-12-19', tasks: [], visits: [], doneVisitStatuses: [], isFinal: () => false })
    expect(matchesLeadView('reactivation', { id: 'L', status: 'lost' }, context)).toBe(false)
  })
  it('excludes archived leads', () => expect(reactivation({ status: 'lost', archived: 1 })).toBe(false))
})

describe('isArchived', () => {
  it('1 is archived, 0 / missing is not', () => {
    expect(isArchived({ archived: 1 })).toBe(true)
    expect(isArchived({ archived: 0 })).toBe(false)
    expect(isArchived({})).toBe(false)
  })
  it('true (Firestore boolean) is archived too', () => expect(isArchived({ archived: true })).toBe(true))
})
