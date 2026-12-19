// Admin-defined villa types: areas, specs, floor-plan files and price-basis defaults. Pure and import-free so the settings page,
// the unit pricing and the cost sheet share one implementation. Stored in crm_settings.villaTypes; files live in Storage villa-types/<id>/.
export type FloorPlan = { label: string; path: string; kind: 'image' | 'pdf' }
export type VillaTypeSpec = { label: string; value: string }
export type VillaType = {
  id: string
  label: string
  config: string
  bua: number
  carpet: number
  plotArea?: number
  dimension?: string
  facing?: string
  specs: VillaTypeSpec[]
  floorPlans: FloorPlan[]
  priceBasis: { buaOverride?: number; baseRate?: number; constructionRate?: number }
  active: boolean
}
// Same field names as the pricing input so the caller can spread it over a unit's own values.
export type VillaTypeDefaults = { plotArea?: number; facing?: string; dimension?: string; buaOverride?: number; baseRate?: number; constructionRate?: number }

export const MAX_VILLA_TYPES = 50
export const MAX_PLANS = 20
export const MAX_SPECS = 60
export const DEFAULT_VILLA_TYPES: VillaType[] = []
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/

const isRow = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown, max = 120) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const positive = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined)

const planKind = (value: unknown, path: string): FloorPlan['kind'] => (value === 'pdf' || (value !== 'image' && /\.pdf$/i.test(path)) ? 'pdf' : 'image')

function sanitizeType(raw: unknown): VillaType | null {
  if (!isRow(raw)) return null
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  if (!ID.test(id)) return null
  const prefix = `villa-types/${id}/`
  const plans: FloorPlan[] = []
  for (const plan of Array.isArray(raw.floorPlans) ? raw.floorPlans : []) {
    if (!isRow(plan) || typeof plan.path !== 'string') continue
    const path = plan.path.trim()
    if (!path.startsWith(prefix) || path.length <= prefix.length || path.length > 300 || path.includes('..') || path.includes('%') || path.includes('\\') || path.slice(prefix.length).includes('/')) continue
    plans.push({ label: text(plan.label, 60) || 'Plan', path, kind: planKind(plan.kind, path) })
    if (plans.length >= MAX_PLANS) break
  }
  const specs = (Array.isArray(raw.specs) ? raw.specs : []).flatMap(spec => (isRow(spec) && text(spec.label, 60) ? [{ label: text(spec.label, 60), value: text(spec.value, 200) }] : [])).slice(0, MAX_SPECS)
  const basis = isRow(raw.priceBasis) ? raw.priceBasis : {}
  const priceBasis: VillaType['priceBasis'] = {}
  for (const key of ['buaOverride', 'baseRate', 'constructionRate'] as const) { const value = positive(basis[key]); if (value !== undefined) priceBasis[key] = value }
  const type: VillaType = { id, label: text(raw.label, 80) || id, config: text(raw.config, 40), bua: positive(raw.bua) ?? 0, carpet: positive(raw.carpet) ?? 0, specs, floorPlans: plans, priceBasis, active: raw.active !== false }
  const plotArea = positive(raw.plotArea), dimension = text(raw.dimension, 40), facing = text(raw.facing, 40)
  if (plotArea !== undefined) type.plotArea = plotArea
  if (dimension) type.dimension = dimension
  if (facing) type.facing = facing
  return type
}

export function sanitizeVillaTypes(raw: unknown): VillaType[] {
  if (!Array.isArray(raw)) return DEFAULT_VILLA_TYPES
  const seen = new Set<string>()
  const out: VillaType[] = []
  for (const item of raw) {
    const type = sanitizeType(item)
    if (!type || seen.has(type.id)) continue
    seen.add(type.id)
    out.push(type)
    if (out.length >= MAX_VILLA_TYPES) break
  }
  return out
}

// What a type contributes to pricing: its own bua unless the price basis overrides it, plus optional rate overrides.
export function villaTypeDefaults(type: VillaType | null | undefined): VillaTypeDefaults {
  if (!type) return {}
  const out: VillaTypeDefaults = {}
  const basis = isRow(type.priceBasis) ? type.priceBasis : {}
  const plotArea = positive(type.plotArea), buaOverride = positive(basis.buaOverride) ?? positive(type.bua)
  const baseRate = positive(basis.baseRate), constructionRate = positive(basis.constructionRate)
  if (plotArea !== undefined) out.plotArea = plotArea
  if (type.facing) out.facing = type.facing
  if (type.dimension) out.dimension = type.dimension
  if (buaOverride !== undefined) out.buaOverride = buaOverride
  if (baseRate !== undefined) out.baseRate = baseRate
  if (constructionRate !== undefined) out.constructionRate = constructionRate
  return out
}

// One draft type per rate-card FAR row; the admin reviews and saves them.
export function typesFromFar(rates: { far?: { dimension: string; facing: string; bua: number }[]; sizes?: { dimension: string; plotArea: number }[] } | null | undefined): VillaType[] {
  const far = rates?.far
  if (!Array.isArray(far)) return []
  const sizes = Array.isArray(rates?.sizes) ? rates.sizes : []
  const drafts: unknown[] = []
  const used = new Set<string>()
  far.forEach((row, index) => {
    if (!isRow(row)) return
    const dimension = text(row.dimension, 40), facing = text(row.facing, 40)
    const name = [dimension, facing].filter(Boolean).join(' ') || `Type ${index + 1}`
    const base = name.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36) || 'type'
    let id = base, n = 2
    while (used.has(id)) id = `${base.slice(0, 34)}-${n++}`
    used.add(id)
    const size = sizes.find(item => isRow(item) && item.dimension === dimension)
    drafts.push({ id, label: name, config: '', bua: row.bua, carpet: 0, dimension, facing, plotArea: size?.plotArea, specs: [], floorPlans: [], priceBasis: {}, active: true })
  })
  return sanitizeVillaTypes(drafts)
}
