import { isRecord } from './spec'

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
