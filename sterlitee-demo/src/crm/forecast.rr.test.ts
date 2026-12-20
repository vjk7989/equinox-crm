import { describe, expect, it } from 'vitest'
import { buildForecast } from './forecast'
import type { LeadStatus } from './leadStatuses'

const NOW = new Date('2026-12-20T10:00:00Z').getTime()
const statuses: LeadStatus[] = [{ id: 'visit', label: 'Visit done', group: 'g', color: '#000', order: 1, probability: 50, bookInMonths: 1 }]
const lead = (id: string, lastContactAt: string) => ({ id, status: 'visit', created: '2026-01-01T00:00:00Z', lastContactAt })

describe('RR-E4 forecast leaves out neglected leads', () => {
  const leads = [lead('fresh', '2026-12-18T00:00:00Z'), lead('stale', '2026-09-01T00:00:00Z')]

  it('a neglected lead adds 0 and is counted as left out', () => {
    const result = buildForecast({ leads, statuses, now: NOW, neglectedDays: 30 })
    expect(result.total).toBe(0.5)
    expect(result.openLeads).toBe(1)
    expect(result.staleLeads).toBe(1)
  })

  it('a fresh lead is unchanged', () => {
    const result = buildForecast({ leads: [leads[0]], statuses, now: NOW, neglectedDays: 30 })
    expect(result).toMatchObject({ total: 0.5, openLeads: 1, staleLeads: 0 })
  })

  it('without neglectedDays nothing is dropped', () => {
    expect(buildForecast({ leads, statuses, now: NOW })).toMatchObject({ total: 1, openLeads: 2, staleLeads: 0 })
  })

  it('a longer admin setting keeps the older lead', () => {
    expect(buildForecast({ leads, statuses, now: NOW, neglectedDays: 365 }).staleLeads).toBe(0)
  })
})
