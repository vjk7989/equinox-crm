export type MapUnit = { id: string; unitNo: string; status: string }
export type MapStatus = { id: string; label: string; color?: string }
export type MapTile = { id: string; label: string; status: string; fill: string; x: number; y: number; width: number; height: number }

export const TILE_WIDTH = 64
export const TILE_HEIGHT = 48
export const TILE_GAP = 8
export const MAP_COLUMNS = 8

// Built-in statuses keep the colours of the inventory pills; admin-chosen colour names map to a fixed palette.
const BUILT_IN: Record<string, string> = { Available: '#2e9f5b', Hold: '#d9a21b', Booked: '#d9534f', Sold: '#7a8594', 'Not released': '#9aa3af' }
const PALETTE: Record<string, string> = { blue: '#3b82f6', purple: '#8b5cf6', orange: '#f97316', turquoise: '#14b8a6', yellow: '#d9a21b', green: '#2e9f5b', red: '#d9534f', pink: '#ec4899', gray: '#7a8594' }
const FALLBACK = '#9aa3af'

export const statusFill = (status: string, statuses: MapStatus[]): string => {
  const color = statuses.find(item => item.id === status)?.color
  return (color && PALETTE[color]) || BUILT_IN[status] || FALLBACK
}

// A clubbed villa ("51 & 52") sorts by its first number, like the inventory list does.
const firstNumber = (unitNo: string) => parseInt(unitNo, 10) || 0

export function layoutTiles(units: MapUnit[], statuses: MapStatus[], columns = MAP_COLUMNS): MapTile[] {
  return [...units]
    .sort((a, b) => firstNumber(a.unitNo) - firstNumber(b.unitNo) || a.unitNo.localeCompare(b.unitNo))
    .map((unit, index) => ({
      id: unit.id,
      label: unit.unitNo.replace(/\s*&\s*/, '/'),
      status: unit.status,
      fill: statusFill(unit.status, statuses),
      x: (index % columns) * (TILE_WIDTH + TILE_GAP) + TILE_GAP,
      y: Math.floor(index / columns) * (TILE_HEIGHT + TILE_GAP) + TILE_GAP,
      width: TILE_WIDTH,
      height: TILE_HEIGHT,
    }))
}

export const mapSize = (count: number, columns = MAP_COLUMNS) => ({
  width: Math.min(Math.max(count, 1), columns) * (TILE_WIDTH + TILE_GAP) + TILE_GAP,
  height: Math.max(Math.ceil(count / columns), 1) * (TILE_HEIGHT + TILE_GAP) + TILE_GAP,
})

export const isPlaceholder = (record: unknown): boolean => {
  const value = (record as { placeholder?: unknown } | null)?.placeholder
  return value === 1 || value === true
}
