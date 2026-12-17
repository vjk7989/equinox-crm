import { describe, expect, it } from 'vitest'
import { sanitizeLists, DEFAULT_LISTS } from '../../functions/src/crm/listsLib'
import { computeKpis } from './dashboardKpis'
import { DEFAULT_DASHBOARD, orderedTiles, sanitizeDashboard } from './dashboardSettings'

const NOW = new Date(2026, 11, 17, 12, 0)
const STORE = {
  leads: [{ id: 'L1' }, { id: 'L2' }, { id: 'L3' }],
  deals: [
    { id: 'D1', stage: 'Enquiry', value: 5e6, created: '2026-12-01' },
    { id: 'D2', stage: 'Token Paid', value: 1.2e7, created: '2026-12-03' },
    { id: 'D3', stage: 'Registration', value: 8e6, created: '2026-10-10' },
    { id: 'D4', stage: 'Negotiation', value: 9e6, created: '2026-12-05' },
  ],
  visits: [{ when: '2026-12-02T10:00' }, { when: '2026-12-15T11:00' }, { when: '2026-11-30T10:00' }],
  inventory: [{ status: 'Available' }, { status: 'Available' }, { status: 'Hold' }, { status: 'Booked' }, { status: 'Not released' }],
}
const values = (result: ReturnType<typeof computeKpis>) => result.kpis.map(kpi => [kpi.label, kpi.value, kpi.note])

// The old Dashboard built: [['Total Leads', n, 'in the CRM'], ['Site Visits (this month)', n, 'this month'], ['Bookings', n, 'token paid and beyond'],
// ['Revenue Booked', '₹x.x Cr', 'across all projects'], ['Inventory Available', n, 'of N units']]; bookings = Token Paid/Agreement/Registration/Possession.
describe('computeKpis under defaults = the old dashboard tiles', () => {
  it('same labels, values and notes in the same order', () => {
    expect(values(computeKpis(STORE, DEFAULT_LISTS, DEFAULT_DASHBOARD, NOW))).toEqual([
      ['Total Leads', 3, 'in the CRM'],
      ['Site Visits (this month)', 2, 'this month'],
      ['Bookings', 2, 'token paid and beyond'],
      ['Revenue Booked', '₹2.0 Cr', 'across all projects'],
      ['Inventory Available', 2, 'of 5 units'],
    ])
  })

  it('stage counts list every default stage in order; month keys are the last six months', () => {
    const result = computeKpis(STORE, DEFAULT_LISTS, DEFAULT_DASHBOARD, NOW)
    expect(result.stageCounts.map(stage => [stage.id, stage.count])).toEqual([['Enquiry', 1], ['Site Visit', 0], ['Negotiation', 1], ['Token Paid', 1], ['Agreement', 0], ['Registration', 1], ['Possession', 0]])
    expect(result.monthKeys).toEqual(['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'])
    expect(result.bookings.map(deal => deal.id)).toEqual(['D2', 'D3'])
  })

  it('an empty store gives zeros, not errors', () => {
    expect(values(computeKpis({}, DEFAULT_LISTS, DEFAULT_DASHBOARD, NOW))).toEqual([
      ['Total Leads', 0, 'in the CRM'], ['Site Visits (this month)', 0, 'this month'], ['Bookings', 0, 'token paid and beyond'], ['Revenue Booked', '₹0.0 Cr', 'across all projects'], ['Inventory Available', 0, 'of 0 units'],
    ])
  })

  it('month keys wrap the year in January', () => {
    expect(computeKpis(STORE, DEFAULT_LISTS, DEFAULT_DASHBOARD, new Date(2027, 0, 5)).monthKeys).toEqual(['2026-08', '2026-09', '2026-10', '2026-11', '2026-12', '2027-01'])
  })
})

describe('computeKpis with admin settings', () => {
  it('target 0 leaves the wording exactly as before', () => {
    const dashboard = sanitizeDashboard({ targets: { bookings: 0, revenue: 0, visits: 0 } })
    expect(values(computeKpis(STORE, DEFAULT_LISTS, dashboard, NOW))).toEqual(values(computeKpis(STORE, DEFAULT_LISTS, DEFAULT_DASHBOARD, NOW)))
  })

  it('a visits target of 4 shows "2 of 4" as 50%', () => {
    const result = computeKpis(STORE, DEFAULT_LISTS, sanitizeDashboard({ targets: { visits: 4 } }), NOW)
    expect(result.kpis.find(kpi => kpi.id === 'visitsMonth')?.note).toBe('this month · 50% of 4 target')
  })

  it('a revenue target shows the percentage and the target in crore', () => {
    const store = { ...STORE, deals: STORE.deals.filter(deal => deal.created.startsWith('2026-12')) }
    const result = computeKpis(store, DEFAULT_LISTS, sanitizeDashboard({ targets: { revenue: 2.4e7 } }), NOW)
    expect(result.kpis.find(kpi => kpi.id === 'revenue')?.note).toBe('across all projects · 50% of ₹2.4 Cr target')
  })

  // Targets are monthly (plan D-i), so progress must count this month's bookings: D2 (created 2026-12-03) only, not D3 from October.
  it('a monthly bookings target of 2 counts this month\'s bookings only -> 50%', () => {
    const result = computeKpis(STORE, DEFAULT_LISTS, sanitizeDashboard({ targets: { bookings: 2 } }), NOW)
    expect(result.kpis.find(kpi => kpi.id === 'bookings')?.note).toBe('token paid and beyond · 50% of 2 target')
  })

  it('bookings follow countsAsBooking, including a custom stage, and drop an unticked built-in stage', () => {
    const lists = sanitizeLists({ dealStages: [{ id: 'c-blocking', label: 'Blocking', countsAsBooking: true }, { id: 'Registration', label: 'Registration', countsAsBooking: false }] })
    const store = { ...STORE, deals: [...STORE.deals, { id: 'D5', stage: 'c-blocking', value: 1e7, created: '2026-12-10' }] }
    const result = computeKpis(store, lists, DEFAULT_DASHBOARD, NOW)
    expect(result.bookings.map(deal => deal.id)).toEqual(['D2', 'D5'])
    expect(result.kpis.find(kpi => kpi.id === 'revenue')?.value).toBe('₹2.2 Cr')
    expect(result.stageCounts.find(stage => stage.id === 'c-blocking')).toEqual({ id: 'c-blocking', label: 'Blocking', count: 1 })
  })

  it('"available" follows the available flag', () => {
    const lists = sanitizeLists({ unitStatuses: [{ id: 'Hold', label: 'Hold', available: true }] })
    expect(computeKpis(STORE, lists, DEFAULT_DASHBOARD, NOW).kpis.find(kpi => kpi.id === 'inventoryAvailable')?.value).toBe(3)
  })

  it('a hidden stage with no deals is left out of stage counts; a hidden stage still in use stays', () => {
    const lists = sanitizeLists({ dealStages: [{ id: 'Site Visit', label: 'Site Visit', active: false }, { id: 'Negotiation', label: 'Negotiation', active: false }] })
    const ids = computeKpis(STORE, lists, DEFAULT_DASHBOARD, NOW).stageCounts.map(stage => stage.id)
    expect(ids).not.toContain('Site Visit')
    expect(ids).toContain('Negotiation')
  })

  it('tiles follow the admin label, visibility and order', () => {
    const dashboard = sanitizeDashboard({ tiles: { revenue: { label: 'Sales value', order: -1 }, totalLeads: { visible: false } } })
    expect(computeKpis(STORE, DEFAULT_LISTS, dashboard, NOW).kpis.map(kpi => kpi.label)).toEqual(['Sales value', 'Site Visits (this month)', 'Bookings', 'Inventory Available'])
  })
})

describe('sanitizeDashboard / orderedTiles', () => {
  it.each([undefined, null, 'x', {}])('%p -> defaults', raw => {
    expect(sanitizeDashboard(raw)).toEqual(DEFAULT_DASHBOARD)
  })

  it('targets: 0..1e12 numbers, else 0', () => {
    expect(sanitizeDashboard({ targets: { bookings: 5, revenue: 1e12, visits: -1 } }).targets).toEqual({ bookings: 5, revenue: 1e12, visits: 0 })
    expect(sanitizeDashboard({ targets: { bookings: '5', revenue: 1e13, visits: Number.NaN } }).targets).toEqual({ bookings: 0, revenue: 0, visits: 0 })
  })

  it('tile labels trimmed and clipped to 40; blank keeps the default', () => {
    const tiles = sanitizeDashboard({ tiles: { bookings: { label: '  ' }, revenue: { label: 'x'.repeat(50) } } }).tiles
    expect(tiles.bookings.label).toBe('Bookings')
    expect(tiles.revenue.label).toHaveLength(40)
  })

  it('equal orders keep the built-in order; all hidden -> no tiles', () => {
    const same = sanitizeDashboard({ tiles: Object.fromEntries(['totalLeads', 'visitsMonth', 'bookings', 'revenue', 'inventoryAvailable'].map(id => [id, { order: 1 }])) })
    expect(orderedTiles(same)).toEqual(['totalLeads', 'visitsMonth', 'bookings', 'revenue', 'inventoryAvailable'])
    const none = sanitizeDashboard({ tiles: Object.fromEntries(['totalLeads', 'visitsMonth', 'bookings', 'revenue', 'inventoryAvailable'].map(id => [id, { visible: false }])) })
    expect(orderedTiles(none)).toEqual([])
  })
})
