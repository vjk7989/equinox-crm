import { profitability, type AllocationBasis, type ProfitResult, type RevenueBasis, type VillaInput, type ProjectCost, type Rollup } from '../../functions/src/crm/profitLib'
import type { VillaType } from '../../functions/src/crm/villaTypesLib'
import { useCollection, type Row } from '../crm/receivablesClient'

export { useCollection, type Row } from '../crm/receivablesClient'
export type { ProfitResult, Rollup } from '../../functions/src/crm/profitLib'

const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
const text = (value: unknown) => (typeof value === 'string' ? value : '')

export type ProfitSettings = { revenueBasis: RevenueBasis; costAlloc: AllocationBasis }
export const REVENUE_LABEL: Record<RevenueBasis, string> = { agreement: 'Agreement value', receipts: 'Receipts less refunds' }
export const ALLOCATION_LABEL: Record<AllocationBasis, string> = {
  bua: 'Built-up area (shared project bills are split by each villa\'s area)',
  equal: 'Equal share per villa',
  saleValue: 'Sale value (split by each villa\'s agreed value)',
  none: 'Not allocated (shared project bills stay at project level)',
}

const SKIPPED_BILL = ['cancelled', 'rejected', 'pending-approval']
const billCost = (bill: Row) => (bill.taxablePaise !== undefined ? num(bill.taxablePaise) : num(bill.totalPaise))

export type ProfitInputs = { bookings: Row[]; units: Row[]; receipts: Row[]; refunds: Row[]; bills: Row[]; commissions: Row[]; villaTypes: VillaType[] }

function sumBy(rows: Row[], keyOf: (row: Row) => string, amount: (row: Row) => number) {
  const totals = new Map<string, number>()
  for (const row of rows) {
    const key = keyOf(row)
    if (key) totals.set(key, (totals.get(key) ?? 0) + amount(row))
  }
  return totals
}

/** One villa per confirmed booking. Shared costs are bills tagged to a project but not to a unit. */
export function buildInputs(input: ProfitInputs): { villas: VillaInput[]; projectCosts: ProjectCost[] } {
  const unitOf = new Map(input.units.map(unit => [unit.id, unit]))
  const typeOf = new Map(input.villaTypes.map(type => [type.id, type]))
  const receipts = sumBy(input.receipts.filter(row => row.status === 'active' && !row.reversalOf && row.archived !== true), row => text(row.bookingId), row => num(row.amountPaise))
  const refunds = sumBy(input.refunds.filter(row => row.status === 'paid' && row.archived !== true), row => text(row.bookingId), row => num(row.amountPaise))
  const live = input.bills.filter(bill => bill.archived !== true && !SKIPPED_BILL.includes(text(bill.status)))
  const direct = sumBy(live.filter(bill => text(bill.unitId)), bill => text(bill.unitId), billCost)
  const commissions = sumBy(input.commissions.filter(row => row.archived !== true && row.status !== 'reversed' && row.kind !== 'clawback'), row => text(row.bookingId), row => num(row.accruedPaise))
  const shared = sumBy(live.filter(bill => !text(bill.unitId) && text(bill.projectId)), bill => text(bill.projectId), billCost)

  const villas: VillaInput[] = []
  for (const booking of input.bookings) {
    const unitId = text(booking.unitId)
    if (booking.status !== 'confirmed' || !unitId) continue
    const unit = unitOf.get(unitId)
    const type = typeOf.get(text(unit?.villaTypeId))
    villas.push({
      unitId, projectId: text(booking.projectId), entityId: text(booking.entityId), villaType: type?.label ?? (text(unit?.villaTypeId) || 'No type'),
      buaSqft: num(unit?.buaOverride) || num(type?.priceBasis.buaOverride) || num(type?.bua), saleValuePaise: num(booking.agreedValuePaise), agreementValuePaise: num(booking.agreedValuePaise),
      receiptsPaise: receipts.get(booking.id) ?? 0, refundsPaise: refunds.get(booking.id) ?? 0, directBillsPaise: direct.get(unitId) ?? 0, commissionsPaise: commissions.get(booking.id) ?? 0,
    })
  }
  return { villas, projectCosts: [...shared].map(([projectId, sharedBillsPaise]) => ({ projectId, sharedBillsPaise })) }
}

export function computeProfit(input: ProfitInputs, settings: ProfitSettings): { result: ProfitResult; villas: VillaInput[] } {
  const built = buildInputs(input)
  return { villas: built.villas, result: profitability({ ...built, revenueBasis: settings.revenueBasis, allocation: settings.costAlloc }) }
}

export const hasProfitData = (result: ProfitResult) => result.villas.length > 0 || result.unallocated.length > 0

export type Level = 'project' | 'villaType' | 'entity'
export const LEVELS: { id: Level; label: string }[] = [{ id: 'project', label: 'By project' }, { id: 'villaType', label: 'By villa type' }, { id: 'entity', label: 'By entity' }]
export const rollupsOf = (result: ProfitResult, level: Level): Rollup[] => (level === 'project' ? result.byProject : level === 'villaType' ? result.byVillaType : result.byEntity)

/** Says how a project's shared bills were actually split, including the fall back to equal when the basis has no usable numbers. */
export function allocationNote(basis: AllocationBasis, projectVillas: VillaInput[], sharedPaise: number): string {
  if (sharedPaise <= 0) return 'No shared bills in this project.'
  if (basis === 'none') return ALLOCATION_LABEL.none
  if (!projectVillas.length) return 'No booked villas yet, so the shared bills are unallocated.'
  const weights = projectVillas.map(villa => (basis === 'bua' ? villa.buaSqft : basis === 'saleValue' ? villa.saleValuePaise : 1))
  if (basis !== 'equal' && weights.every(weight => !(weight > 0))) return `${ALLOCATION_LABEL[basis].split(' (')[0]} is missing for these villas, so shared bills were split equally.`
  return ALLOCATION_LABEL[basis]
}

export const nameOf = (id: string, items: { id: string; label?: string; name?: string }[]) => { const hit = items.find(item => item.id === id); return hit?.label || hit?.name || id || 'Not set' }

/** Live inputs from collections finance roles can read. */
export function useProfitData() {
  const bookings = useCollection('crm_bookings', 'all', () => [])
  const units = useCollection('crm_units', 'all', () => [])
  const receipts = useCollection('crm_receipts', 'all', () => [])
  const refunds = useCollection('crm_refunds', 'all', () => [])
  const bills = useCollection('crm_bills', 'all', () => [])
  const commissions = useCollection('crm_commissions', 'all', () => [])
  const all = [bookings, units, receipts, refunds, bills, commissions]
  return {
    rows: { bookings: bookings.rows, units: units.rows, receipts: receipts.rows, refunds: refunds.rows, bills: bills.rows, commissions: commissions.rows },
    loading: all.some(live => live.loading), failed: all.some(live => live.failed), retry: () => all.forEach(live => live.retry()),
  }
}
