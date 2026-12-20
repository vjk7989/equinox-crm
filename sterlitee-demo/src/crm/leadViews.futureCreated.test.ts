import { describe, expect, it } from 'vitest'
import { buildLeadViewContext, matchesLeadView } from './leadViews'
import { issuesByLead } from './leadQuality'

const NOW = Date.parse('2026-06-01T10:00:00Z')
const HOUR = 3_600_000
const flagged = (created: unknown) => {
  const lead = { id: 'a', name: 'Ravi', phone: '9876543210', created }
  const ctx = buildLeadViewContext({ email: '', today: '2026-06-01', tasks: [], visits: [], doneVisitStatuses: [], isFinal: () => false, now: NOW, leads: [lead] })
  return matchesLeadView('data-issues', lead, ctx)
}

describe('data issues: created date in the future', () => {
  it('flags a date 2 years ahead', () => expect(flagged('2028-11-14')).toBe(true))
  it('does not flag exactly now', () => expect(flagged(new Date(NOW).toISOString())).toBe(false))
  it('does not flag 23 hours ahead', () => expect(flagged(new Date(NOW + 23 * HOUR).toISOString())).toBe(false))
  it('flags 25 hours ahead', () => expect(flagged(new Date(NOW + 25 * HOUR).toISOString())).toBe(true))
  it('ignores missing created', () => { expect(flagged(undefined)).toBe(false); expect(flagged(null)).toBe(false) })
  it('ignores an invalid string without throwing', () => expect(flagged('not a date')).toBe(false))
  it('reads Date, seconds and toDate values', () => {
    const future = NOW + 48 * HOUR
    expect(flagged(new Date(future))).toBe(true)
    expect(flagged({ seconds: future / 1000 })).toBe(true)
    expect(flagged({ toDate: () => new Date(future) })).toBe(true)
  })
  it('labels the reason', () => expect(issuesByLead([{ id: 'a', name: 'Ravi', phone: '9876543210', created: '2028-11-14' }], NOW).get('a')).toEqual(['future_created']))
})
