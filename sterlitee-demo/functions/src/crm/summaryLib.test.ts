import { describe, expect, it } from 'vitest'
import { computeKpis as appKpis } from '../../../src/crm/dashboardKpis'
import { DEFAULT_DASHBOARD } from '../../../src/crm/dashboardSettings'
import { DEFAULT_LISTS } from './listsLib'
import { computeKpis, sanitizeDashboard } from './summaryLib'

const NOW = new Date('2026-12-18T10:00:00.000Z')
const store = {
  leads: [{ id: 'L1' }, { id: 'L2' }, { id: 'L3' }],
  deals: [
    { id: 'D1', stage: 'Token Paid', value: 12_000_000, created: '2026-12-02T05:00:00.000Z' },
    { id: 'D2', stage: 'Negotiation', value: 5_000_000, created: '2026-11-02T05:00:00.000Z' },
    { id: 'D3', stage: 'Agreement', value: 8_000_000, created: '2026-11-20T05:00:00.000Z' },
  ],
  inventory: [{ id: 'u1', status: 'Available' }, { id: 'u2', status: 'Booked' }],
  visits: [{ id: 'V1', when: '2026-12-10T10:00' }, { id: 'V2', when: '2026-11-10T10:00' }],
}
const dashboard = sanitizeDashboard({ targets: { bookings: 4, revenue: 50_000_000, visits: 10 } })

describe('summaryLib', () => {
  it('gives the same result as the app entry point for default and targeted settings', () => {
    expect(computeKpis(store, DEFAULT_LISTS, DEFAULT_DASHBOARD, NOW)).toEqual(appKpis(store, DEFAULT_LISTS, DEFAULT_DASHBOARD, NOW))
    expect(computeKpis(store, DEFAULT_LISTS, dashboard, NOW)).toEqual(appKpis(store, DEFAULT_LISTS, dashboard, NOW))
  })

  it('counts leads, bookings, revenue and stages from the fixtures', () => {
    const { kpis, stageCounts } = computeKpis(store, DEFAULT_LISTS, DEFAULT_DASHBOARD, NOW)
    const value = (id: string) => kpis.find(kpi => kpi.id === id)?.value
    expect(value('totalLeads')).toBe(3)
    expect(value('bookings')).toBe(2)
    expect(value('revenue')).toBe('₹2.0 Cr')
    expect(stageCounts.find(stage => stage.id === 'Token Paid')?.count).toBe(1)
  })

  it('copes with an empty store', () => {
    expect(computeKpis({}, DEFAULT_LISTS, DEFAULT_DASHBOARD, NOW).kpis.map(kpi => kpi.value)).toEqual([0, 0, 0, '₹0.0 Cr', 0])
  })

  it('uses India time for the month when asked: late 30 Nov UTC is already December in IST', () => {
    const lateUtc = new Date('2026-11-30T20:00:00.000Z')
    const visits = [{ id: 'V1', when: '2026-12-01T09:00' }, { id: 'V2', when: '2026-11-30T09:00' }]
    const visitsTile = (zone?: 'Asia/Kolkata') => computeKpis({ visits }, DEFAULT_LISTS, DEFAULT_DASHBOARD, lateUtc, zone).kpis.find(kpi => kpi.id === 'visitsMonth')?.value
    expect(visitsTile('Asia/Kolkata')).toBe(1)
    expect(computeKpis({}, DEFAULT_LISTS, DEFAULT_DASHBOARD, lateUtc, 'Asia/Kolkata').monthKeys.at(-1)).toBe('2026-12')
  })
})
