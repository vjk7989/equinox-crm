import { describe, expect, it } from 'vitest'
import { DEFAULT_LISTS, type ConfigItem, type Lists } from '../../functions/src/crm/listsLib'
import type { LeadStatus } from './leadStatuses'
import { COMPETITORS_LIST, LOSS_REASONS_LIST } from './lossReason'
import { NO_REASON, buildLossReport, type LossPeriod } from './lossReport'

const item = (id: string, label: string, active = true): ConfigItem => ({ id, label, active })
const makeLists = (reasons: ConfigItem[], competitors: ConfigItem[]): Lists => {
  const lists = structuredClone(DEFAULT_LISTS) as Lists
  lists.custom[LOSS_REASONS_LIST] = { ...lists.custom[LOSS_REASONS_LIST], items: reasons }
  lists.custom[COMPETITORS_LIST] = { ...lists.custom[COMPETITORS_LIST], items: competitors }
  return lists
}
const LISTS = makeLists([item('r-price', 'Too costly'), item('r-loc', 'Location'), item('r-hidden', 'Hidden reason', false)], ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(key => item('c-' + key, 'Comp ' + key.toUpperCase())))

const STATUSES: LeadStatus[] = [
  { id: 'fresh', label: 'Fresh', group: 'Sales', color: 'blue', order: 0 },
  { id: 'nego', label: 'Negotiation', group: 'Sales', color: 'blue', order: 1 },
  { id: 'sold', label: 'Sold', group: 'Sales', color: 'green', order: 2, isFinal: true },
  { id: 'lost', label: 'Lost', group: 'Sales', color: 'red', order: 3, isFinal: true, needsLossReason: true },
  { id: 'nope', label: 'Not interested', group: 'Pre', color: 'red', order: 4, isFinal: true, needsLossReason: true },
]
const NOW = Date.parse('2026-12-19T12:00:00Z')
const DAY = 86_400_000
const ago = (days: number) => new Date(NOW - days * DAY).toISOString()
const lost = (id: string, extra: Record<string, unknown> = {}) => ({ id, status: 'lost', source: 'Website', exec: 'Ravi', lossReason: 'r-price', lostAt: ago(1), lossFrom: 'nego', ...extra })
const report = (leads: Record<string, unknown>[], period: LossPeriod = 'all') => buildLossReport({ leads, statuses: STATUSES, lists: LISTS, period, now: NOW })

describe('OA2.2 which leads count', () => {
  it('counts only leads in a needsLossReason status', () => {
    const result = report([lost('A'), { id: 'B', status: 'sold' }, { id: 'C', status: 'nego' }, lost('D', { status: 'nope' })])
    expect(result.total).toBe(2)
  })
  it('empty input gives an empty report', () => {
    const result = report([])
    expect(result).toEqual({ total: 0, reasons: [], competitors: [], groups: { source: [], executive: [], stage: [] } })
  })
  it('excludes archived: 1', () => expect(report([lost('A', { archived: 1 }), lost('B', { archived: 0 })]).total).toBe(1))
  it('excludes archived: true too (Firestore boolean, defense in depth)', () => expect(report([lost('A', { archived: true }), lost('B')]).total).toBe(1))
  it('resolves legacy / unknown statuses without throwing', () => expect(report([lost('A', { status: 'no-such-status' }), lost('B', { status: undefined })]).total).toBe(0))
})

describe('OA2.2 period by lostAt', () => {
  const leads = [lost('d0', { lostAt: ago(0) }), lost('d29', { lostAt: ago(29) }), lost('d30', { lostAt: ago(30) }), lost('d31', { lostAt: ago(31) }), lost('d90', { lostAt: ago(90) }), lost('d91', { lostAt: ago(91) }), lost('d365', { lostAt: ago(365) }), lost('d366', { lostAt: ago(366) }), lost('none', { lostAt: '' }), lost('bad', { lostAt: 'not a date' })]
  const ids = (period: LossPeriod) => report(leads, period).groups.source.flatMap(group => group.leadIds).sort()
  it('30 days includes day 30 and excludes day 31', () => expect(ids(30)).toEqual(['d0', 'd29', 'd30']))
  it('90 days boundary', () => expect(ids(90)).toEqual(['d0', 'd29', 'd30', 'd31', 'd90']))
  it('365 days boundary', () => expect(ids(365)).toEqual(['d0', 'd29', 'd30', 'd31', 'd365', 'd90', 'd91']))
  it('all time includes missing and invalid lostAt', () => expect(report(leads, 'all').total).toBe(10))
  it('a lostAt in the future is not counted as lost in the last 30 days', () => expect(report([lost('F', { lostAt: new Date(NOW + 5 * DAY).toISOString() })], 30).total).toBe(0))
})

describe('OA2.2 grouping', () => {
  const leads = [
    lost('A', { source: 'Website', exec: 'Ravi', lossFrom: 'nego', lossReason: 'r-price' }),
    lost('B', { source: 'Website', exec: 'Asha', lossFrom: 'fresh', lossReason: 'r-loc' }),
    lost('C', { source: '', exec: '', lossFrom: '', lossReason: '' }),
    lost('D', { source: 'IVR', exec: 'Ravi', lossFrom: 'deleted-status', lossReason: 'r-hidden' }),
  ]
  const result = report(leads)
  it('groups by source with Unknown fallback and drill-down ids', () => {
    expect(result.groups.source.map(group => [group.key, group.count, group.leadIds])).toEqual([['Website', 2, ['A', 'B']], ['IVR', 1, ['D']], ['Unknown', 1, ['C']]])
  })
  it('groups by executive with Unassigned fallback', () => {
    expect(result.groups.executive.map(group => [group.key, group.count])).toEqual([['Ravi', 2], ['Asha', 1], ['Unassigned', 1]])
  })
  it('groups by stage lost from, falling back to the loss status itself when lossFrom is empty or unknown', () => {
    const stage = Object.fromEntries(result.groups.stage.map(group => [group.key, group.leadIds]))
    expect(stage).toEqual({ nego: ['A'], fresh: ['B'], lost: ['C', 'D'] })
    expect(result.groups.stage.find(group => group.key === 'nego')?.label).toBe('Negotiation')
  })
  it('missing reason tallies as none with a readable label', () => {
    const none = result.reasons.find(tally => tally.key === NO_REASON)
    expect(none).toEqual({ key: NO_REASON, label: 'No reason recorded', count: 1 })
  })
  it('a reason hidden later keeps its label', () => expect(result.reasons.find(tally => tally.key === 'r-hidden')?.label).toBe('Hidden reason'))
  it('per-group reason breakdown sums to the group count', () => {
    for (const group of [...result.groups.source, ...result.groups.executive, ...result.groups.stage]) expect(group.reasons.reduce((sum, tally) => sum + tally.count, 0)).toBe(group.count)
  })
})

describe('OA2.2 top 5 competitors', () => {
  it('lists at most 5, sorted by count then label', () => {
    const counts: Record<string, number> = { 'c-a': 1, 'c-b': 4, 'c-c': 2, 'c-d': 2, 'c-e': 3, 'c-f': 1, 'c-g': 5 }
    const leads = Object.entries(counts).flatMap(([competitor, count]) => Array.from({ length: count }, (_, index) => lost(competitor + index, { lossCompetitor: competitor })))
    const result = report(leads)
    expect(result.competitors.map(tally => [tally.key, tally.count])).toEqual([['c-g', 5], ['c-b', 4], ['c-e', 3], ['c-c', 2], ['c-d', 2]])
  })
  it('ties at the cut-off break alphabetically by label (deterministic)', () => {
    const leads = ['c-f', 'c-e', 'c-d', 'c-c', 'c-b', 'c-a'].map(competitor => lost(competitor, { lossCompetitor: competitor }))
    expect(report(leads).competitors.map(tally => tally.label)).toEqual(['Comp A', 'Comp B', 'Comp C', 'Comp D', 'Comp E'])
  })
  it('a deleted competitor id shows as the raw id, still counted', () => {
    expect(report([lost('A', { lossCompetitor: 'c-removed' })]).competitors).toEqual([{ key: 'c-removed', label: 'c-removed', count: 1 }])
  })
  it('leads without a competitor are not tallied', () => expect(report([lost('A'), lost('B', { lossCompetitor: '' })]).competitors).toEqual([]))
})
