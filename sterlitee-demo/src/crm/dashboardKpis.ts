import { idsWhere, labelOf, type Lists } from '../../functions/src/crm/listsLib'
import { orderedTiles, type DashboardSettings, type KpiTile } from './dashboardSettings'

type Row = Record<string, any>
export type Kpi = { id: KpiTile; label: string; value: string | number; note: string }
export type StageCount = { id: string; label: string; count: number }
export type KpiResult = { kpis: Kpi[]; bookings: Row[]; stageCounts: StageCount[]; monthKeys: string[] }

const monthKeyOf = (now: Date, offset: number) => {
  const month = new Date(now.getFullYear(), now.getMonth() - offset, 1)
  return `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, '0')}`
}

// The month a stored date falls in, in India time, so a booking made late on the last evening is counted in the right month.
const istMonth = (value: unknown) => {
  const time = new Date(String(value)).getTime()
  return Number.isNaN(time) ? '' : new Date(time + 5.5 * 3600000).toISOString().slice(0, 7)
}

const crore = (value: number) => '₹' + (value / 1e7).toFixed(1) + ' Cr'

// A target of 0 means "no target" and leaves a tile's wording exactly as it was before targets existed.
const withTarget = (note: string, actual: number, goal: number, show: (value: number) => string) =>
  goal > 0 ? `${note} · ${Math.round((actual / goal) * 100)}% of ${show(goal)} target` : note

// Bookings are deals in a stage flagged as counting; "available" units are the statuses flagged available. Defaults match the old dashboard.
export function computeKpis(store: Record<string, Row[]>, lists: Lists, dashboard: DashboardSettings, now = new Date()): KpiResult {
  const leads = store.leads ?? []
  const deals = store.deals ?? []
  const units = store.inventory ?? []
  const countingStages = idsWhere(lists.dealStages, stage => stage.countsAsBooking)
  const bookings = deals.filter(deal => countingStages.includes(deal.stage))
  const revenue = bookings.reduce((sum, deal) => sum + deal.value, 0)
  const thisMonth = monthKeyOf(now, 0)
  const istNow = istMonth(now.toISOString())
  // Monthly targets compare with this month's bookings only; the tile values themselves stay all-time.
  const bookedThisMonth = bookings.filter(deal => istMonth(deal.created) === istNow)
  const revenueThisMonth = bookedThisMonth.reduce((sum, deal) => sum + deal.value, 0)
  const visitsMonth = (store.visits ?? []).filter(visit => String(visit.when).startsWith(thisMonth)).length
  const availableStatuses = idsWhere(lists.unitStatuses, status => status.available)
  const available = units.filter(unit => availableStatuses.includes(unit.status)).length

  const tiles: Record<KpiTile, { value: string | number; note: string }> = {
    totalLeads: { value: leads.length, note: 'in the CRM' },
    visitsMonth: { value: visitsMonth, note: withTarget('this month', visitsMonth, dashboard.targets.visits, String) },
    bookings: { value: bookings.length, note: withTarget('token paid and beyond', bookedThisMonth.length, dashboard.targets.bookings, String) },
    revenue: { value: crore(revenue), note: withTarget('across all projects', revenueThisMonth, dashboard.targets.revenue, crore) },
    inventoryAvailable: { value: available, note: `of ${units.length} units` },
  }
  const monthKeys = [5, 4, 3, 2, 1, 0].map(offset => monthKeyOf(now, offset))
  const stages = lists.dealStages.filter(stage => stage.active || deals.some(deal => deal.stage === stage.id))
  return {
    kpis: orderedTiles(dashboard).map(id => ({ id, label: dashboard.tiles[id].label, ...tiles[id] })),
    bookings,
    stageCounts: stages.map(stage => ({ id: stage.id, label: labelOf(lists.dealStages, stage.id), count: deals.filter(deal => deal.stage === stage.id).length })),
    monthKeys,
  }
}
