// Dashboard settings and KPI maths, shared by the app (src/crm/dashboardSettings.ts and dashboardKpis.ts re-export this) and the summary function.
import { idsWhere, labelOf, type Lists } from './listsLib'
import { isArchivedLead } from '../archived'

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

export const KPI_TILES = ['totalLeads', 'visitsMonth', 'bookings', 'revenue', 'inventoryAvailable'] as const
export type KpiTile = (typeof KPI_TILES)[number]
export type TileSetting = { label: string; visible: boolean; order: number }
// 0 switches a target off.
export type DashboardTargets = { bookings: number; revenue: number; visits: number }
export type DashboardSettings = { tiles: Record<KpiTile, TileSetting>; targets: DashboardTargets }

export const DEFAULT_TILE_LABELS: Record<KpiTile, string> = {
  totalLeads: 'Total Leads', visitsMonth: 'Site Visits (this month)', bookings: 'Bookings', revenue: 'Revenue Booked', inventoryAvailable: 'Inventory Available',
}

export const DEFAULT_DASHBOARD: DashboardSettings = {
  tiles: Object.fromEntries(KPI_TILES.map((id, order) => [id, { label: DEFAULT_TILE_LABELS[id], visible: true, order }])) as Record<KpiTile, TileSetting>,
  targets: { bookings: 0, revenue: 0, visits: 0 },
}

const target = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1e12 ? value : 0)

export function sanitizeDashboard(raw: unknown): DashboardSettings {
  const source = isRecord(raw) ? raw : {}
  const given = isRecord(source.tiles) ? source.tiles : {}
  const tiles = {} as Record<KpiTile, TileSetting>
  for (const id of KPI_TILES) {
    const base = DEFAULT_DASHBOARD.tiles[id]
    const item = isRecord(given[id]) ? (given[id] as Record<string, unknown>) : {}
    const label = typeof item.label === 'string' ? item.label.trim().slice(0, 40) : ''
    tiles[id] = { label: label || base.label, visible: typeof item.visible === 'boolean' ? item.visible : true, order: typeof item.order === 'number' && Number.isFinite(item.order) ? item.order : base.order }
  }
  const targets = isRecord(source.targets) ? source.targets : {}
  return { tiles, targets: { bookings: target(targets.bookings), revenue: target(targets.revenue), visits: target(targets.visits) } }
}

// Visible tiles in the admin's order; ties keep the built-in order.
export const orderedTiles = (settings: DashboardSettings): KpiTile[] =>
  KPI_TILES.filter(id => settings.tiles[id].visible).sort((a, b) => settings.tiles[a].order - settings.tiles[b].order || KPI_TILES.indexOf(a) - KPI_TILES.indexOf(b))


type Row = Record<string, any>
export type Kpi = { id: KpiTile; label: string; value: string | number; note: string }
export type StageCount = { id: string; label: string; count: number }
export type KpiResult = { kpis: Kpi[]; bookings: Row[]; stageCounts: StageCount[]; monthKeys: string[] }

const IST_MS = 5.5 * 3600000

// Without a zone the month is the device's own (the app); 'Asia/Kolkata' gives India's calendar on a UTC server.
const monthKeyOf = (now: Date, offset: number, zone?: 'Asia/Kolkata') => {
  const base = zone ? new Date(now.getTime() + IST_MS) : now
  const [year, month] = zone ? [base.getUTCFullYear(), base.getUTCMonth()] : [base.getFullYear(), base.getMonth()]
  const target = new Date(Date.UTC(year, month - offset, 1))
  return `${target.getUTCFullYear()}-${String(target.getUTCMonth() + 1).padStart(2, '0')}`
}

// The month a stored date falls in, in India time, so a booking made late on the last evening is counted in the right month.
const istMonth = (value: unknown) => {
  const time = new Date(String(value)).getTime()
  return Number.isNaN(time) ? '' : new Date(time + 5.5 * 3600000).toISOString().slice(0, 7)
}

// A deal saved without a usable value counts as 0, never NaN.
const valueOf = (deal: Row) => (typeof deal.value === 'number' && Number.isFinite(deal.value) ? deal.value : 0)

const crore = (value: number) => '₹' + (value / 1e7).toFixed(1) + ' Cr'

// A target of 0 means "no target" and leaves a tile's wording exactly as it was before targets existed.
const withTarget = (note: string, actual: number, goal: number, show: (value: number) => string) =>
  goal > 0 ? `${note} · ${Math.round((actual / goal) * 100)}% of ${show(goal)} target` : note

// Bookings are deals in a stage flagged as counting; "available" units are the statuses flagged available. Defaults match the old dashboard.
export function computeKpis(store: Record<string, Row[]>, lists: Lists, dashboard: DashboardSettings, now = new Date(), zone?: 'Asia/Kolkata', isFinalLead?: (lead: Row) => boolean): KpiResult {
  const leads = store.leads ?? []
  const allDeals = store.deals ?? []
  const units = store.inventory ?? []
  const countingStages = idsWhere(lists.dealStages, stage => stage.countsAsBooking)
  // Placeholder, unverified and archived deals never count as bookings or revenue; the tile notes say how many were left out.
  const unverifiedDeal = (deal: Row) => deal.needsVerification === true || deal.placeholder === true || deal.archived === true
  const unverified = allDeals.filter(deal => countingStages.includes(deal.stage) && unverifiedDeal(deal)).length
  // The funnel leaves them out as well, so a placeholder or archived deal never shows in any row.
  const deals = allDeals.filter(deal => !unverifiedDeal(deal))
  const bookings = deals.filter(deal => countingStages.includes(deal.stage))
  const leftOut = (note: string) => (unverified > 0 ? `${note} · ${unverified} unverified not counted` : note)
  const revenue = bookings.reduce((sum, deal) => sum + valueOf(deal), 0)
  const thisMonth = monthKeyOf(now, 0, zone)
  const istNow = istMonth(now.toISOString())
  // Monthly targets compare with this month's bookings only; the tile values themselves stay all-time.
  const bookedThisMonth = bookings.filter(deal => istMonth(deal.created) === istNow)
  const revenueThisMonth = bookedThisMonth.reduce((sum, deal) => sum + valueOf(deal), 0)
  const visitsMonth = (store.visits ?? []).filter(visit => String(visit.when).startsWith(thisMonth)).length
  const availableStatuses = idsWhere(lists.unitStatuses, status => status.available)
  const available = units.filter(unit => availableStatuses.includes(unit.status)).length

  const tiles: Record<KpiTile, { value: string | number; note: string }> = {
    totalLeads: { value: leads.length, note: 'in the CRM' },
    visitsMonth: { value: visitsMonth, note: withTarget('this month', visitsMonth, dashboard.targets.visits, String) },
    bookings: { value: bookings.length, note: leftOut(withTarget('token paid and beyond', bookedThisMonth.length, dashboard.targets.bookings, String)) },
    revenue: { value: crore(revenue), note: leftOut(withTarget('across all projects', revenueThisMonth, dashboard.targets.revenue, crore)) },
    inventoryAvailable: { value: available, note: `of ${units.length} units` },
  }
  // The Site Visit row counts leads with a completed visit (archived leads are not in the store), plus the leads of deals sitting at that stage, each lead once.
  const doneStates = idsWhere(lists.visitStatuses, status => status.state === 'done')
  const liveLeadIds = new Set(leads.map(lead => lead.id))
  const siteVisitLeads = (store.visits ?? []).flatMap((visit, index) => (doneStates.includes(visit.status) && (!visit.leadId || liveLeadIds.has(visit.leadId)) ? [visit.leadId || `visit#${visit.id ?? index}`] : []))
  const atSiteVisit = new Set([...siteVisitLeads, ...deals.filter(deal => deal.stage === 'Site Visit').map(deal => deal.leadId || `deal#${deal.id}`)])
  // With isFinalLead, the Enquiry row is every open lead with no completed visit and no deal, plus the leads of deals at Enquiry, each lead once.
  const dealLeadIds = new Set(deals.map(deal => deal.leadId).filter(Boolean))
  const atEnquiry = new Set([
    ...deals.filter(deal => deal.stage === 'Enquiry' && !siteVisitLeads.includes(deal.leadId)).map(deal => deal.leadId || `deal#${deal.id}`),
    ...(isFinalLead ? leads.filter(lead => !isFinalLead(lead) && !isArchivedLead(lead) && !siteVisitLeads.includes(lead.id) && !dealLeadIds.has(lead.id)).map(lead => lead.id) : []),
  ])
  const stageCount = (id: string) => (id === 'Site Visit' ? atSiteVisit.size : id === 'Enquiry' && isFinalLead ? atEnquiry.size : deals.filter(deal => deal.stage === id).length)
  const monthKeys = [5, 4, 3, 2, 1, 0].map(offset => monthKeyOf(now, offset, zone))
  const stages = lists.dealStages.filter(stage => stage.active || deals.some(deal => deal.stage === stage.id))
  return {
    kpis: orderedTiles(dashboard).map(id => ({ id, label: dashboard.tiles[id].label, ...tiles[id] })),
    bookings,
    stageCounts: stages.map(stage => ({ id: stage.id, label: labelOf(lists.dealStages, stage.id), count: stageCount(stage.id) })),
    monthKeys,
  }
}
