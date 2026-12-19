// Inventory reports: movement from the unit_events ledger, sales velocity against the admin's target, unsold value, unit export rows.
import { labelOf, type Lists } from '../../functions/src/crm/listsLib'
import type { UnitEvent } from '../../functions/src/crm/unitControlsLib'
import { villaTypeDefaults, type VillaType } from '../../functions/src/crm/villaTypesLib'
import { priceVilla, type Rates } from './pricing'
import { unitPricingInput, type UnitPricingSource } from './unitPricing'

export type ReportUnit = UnitPricingSource & {
  id: string
  status: string
  villaTypeId?: string
  ownerParty?: string
  agreementStatus?: string
  registrationStatus?: string
  constructionStatus?: string
  custom?: Record<string, unknown>
}
export type Movement = { period: string; block: number; book: number; release: number }
export type ValueGroup = { key: string; label: string; count: number; value: number; unpriced: number }
export type Velocity = { booked: number; target: number; ratio: number | null }

const IST_MS = 5.5 * 3_600_000
const two = (n: number) => String(n).padStart(2, '0')
// India's calendar, whatever the device zone.
export function periodKey(at: number, by: 'day' | 'month' = 'month'): string {
  const d = new Date(at + IST_MS)
  const month = `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}`
  return by === 'month' ? month : `${month}-${two(d.getUTCDate())}`
}

// block = block events; book = status events moving a villa to one of the booked statuses; release = release and expire events.
export function movement(events: UnitEvent[], bookedStatuses: string[], from: number, to: number, by: 'day' | 'month' = 'month'): Movement[] {
  const booked = new Set(bookedStatuses.map(status => status.trim().toLowerCase()))
  const isBooked = (status: unknown) => booked.has(String(status ?? '').trim().toLowerCase())
  const rows = new Map<string, Movement>()
  for (const event of events) {
    if (typeof event.at !== 'number' || !Number.isFinite(event.at) || !(event.at >= from && event.at < to)) continue
    // A booking is a move into a booked status from a non-booked one, so Booked -> Sold is not a second booking.
    const kind = event.kind === 'block' ? 'block' : event.kind === 'release' || event.kind === 'expire' ? 'release' : event.kind === 'status' && isBooked(event.to) && !isBooked(event.from) ? 'book' : null
    if (!kind) continue
    const period = periodKey(event.at, by)
    const row = rows.get(period) ?? { period, block: 0, book: 0, release: 0 }
    row[kind] += 1
    rows.set(period, row)
  }
  return [...rows.values()].sort((a, b) => a.period.localeCompare(b.period))
}

// Bookings in the calendar month of `now` against the admin's monthly target. ratio is null when the target is 0.
export function velocity(events: UnitEvent[], bookedStatuses: string[], velocityPerMonth: number, now: number): Velocity {
  const month = periodKey(now)
  const booked = movement(events, bookedStatuses, 0, Infinity).find(row => row.period === month)?.book ?? 0
  return { booked, target: velocityPerMonth, ratio: velocityPerMonth > 0 ? booked / velocityPerMonth : null }
}

export type PricingContext = { rates: Rates | null; types: VillaType[] }
// Grand total of one villa, or null when it cannot be priced.
export function grandTotalOf(unit: ReportUnit, { rates, types }: PricingContext): number | null {
  if (!rates) return null
  const type = types.find(item => item.id === unit.villaTypeId)
  return priceVilla(unitPricingInput(unit, type ? villaTypeDefaults(type) : undefined), rates)?.grandTotal ?? null
}

const NONE = ''
function group(units: ReportUnit[], keyOf: (unit: ReportUnit) => string, labelFor: (key: string) => string, ctx: PricingContext): ValueGroup[] {
  const rows = new Map<string, ValueGroup>()
  for (const unit of units) {
    const key = keyOf(unit)
    const row = rows.get(key) ?? { key, label: labelFor(key), count: 0, value: 0, unpriced: 0 }
    const total = grandTotalOf(unit, ctx)
    row.count += 1
    if (total === null) row.unpriced += 1
    else row.value += total
    rows.set(key, row)
  }
  return [...rows.values()].sort((a, b) => b.value - a.value || a.label.localeCompare(b.label))
}

// Unsold = status is one of the admin-chosen unsoldStatuses. noneLabel names the "no owner / no type" bucket.
export function unsoldValue(units: ReportUnit[], unsoldStatuses: string[], lists: Lists, ctx: PricingContext, noneLabel = '—'): { byOwner: ValueGroup[]; byType: ValueGroup[]; total: ValueGroup } {
  const open = new Set(unsoldStatuses.map(status => status.trim().toLowerCase()))
  const unsold = units.filter(unit => open.has(String(unit.status).trim().toLowerCase()))
  // A villa with no owner party counts under the first active owner party; the none bucket remains only when that list is empty.
  const defaultOwner = lists.ownerParties.find(item => item.active)?.id ?? NONE
  const owner = (key: string) => (key === NONE ? noneLabel : labelOf(lists.ownerParties, key))
  const type = (key: string) => (key === NONE ? noneLabel : ctx.types.find(item => item.id === key)?.label ?? key)
  return {
    byOwner: group(unsold, unit => unit.ownerParty || defaultOwner, owner, ctx),
    byType: group(unsold, unit => unit.villaTypeId ?? NONE, type, ctx),
    total: group(unsold, () => 'all', () => 'All', ctx)[0] ?? { key: 'all', label: 'All', count: 0, value: 0, unpriced: 0 },
  }
}

// Tags live in unit.custom.tags as list ids.
export const tagIds = (unit: { custom?: Record<string, unknown> }): string[] => (Array.isArray(unit.custom?.tags) ? (unit.custom.tags as unknown[]).filter((tag): tag is string => typeof tag === 'string') : [])
