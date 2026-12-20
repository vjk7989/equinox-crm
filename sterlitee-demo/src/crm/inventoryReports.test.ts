import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DEFAULT_LISTS } from '../../functions/src/crm/listsLib'
import type { UnitEvent } from '../../functions/src/crm/unitControlsLib'
import { sanitizeVillaTypes } from '../../functions/src/crm/villaTypesLib'
import { InventoryReports } from '../pages/inventory/InventoryReports'
import { csvCell, toCsv, unitColumns } from './csvExport'
import { grandTotalOf, movement, periodKey, tagIds, unsoldValue, velocity, type ReportUnit } from './inventoryReports'

const ev = (kind: UnitEvent['kind'], at: number, to = '', unitId = 'V1'): UnitEvent => ({ unitId, kind, from: '', to, by: 'a@x.com', at })
const d = (iso: string) => Date.parse(iso)
const events = [ev('block', d('2026-11-30T20:00:00Z')), ev('block', d('2026-12-05T10:00:00Z')), ev('release', d('2026-12-06T10:00:00Z')), ev('expire', d('2026-12-07T10:00:00Z')), ev('status', d('2026-12-08T10:00:00Z'), 'Booked'), ev('status', d('2026-12-09T10:00:00Z'), 'On Hold'), ev('track', d('2026-12-09T10:00:00Z'), 'Booked')]

describe('movement and velocity', () => {
  it('buckets by India month; 30 Nov 20:00 UTC is already December in IST', () => {
    expect(periodKey(d('2026-11-30T20:00:00Z'))).toBe('2026-12')
    expect(movement(events, ['booked'], 0, Infinity)).toEqual([{ period: '2026-12', block: 2, book: 1, release: 2 }])
  })
  it('limits to the range and can group by day', () => {
    expect(movement(events, ['Booked'], d('2026-12-06T00:00:00Z'), d('2026-12-08T00:00:00Z'), 'day').map(r => r.period)).toEqual(['2026-12-06', '2026-12-07'])
  })
  it('compares bookings this month with the target', () => {
    expect(velocity(events, ['Booked'], 5, d('2026-12-15T00:00:00Z'))).toEqual({ booked: 1, target: 5, ratio: 0.2 })
    expect(velocity(events, ['Booked'], 0, d('2026-12-15T00:00:00Z')).ratio).toBeNull()
  })
})

const rates = { baseRate: 5000, constructionRate: 2500, clubhouse: 0, infraRate: 0, bescomRate: 0, gstConstruction: 0, gstAdditional: 0, legal: 0, maintenanceRate: 0, maintenanceMonths: 0, corpusRate: 0, gstMaintenance: 0, fallbackFactor: 1, far: [{ dimension: '30x40', facing: 'East', bua: 2000 }], sizes: [{ dimension: '30x40', plotArea: 1200 }], plc: [] }
const types = sanitizeVillaTypes([{ id: 't1', label: 'Type One', bua: 2000, carpet: 0, specs: [], floorPlans: [], priceBasis: {}, active: true }])
const unit = (id: string, extra: Partial<ReportUnit> = {}): ReportUnit => ({ id, status: 'Available', plotArea: 1200, facing: 'East', dimension: '30x40', ...extra })
const ctx = { rates: rates as never, types }

describe('unsold value', () => {
  const units = [unit('V1', { ownerParty: 'Developer', villaTypeId: 't1' }), unit('V2', { ownerParty: 'Developer' }), unit('V3', { status: 'Booked' }), unit('V4', { plotArea: 0, dimension: 'zz' })]
  it('prices through the type and groups by owner and type, leaving sold villas out', () => {
    const total = grandTotalOf(units[0], ctx)
    expect(total).toBeGreaterThan(0)
    const out = unsoldValue(units, ['Available'], DEFAULT_LISTS, ctx, 'None')
    expect(out.total.count).toBe(3)
    expect(out.byOwner.find(g => g.key === 'Developer')).toMatchObject({ label: 'Developer', count: 3 })
    expect(out.byType.find(g => g.key === 't1')).toMatchObject({ label: 'Type One', count: 1, value: total })
    expect(out.byType.find(g => g.key === '')?.label).toBe('None')
  })
  it('counts villas that cannot be priced separately and survives a missing rate card', () => {
    expect(unsoldValue([unit('V9')], ['Available'], DEFAULT_LISTS, { rates: null, types }).total).toMatchObject({ count: 1, value: 0, unpriced: 1 })
  })
})

describe('unit CSV', () => {
  const lists = DEFAULT_LISTS
  it('has type, owner, tracks, tags and grand total, and guards formula injection', () => {
    const u = unit('=V1', { villaTypeId: 't1', ownerParty: 'Developer', custom: { tags: ['x', 5] } })
    const csv = toCsv(unitColumns({ lists, types, grandTotal: () => 1234 }), [u])
    const [head, row] = csv.split('\r\n')
    expect(head).toBe('Villa,Status,Villa type,Owner,Agreement,Registration,Construction,Tags,Plot area,Facing,Grand total')
    expect(row.startsWith("'=V1,Available,Type One,Developer,")).toBe(true)
    expect(row.endsWith(',1234')).toBe(true)
    expect(csvCell('=1+1')).toBe("'=1+1")
    expect(tagIds(u)).toEqual(['x'])
  })
})

describe('InventoryReports', () => {
  it('renders velocity, movement, unsold groups and the export button with 44px targets', () => {
    const html = renderToStaticMarkup(createElement(InventoryReports, { units: [unit('V1', { ownerParty: 'Developer' })], events, lists: DEFAULT_LISTS, rates: rates as never, types, bookedStatuses: ['Booked'], unsoldStatuses: ['Available'], velocityPerMonth: 5, now: d('2026-12-15T00:00:00Z'), labels: { exportUnits: 'Download villas' } }))
    expect(html).toContain('1 / 5 this month (20%)')
    expect(html).toContain('2026-12')
    expect(html).toContain('Download villas')
    expect(html).toContain('By owner')
    expect(html).toContain('inv-tap')
    expect(readFileSync(new URL('../inventory.css', import.meta.url), 'utf8')).toContain('.inv-tap{min-height:var(--h-touch)')
  })
})
