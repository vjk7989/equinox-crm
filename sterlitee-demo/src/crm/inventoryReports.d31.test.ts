import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DEFAULT_LISTS, type Lists } from '../../functions/src/crm/listsLib'
import type { UnitEvent } from '../../functions/src/crm/unitControlsLib'
import { sanitizeVillaTypes } from '../../functions/src/crm/villaTypesLib'
import { InventoryReports } from '../pages/inventory/InventoryReports'
import { toCsv, unitColumns } from './csvExport'
import { grandTotalOf, movement, periodKey, tagIds, unsoldValue, velocity, type ReportUnit } from './inventoryReports'

const ev = (kind: string, at: unknown, to = '', unitId = 'V1', from = ''): UnitEvent => ({ unitId, kind, from, to, by: 'a@x.com', at } as unknown as UnitEvent)
const d = (iso: string) => Date.parse(iso)
const all = (events: UnitEvent[], booked = ['Booked'], by: 'day' | 'month' = 'month') => movement(events, booked, 0, Infinity, by)

describe('D3.1 movement: IST bucketing at boundaries', () => {
  it('18:29:59 UTC on the last day of a month stays in that month; 18:30:00 UTC is the next IST month', () => {
    expect(periodKey(d('2026-01-31T18:29:59.999Z'))).toBe('2026-01')
    expect(periodKey(d('2026-01-31T18:30:00.000Z'))).toBe('2026-02')
    expect(all([ev('block', d('2026-01-31T18:29:59Z')), ev('block', d('2026-01-31T18:30:00Z'))])).toEqual([
      { period: '2026-01', block: 1, book: 0, release: 0 },
      { period: '2026-02', block: 1, book: 0, release: 0 },
    ])
  })
  it('rolls the year over at 31 Dec 18:30 UTC', () => {
    expect(periodKey(d('2026-12-31T18:29:59Z'))).toBe('2026-12')
    expect(periodKey(d('2026-12-31T18:30:00Z'))).toBe('2027-01')
    expect(periodKey(d('2026-12-31T18:30:00Z'), 'day')).toBe('2027-01-01')
    expect(all([ev('release', d('2026-12-31T18:30:00Z')), ev('release', d('2026-12-31T18:29:59Z'))]).map(r => r.period)).toEqual(['2026-12', '2027-01'])
  })
  it('handles a leap day in IST', () => {
    expect(periodKey(d('2028-02-28T18:30:00Z'), 'day')).toBe('2028-02-29')
    expect(periodKey(d('2028-02-29T18:29:59Z'), 'day')).toBe('2028-02-29')
    expect(periodKey(d('2028-02-29T18:30:00Z'), 'day')).toBe('2028-03-01')
    expect(periodKey(d('2028-02-29T18:30:00Z'))).toBe('2028-03')
    expect(periodKey(d('2027-02-28T18:30:00Z'), 'day')).toBe('2027-03-01')
  })
  it('day buckets split at 18:30 UTC and sort chronologically across months', () => {
    const rows = all([ev('block', d('2026-03-01T00:00:00Z')), ev('block', d('2026-02-28T18:29:59Z')), ev('block', d('2026-02-28T18:30:00Z'))], ['Booked'], 'day')
    expect(rows).toEqual([
      { period: '2026-02-28', block: 1, book: 0, release: 0 },
      { period: '2026-03-01', block: 2, book: 0, release: 0 },
    ])
  })
  it('range is from-inclusive, to-exclusive', () => {
    const at = d('2026-05-10T10:00:00Z')
    expect(movement([ev('block', at)], [], at, at + 1)).toHaveLength(1)
    expect(movement([ev('block', at)], [], at + 1, Infinity)).toHaveLength(0)
    expect(movement([ev('block', at)], [], 0, at)).toHaveLength(0)
  })
})

describe('D3.1 movement: bad and unusual events', () => {
  it('skips events with missing, NaN or non-numeric `at`', () => {
    expect(all([ev('block', undefined), ev('block', NaN), ev('block', 'soon'), ev('block', {})])).toEqual([])
  })
  it('skips an event with a null `at` (not bucketed into 1970-01)', () => {
    expect(all([ev('block', null)])).toEqual([])
  })
  it('never produces a NaN period, even for a numeric-string `at`', () => {
    const rows = all([ev('block', String(d('2026-06-10T10:00:00Z')))])
    expect(rows.every(r => !r.period.includes('NaN'))).toBe(true)
  })
  it('ignores unknown kinds and does not count extend as a block', () => {
    const at = d('2026-06-10T10:00:00Z')
    const rows = all([ev('extend', at), ev('teleport', at), ev('track', at, 'Booked'), ev('owner', at, 'Booked'), ev('restrict', at), ev('lift', at)])
    expect(rows).toEqual([])
  })
  it('counts expire as a release, alongside release', () => {
    const at = d('2026-06-10T10:00:00Z')
    expect(all([ev('expire', at), ev('release', at), ev('block', at)])).toEqual([{ period: '2026-06', block: 1, book: 0, release: 2 }])
  })
  it('empty events and empty booked list give no rows / no books', () => {
    expect(all([])).toEqual([])
    expect(all([ev('status', d('2026-06-10T10:00:00Z'), 'Booked')], [])).toEqual([])
  })
})

describe('D3.1 movement and velocity: status events into a booked status', () => {
  const at = d('2026-07-10T10:00:00Z')
  it('matches the booked status name case- and whitespace-insensitively', () => {
    const rows = all([ev('status', at, 'BOOKED'), ev('status', at, ' booked '), ev('status', at, 'Booked')], [' Booked '])
    expect(rows).toEqual([{ period: '2026-07', block: 0, book: 3, release: 0 }])
  })
  it('a status event to a non-booked status is not a booking', () => {
    expect(all([ev('status', at, 'Available'), ev('status', at, 'Booked-ish')])).toEqual([])
  })
  it('a booking then an un-booking in the same month: book stays 1 (no decrement), velocity counts 1', () => {
    const events = [ev('status', at, 'Booked', 'V1', 'Available'), ev('status', at + 1000, 'Available', 'V1', 'Booked')]
    expect(all(events)).toEqual([{ period: '2026-07', block: 0, book: 1, release: 0 }])
    expect(velocity(events, ['Booked'], 4, at).booked).toBe(1)
  })
  it('the same villa booked twice in a month counts two book events (documents current behaviour)', () => {
    const events = [ev('status', at, 'Booked', 'V1', 'Available'), ev('status', at + 1, 'Available', 'V1', 'Booked'), ev('status', at + 2, 'Booked', 'V1', 'Available')]
    expect(all(events)[0].book).toBe(2)
    expect(velocity(events, ['Booked'], 4, at).booked).toBe(2)
  })
  it('a move between two booked statuses (Booked -> Sold) is not a new booking for velocity', () => {
    const events = [ev('status', at, 'Booked', 'V1', 'Available'), ev('status', at + 1, 'Sold', 'V1', 'Booked')]
    expect(velocity(events, ['Booked', 'Sold'], 4, at).booked).toBe(1)
  })
  it('velocity counts only books in the IST month of now; blocks and releases do not count', () => {
    const events = [ev('block', at), ev('release', at), ev('expire', at), ev('status', at, 'Booked'), ev('status', d('2026-06-30T18:29:59Z'), 'Booked'), ev('status', d('2026-07-31T18:30:00Z'), 'Booked')]
    expect(velocity(events, ['Booked'], 2, at)).toEqual({ booked: 1, target: 2, ratio: 0.5 })
  })
})

describe('D3.1 velocity: targets and month boundary', () => {
  const at = d('2026-07-10T10:00:00Z')
  const events = [ev('status', at, 'Booked')]
  it('target 0 gives a null ratio', () => {
    expect(velocity(events, ['Booked'], 0, at)).toEqual({ booked: 1, target: 0, ratio: null })
  })
  it('negative and NaN targets give a null ratio', () => {
    expect(velocity(events, ['Booked'], -3, at).ratio).toBeNull()
    expect(velocity(events, ['Booked'], NaN, at).ratio).toBeNull()
  })
  it('ratio may exceed 1 when bookings beat the target', () => {
    expect(velocity([...events, ev('status', at, 'Booked', 'V2')], ['Booked'], 1, at).ratio).toBe(2)
  })
  it('now at 18:30:00 UTC on the last day is already the next IST month', () => {
    const july = [ev('status', d('2026-07-31T18:29:59Z'), 'Booked')]
    expect(velocity(july, ['Booked'], 1, d('2026-07-31T18:29:59Z')).booked).toBe(1)
    expect(velocity(july, ['Booked'], 1, d('2026-07-31T18:30:00Z')).booked).toBe(0)
    expect(velocity([ev('status', d('2026-07-31T18:30:00Z'), 'Booked')], ['Booked'], 1, d('2026-08-01T00:00:00Z')).booked).toBe(1)
  })
  it('no events gives 0 booked and ratio 0', () => {
    expect(velocity([], ['Booked'], 5, at)).toEqual({ booked: 0, target: 5, ratio: 0 })
  })
})

const rates = { baseRate: 5000, constructionRate: 2500, clubhouse: 0, infraRate: 0, bescomRate: 0, gstConstruction: 0, gstAdditional: 0, legal: 0, maintenanceRate: 0, maintenanceMonths: 0, corpusRate: 0, gstMaintenance: 0, fallbackFactor: 1, far: [{ dimension: '30x40', facing: 'East', bua: 2000 }], sizes: [{ dimension: '30x40', plotArea: 1200 }], plc: [] }
const types = sanitizeVillaTypes([
  { id: 't1', label: 'Type One', bua: 2000, carpet: 0, specs: [], floorPlans: [], priceBasis: {}, active: true },
  { id: 't2', label: 'Old Type', bua: 3000, carpet: 0, specs: [], floorPlans: [], priceBasis: {}, active: false },
])
const unit = (id: string, extra: Partial<ReportUnit> = {}): ReportUnit => ({ id, status: 'Available', plotArea: 1200, facing: 'East', dimension: '30x40', ...extra })
const ctx = { rates: rates as never, types }

describe('D3.1 unsold value', () => {
  it('a unit with no owner counts under the first active owner party; the none label is only for an empty list', () => {
    const out = unsoldValue([unit('V1')], ['Available'], DEFAULT_LISTS, ctx, 'Nobody')
    expect(out.byOwner).toHaveLength(1)
    expect(out.byOwner[0]).toMatchObject({ key: 'Developer', label: 'Developer', count: 1 })
    const empty = unsoldValue([unit('V1')], ['Available'], { ...DEFAULT_LISTS, ownerParties: [] }, ctx, 'Nobody')
    expect(empty.byOwner[0]).toMatchObject({ key: '', label: 'Nobody', count: 1 })
  })
  it('default none label is an em dash', () => {
    expect(unsoldValue([unit('V1')], ['Available'], DEFAULT_LISTS, ctx).byType[0].label).toBe('—')
  })
  it('an unknown villaTypeId is grouped under its id and priced from the villa itself', () => {
    const out = unsoldValue([unit('V1', { villaTypeId: 'ghost' })], ['Available'], DEFAULT_LISTS, ctx)
    expect(out.byType[0]).toMatchObject({ key: 'ghost', label: 'ghost', count: 1, unpriced: 0 })
    expect(out.byType[0].value).toBe(grandTotalOf(unit('V1'), ctx))
  })
  it('an inactive type still labels and prices its villas', () => {
    const v = unit('V1', { villaTypeId: 't2' })
    const out = unsoldValue([v], ['Available'], DEFAULT_LISTS, ctx)
    expect(out.byType[0]).toMatchObject({ key: 't2', label: 'Old Type', count: 1, unpriced: 0 })
    expect(grandTotalOf(v, ctx)).toBeGreaterThan(grandTotalOf(unit('V1', { villaTypeId: 't1' }), ctx) as number)
  })
  it('a unit that cannot be priced is counted as unpriced, not as 0 value', () => {
    const bad = unit('V2', { plotArea: 0, dimension: 'zz', facing: 'Nowhere' })
    expect(grandTotalOf(bad, ctx)).toBeNull()
    const out = unsoldValue([bad, unit('V1')], ['Available'], DEFAULT_LISTS, ctx)
    expect(out.total).toMatchObject({ count: 2, unpriced: 1, value: grandTotalOf(unit('V1'), ctx) })
  })
  it('totals equal the sum of the owner groups and of the type groups', () => {
    const units = [
      unit('A', { ownerParty: 'Developer', villaTypeId: 't1' }), unit('B', { ownerParty: 'Landowner', villaTypeId: 't2' }), unit('C'),
      unit('D', { ownerParty: 'Developer', plotArea: 0, dimension: 'zz', facing: 'X' }), unit('E', { status: 'Booked', ownerParty: 'Developer' }),
    ]
    const out = unsoldValue(units, ['available'], DEFAULT_LISTS, ctx)
    for (const groups of [out.byOwner, out.byType]) {
      expect(groups.reduce((s, g) => s + g.count, 0)).toBe(out.total.count)
      expect(groups.reduce((s, g) => s + g.value, 0)).toBe(out.total.value)
      expect(groups.reduce((s, g) => s + g.unpriced, 0)).toBe(out.total.unpriced)
    }
    expect(out.total.count).toBe(4)
  })
  it('no units, or no unsold statuses, gives an empty zero total', () => {
    expect(unsoldValue([], ['Available'], DEFAULT_LISTS, ctx)).toEqual({ byOwner: [], byType: [], total: { key: 'all', label: 'All', count: 0, value: 0, unpriced: 0 } })
    expect(unsoldValue([unit('V1')], [], DEFAULT_LISTS, ctx).total.count).toBe(0)
  })
})

const lists: Lists = {
  ...DEFAULT_LISTS,
  unitTags: [{ id: 'corner', label: 'Corner, park', active: true }, { id: 'evil', label: '=HYPERLINK("x")', active: true }, { id: 'q', label: 'He said "hi"', active: true }],
  ownerParties: [...DEFAULT_LISTS.ownerParties, { id: 'at', label: '@Owner', active: true }],
}
const rowOf = (u: ReportUnit, grandTotal: (u: ReportUnit) => number | null = () => 100) => toCsv(unitColumns({ lists, types, grandTotal }), [u]).split('\r\n')[1]
const csvOf = (u: ReportUnit[], grandTotal: (u: ReportUnit) => number | null = () => 100) => toCsv(unitColumns({ lists, types, grandTotal }), u)

describe('D3.1 unit CSV edge cases', () => {
  it.each([['=SUM(A1)'], ['+1'], ['-1+2'], ['@cmd'], ['\tx'], ['\rx']])('guards a villa id starting with %j', id => {
    const cell = rowOf(unit(id))
    expect(cell.startsWith(`'${id[0]}`) || cell.startsWith(`"'${id[0]}`)).toBe(true)
  })
  it('quotes commas, quotes and newlines in villa names', () => {
    const csv = csvOf([unit('Villa "A", 1\nnorth')])
    expect(csv.split('\r\n')[1].startsWith('"Villa ""A"", 1\nnorth",Available,')).toBe(true)
  })
  it('maps tag ids to labels, keeps an unknown id, and quotes/guards the joined cell', () => {
    expect(rowOf(unit('V1', { custom: { tags: ['corner', 'ghost-tag', 'q'] } }))).toContain(',"Corner, park; ghost-tag; He said ""hi""",')
  })
  it('guards a tags cell whose first label starts with =', () => {
    expect(rowOf(unit('V1', { custom: { tags: ['evil'] } }))).toContain(`,"'=HYPERLINK(""x"")",`)
  })
  it('guards an owner label starting with @', () => {
    expect(rowOf(unit('V1', { ownerParty: 'at' }))).toContain(",'@Owner,")
  })
  it('empty, missing and non-array tags give an empty cell', () => {
    for (const custom of [undefined, {}, { tags: [] }, { tags: 'corner' }, { tags: [1, null] }]) {
      expect(tagIds({ custom })).toEqual([])
      expect(rowOf(unit('V1', { custom }))).toBe('V1,Available,,,,,,,1200,East,100')
    }
  })
  it('a null grand total and a NaN grand total leave the cell empty', () => {
    expect(rowOf(unit('V1'), () => null).endsWith(',East,')).toBe(true)
    expect(rowOf(unit('V1'), () => NaN).endsWith(',East,')).toBe(true)
  })
  it('a zero plot area is blank, not 0', () => {
    expect(rowOf(unit('V1', { plotArea: 0 }))).toBe('V1,Available,,,,,,,,East,100')
  })
  it('an unknown villa type id is written as the id; labels of known tracks resolve', () => {
    const row = rowOf(unit('V1', { villaTypeId: 'ghost', ownerParty: 'Landowner' }))
    expect(row.startsWith('V1,Available,ghost,Landowner,')).toBe(true)
  })
  it('an empty unit list gives only the header line', () => {
    expect(csvOf([])).toBe('Villa,Status,Villa type,Owner,Agreement,Registration,Construction,Tags,Plot area,Facing,Grand total\r\n')
  })
})

describe('D3.1 InventoryReports component', () => {
  const base = { lists: DEFAULT_LISTS, rates: rates as never, types, bookedStatuses: ['Booked'], unsoldStatuses: ['Available'], now: d('2026-12-15T00:00:00Z') }
  it('renders with zero units and zero events', () => {
    const html = renderToStaticMarkup(createElement(InventoryReports, { ...base, units: [], events: [], velocityPerMonth: 5 }))
    expect(html).toContain('No activity yet')
    expect(html).toContain('0 / 5 this month (0%)')
    expect(html).toContain('₹0 (0 Villas)')
  })
  it('applies label overrides, including the none label', () => {
    const labels = { noEvents: 'Nothing moved', velocity: 'Pace', perMonth: 'per month', unsold: 'Stock', villas: 'homes', byOwner: 'Owners', byType: 'Types', none: 'Unassigned', unpriced: 'no price' }
    const html = renderToStaticMarkup(createElement(InventoryReports, { ...base, units: [unit('V1'), unit('V2', { plotArea: 0, dimension: 'zz', facing: 'X' })], events: [], velocityPerMonth: 0, labels }))
    for (const text of ['Nothing moved', 'Pace', 'per month', 'No target set', 'Stock', 'homes', 'Owners', 'Types', 'Unassigned', '1 no price']) expect(html).toContain(text)
    expect(html).not.toContain('No activity yet')
    expect(html).not.toContain('%)')
  })
  it('does not show NaN for a NaN or negative target', () => {
    for (const velocityPerMonth of [NaN, -2]) {
      const html = renderToStaticMarkup(createElement(InventoryReports, { ...base, units: [], events: [], velocityPerMonth }))
      expect(html).not.toContain('NaN')
      expect(html).not.toContain('%)')
    }
  })
})
