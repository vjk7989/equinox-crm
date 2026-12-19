import type { PricingInput, RateOverride, TypeDefaults } from './pricingLib'

// The pricing-relevant slice of a unit; Unit satisfies it, and the optional fields are the admin-set villa overrides.
export type UnitPricingSource = {
  plotArea: number
  facing: string
  dimension?: string
  buaOverride?: number
  plc?: string
  plot1?: string
  baseRateOverride?: RateOverride
  constructionRateOverride?: RateOverride
  premiumIds?: string[]
  chargeIds?: string[]
}

// Pick lists are read the same way on both sides (the inventory records layer uses this): strings only, trimmed, no blanks, no repeats, first 50.
export const MAX_IDS = 50
const MAX_ID_LENGTH = 120
export function cleanIds(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const ids = value.filter((item): item is string => typeof item === 'string').map(item => item.trim().slice(0, MAX_ID_LENGTH)).filter(Boolean)
  return [...new Set(ids)].slice(0, MAX_IDS)
}

const DECIMAL = /^\s*[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?\s*$/i
// A number or a numeric string; anything else (arrays, booleans, null, blanks, objects) is NaN, i.e. missing.
export const toNumber = (value: unknown): number => {
  if (typeof value === 'number') return value
  // Plain decimal text only: '0x10' and '0b1' are not numbers here, '1e3' is.
  return typeof value === 'string' && DECIMAL.test(value) ? Number(value) : Number.NaN
}

// typeDefaults come from the villa type (villaTypeDefaults in villaTypesLib); the villa's own overrides still win.
export const unitPricingInput = (unit: UnitPricingSource, typeDefaults?: TypeDefaults): PricingInput => ({
  plotArea: toNumber(unit.plotArea),
  facing: unit.facing,
  dimension: unit.dimension,
  buaOverride: unit.buaOverride,
  plc: unit.plc,
  plot1: unit.plot1,
  ...(unit.baseRateOverride ? { baseRateOverride: unit.baseRateOverride } : {}),
  ...(unit.constructionRateOverride ? { constructionRateOverride: unit.constructionRateOverride } : {}),
  ...(cleanIds(unit.premiumIds) ? { premiumIds: cleanIds(unit.premiumIds) } : {}),
  ...(cleanIds(unit.chargeIds) ? { chargeIds: cleanIds(unit.chargeIds) } : {}),
  ...(typeDefaults ? { typeDefaults } : {}),
})

// A stored unit document is untrusted: wrong types are dropped here, the engine validates the numbers.
const asText = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined)
export const unitPricingSourceOf = (data: Record<string, unknown>): UnitPricingSource => ({
  plotArea: toNumber(data.plotArea),
  facing: asText(data.facing) ?? '',
  dimension: asText(data.dimension),
  buaOverride: typeof data.buaOverride === 'number' ? data.buaOverride : undefined,
  plc: asText(data.plc),
  plot1: asText(data.plot1),
  baseRateOverride: data.baseRateOverride as RateOverride | undefined,
  constructionRateOverride: data.constructionRateOverride as RateOverride | undefined,
  premiumIds: data.premiumIds as string[] | undefined,
  chargeIds: data.chargeIds as string[] | undefined,
})
