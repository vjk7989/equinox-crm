import { describe, expect, it } from 'vitest'
import { buildReport, DEFAULT_MARKETING, monthSpend, sanitizeMarketing, type ReportInput, type SpendRow } from './mktLib'

const row = (channelId: string, paise: number, extra: Partial<SpendRow> = {}): SpendRow => ({ month: '2026-12', channelId, projectId: '', agencyId: '', paise, ...extra })

describe('sanitizeMarketing', () => {
  it('falls back on junk and lets only one channel take synced Meta spend', () => {
    expect(sanitizeMarketing('x')).toEqual(DEFAULT_MARKETING)
    const out = sanitizeMarketing({ channels: [{ id: 'a', metaSynced: true }, { id: 'b', metaSynced: true }, { id: 'unmapped' }], sourceGroups: [{ id: 'g', channelId: 'a', sources: ['X', 'x'] }] })
    expect(out.channels.map(item => [item.id, item.metaSynced])).toEqual([['a', true], ['b', false]])
    expect(out.sourceGroups[0].sources).toEqual(['X'])
  })
})

describe('monthSpend', () => {
  const rows = [row('meta', 500), row('google', 300, { projectId: 'P' })]
  it('uses synced Meta spend instead of typed, and says so', () => {
    expect(monthSpend('2026-12', rows, 900, DEFAULT_MARKETING)).toMatchObject({ totalPaise: 1200, metaSpendSource: 'synced', typedNotUsedPaise: 500 })
    expect(monthSpend('2026-12', rows, undefined, DEFAULT_MARKETING)).toMatchObject({ totalPaise: 800, metaSpendSource: 'typed' })
  })
  it('uses typed rows for one project', () => {
    expect(monthSpend('2026-12', rows, 900, DEFAULT_MARKETING, 'P')).toMatchObject({ totalPaise: 300, metaSpendSource: 'none', withoutProjectPaise: 500 })
  })
})

describe('buildReport', () => {
  const input: ReportInput = {
    from: '2026-12', to: '2026-12', projectId: '', settings: DEFAULT_MARKETING, qualify: { bands: ['hot'], visitDone: true }, doneStates: ['Done'],
    leads: [
      // 2026-11-30T19:00Z is already December in India.
      { id: '1', created: '2026-11-30T19:00:00Z', firstSource: 'Google Ads', source: 'Website' },
      { id: '2', created: '2026-12-05T00:00:00Z', source: '', scoreBand: 'hot' },
      { id: '3', created: '2026-12-05T00:00:00Z', source: 'Google Ads', archived: true },
      { id: '4', created: '2025-12-05T00:00:00Z', source: 'Google Ads' },
    ],
    visits: [{ leadId: '1', status: 'Done' }],
    bookings: [{ id: 'd1', leadId: '1', value: 100 }, { id: 'd2', leadId: '2', value: 50 }, { id: 'd3', value: 7, created: '2026-12-02T00:00:00Z' }],
    cancelledDealIds: new Set(['d2']),
    spend: [row('google', 1000), row('google', 500, { month: '2025-12' })], synced: {},
  }
  const out = buildReport(input)
  it('counts the cohort and names what is left out', () => {
    expect(out.totals).toMatchObject({ leads: 2, qualified: 2, visits: 1, customers: 1, revenuePaise: 10000, spendPaise: 1000, cplPaise: 500, cacPaise: 1000 })
    expect(out.excluded).toMatchObject({ archivedLeads: 1, cancelledBookings: 1, bookingsWithoutLead: 1, revenueWithoutLeadPaise: 700 })
    expect(out.sources.map(item => item.label)).toEqual(['Google Ads', 'Unknown source'])
  })
  it('compares with last year, and has no figure for a zero divisor', () => {
    expect(out.months[0].yoy.spendPaise).toBe(1)
    expect(out.months[0].mom.spendPaise).toBeNull()
    expect(out.channels.find(item => item.channelId === 'offline')?.cplPaise).toBeNull()
  })
})
