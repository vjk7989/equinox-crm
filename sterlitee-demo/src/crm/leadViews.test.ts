import { describe, expect, it } from 'vitest'
import { DEFAULT_LEAD_VIEWS } from './crmSettings'
import { buildLeadViewContext, istWeek, matchesLeadView, visibleLeadViews } from './leadViews'

const TODAY = '2026-12-18' // a Friday
const ctx = (extra: Partial<Parameters<typeof buildLeadViewContext>[0]> = {}) => buildLeadViewContext({ email: 'Ravi@x.com', today: TODAY, tasks: [], visits: [], doneVisitStatuses: ['Completed'], isFinal: lead => lead.status === 'sold', ...extra })

describe('saved lead views (#45)', () => {
  it('the IST week runs Monday to Sunday', () => {
    expect(istWeek('2026-12-18')).toEqual({ start: '2026-12-14', end: '2026-12-20' })
    expect(istWeek('2026-12-14')).toEqual({ start: '2026-12-14', end: '2026-12-20' })
    expect(istWeek('2026-12-20')).toEqual({ start: '2026-12-14', end: '2026-12-20' })
  })

  it('My leads matches execEmail case-insensitively and never matches a blank email', () => {
    expect(matchesLeadView('my-leads', { execEmail: 'ravi@X.com' }, ctx())).toBe(true)
    expect(matchesLeadView('my-leads', { execEmail: 'meera@x.com' }, ctx())).toBe(false)
    expect(matchesLeadView('my-leads', { execEmail: '' }, ctx({ email: '' }))).toBe(false)
  })

  it('New today uses the IST date of created', () => {
    expect(matchesLeadView('new-today', { created: '2026-12-17T19:00:00.000Z' }, ctx())).toBe(true)
    expect(matchesLeadView('new-today', { created: '2026-12-17T10:00:00.000Z' }, ctx())).toBe(false)
    expect(matchesLeadView('new-today', { created: TODAY }, ctx())).toBe(true)
  })

  it('Overdue follow-ups: past follow-up date or an overdue open task, never a final lead', () => {
    const context = ctx({ tasks: [{ status: 'Open', leadId: 'L2', start: '2026-12-10T09:00' }, { status: 'Done', leadId: 'L3', start: '2026-12-10T09:00' }] })
    expect(matchesLeadView('overdue', { id: 'L1', followUpDate: '2026-12-17' }, context)).toBe(true)
    expect(matchesLeadView('overdue', { id: 'L1', followUpDate: TODAY }, context)).toBe(false)
    expect(matchesLeadView('overdue', { id: 'L2' }, context)).toBe(true)
    expect(matchesLeadView('overdue', { id: 'L3' }, context)).toBe(false)
    expect(matchesLeadView('overdue', { id: 'L4', status: 'sold', followUpDate: '2026-12-01' }, context)).toBe(false)
  })

  it('Visited this week: a done visit inside Mon-Sun', () => {
    const context = ctx({ visits: [{ leadId: 'A', status: 'Completed', when: '2026-12-14T09:00:00+05:30' }, { leadId: 'B', status: 'Completed', when: '2026-12-13T09:00:00+05:30' }, { leadId: 'C', status: 'Scheduled', when: '2026-12-15T09:00:00+05:30' }] })
    expect([...context.visitedLeadIds]).toEqual(['A'])
    expect(matchesLeadView('visited-week', { id: 'A' }, context)).toBe(true)
    expect(matchesLeadView('visited-week', { id: 'B' }, context)).toBe(false)
  })

  it('hidden views are left out and labels come from settings', () => {
    const views = { ...DEFAULT_LEAD_VIEWS, overdue: { label: 'Chase', visible: false }, 'my-leads': { label: 'Mine', visible: true } }
    expect(visibleLeadViews(views).map(view => view.label)).toEqual(['Mine', 'New today', 'Visited this week', 'Neglected', 'Reactivation', 'Walk-in (GRE)'])
  })
})

describe('neglected and reactivation views (OA2.3)', () => {
  const NOW = new Date('2026-12-19T10:00:00Z').getTime()
  const context = (extra = {}) => buildLeadViewContext({ email: '', today: TODAY, tasks: [], visits: [], doneVisitStatuses: [], isFinal: lead => lead.final === true, now: NOW, ...extra })

  it('Neglected: no contact for more than N days, from lastContactAt else created, never final', () => {
    const view = context({ neglectedDays: 7 })
    expect(matchesLeadView('neglected', { lastContactAt: '2026-12-10T00:00:00Z' }, view)).toBe(true)
    expect(matchesLeadView('neglected', { lastContactAt: '2026-12-15T00:00:00Z' }, view)).toBe(false)
    expect(matchesLeadView('neglected', { created: '2026-11-01', lastContactAt: '' }, view)).toBe(true)
    expect(matchesLeadView('neglected', { created: '2026-11-01', final: true }, view)).toBe(false)
    expect(matchesLeadView('neglected', {}, view)).toBe(false)
    expect(matchesLeadView('neglected', { lastContactAt: '2026-12-10T00:00:00Z' }, context({ neglectedDays: 30 }))).toBe(false)
  })

  it('Reactivation follows the admin flag on the status', () => {
    const view = context({ isReactivatable: (lead: { status?: string }) => lead.status === 'lost' })
    expect(matchesLeadView('reactivation', { status: 'lost' }, view)).toBe(true)
    expect(matchesLeadView('reactivation', { status: 'open' }, view)).toBe(false)
    expect(matchesLeadView('reactivation', { status: 'lost' }, context())).toBe(false)
  })
})
