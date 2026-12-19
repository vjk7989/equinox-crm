import { describe, expect, it } from 'vitest'
import { freshDefaultLists } from '../../functions/src/crm/listsLib'
import { DEFAULT_STATUSES } from './leadStatuses'
import { buildLossReport } from './lossReport'

const NOW = new Date('2026-12-19T10:00:00Z').getTime()
const lists = freshDefaultLists()
lists.custom['c-competitors'].items = [{ id: 'c-acme', label: 'Acme Homes', active: true }]
const lead = (id: string, extra: Record<string, unknown>) => ({ id, name: id, status: 'sm-lost', source: 'Google', exec: 'Ravi', lossReason: 'c-location', lostAt: '2026-12-10T00:00:00Z', ...extra })
const report = (leads: Record<string, unknown>[], period: 30 | 90 | 365 | 'all' = 30) => buildLossReport({ leads, statuses: DEFAULT_STATUSES, lists, period, now: NOW })

describe('loss report', () => {
  const leads = [
    lead('A', { lossCompetitor: 'c-acme', lossFrom: 'sm-negotiation' }),
    lead('B', { source: 'Website', exec: 'Meera', lossReason: 'c-boughtelsewhere', lossCompetitor: 'c-acme' }),
    lead('C', { lostAt: '2026-06-01T00:00:00Z' }),
    lead('D', { archived: 1 }),
    lead('E', { status: 'sm-negotiation' }),
  ]

  it('counts only live lost leads inside the period', () => {
    const result = report(leads)
    expect(result.total).toBe(2)
    expect(result.reasons.map(item => [item.label, item.count])).toEqual([['Bought elsewhere', 1], ['Location', 1]])
    expect(report(leads, 'all').total).toBe(3)
  })

  it('groups by source, executive and the stage the lead was lost from, with leads to drill into', () => {
    const result = report(leads)
    expect(result.groups.source.map(group => group.key).sort()).toEqual(['Google', 'Website'])
    expect(result.groups.executive.find(group => group.key === 'Meera')?.leadIds).toEqual(['B'])
    expect(result.groups.stage.map(group => group.label).sort()).toEqual(['Lost', 'Negotiation'])
  })

  it('ranks competitors by name and shows leads with no recorded reason', () => {
    expect(report(leads).competitors).toEqual([{ key: 'c-acme', label: 'Acme Homes', count: 2 }])
    expect(report([lead('F', { lossReason: '', lostAt: '' })], 'all').reasons[0].label).toBe('No reason recorded')
  })
})
