import { describe, expect, it } from 'vitest'
import { freshDefaultLists } from '../../functions/src/crm/listsLib'
import { bulkStatusOptions } from './bulkActions'
import { DEFAULT_STATUSES } from './leadStatuses'
import { buildLossReport, withoutReasonCount } from './lossReport'

const NOW = new Date('2026-12-19T10:00:00Z').getTime()
const lists = freshDefaultLists()
const lead = (id: string, extra: Record<string, unknown>) => ({ id, name: id, status: 'sm-lost', ...extra })
const report = (leads: Record<string, unknown>[], period: 30 | 90 | 365 | 'all') => buildLossReport({ leads, statuses: DEFAULT_STATUSES, lists, period, now: NOW })

describe('RR-E3 legacy lost leads', () => {
  const leads = [lead('old', {}), lead('new', { lostAt: '2026-12-10T00:00:00Z', lossReason: 'c-location' })]

  it('a lead with no lostAt shows under All time as "No reason recorded"', () => {
    const result = report(leads, 'all')
    expect(result.total).toBe(2)
    expect(withoutReasonCount(result)).toBe(1)
    expect(result.reasons.map(item => item.label)).toContain('No reason recorded')
  })

  it('it is not in a 90-day window until lostAt is backfilled', () => {
    expect(report(leads, 90).total).toBe(1)
    expect(report([lead('old', { lostAt: '2026-11-01T00:00:00Z' })], 90).total).toBe(1)
  })

  it('an empty period reports 0 and 0', () => {
    expect(report([], 'all').total).toBe(0)
    expect(withoutReasonCount(report([], 'all'))).toBe(0)
  })
})

describe('RR-E3 bulk status menu', () => {
  it('has no status that needs a loss reason', () => {
    const options = bulkStatusOptions(DEFAULT_STATUSES)
    expect(options.length).toBeGreaterThan(0)
    expect(options.some(status => status.needsLossReason)).toBe(false)
  })
})
