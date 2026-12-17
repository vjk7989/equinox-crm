import { createSpec, isRecord } from './spec'
import { sanitizeSchedule, sanitizeTerms } from './paymentSchedule'
import type { Rates } from './pricing'

export type RatesDoc = { rates: Rates | null }

const MAX_ROWS = 500
const NUMBERS = ['baseRate', 'constructionRate', 'clubhouse', 'infraRate', 'bescomRate', 'gstConstruction', 'gstAdditional', 'legal', 'maintenanceRate', 'maintenanceMonths', 'corpusRate', 'gstMaintenance', 'fallbackFactor'] as const
const GST = ['gstConstruction', 'gstAdditional', 'gstMaintenance'] as const

const amount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0
const text = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''
const rows = (value: unknown): Record<string, unknown>[] | null => (Array.isArray(value) && value.length <= MAX_ROWS && value.every(isRecord) ? value : null)

// One bad figure would misprice every villa, so any invalid value drops the whole document (rates null).
export function sanitizeRates(raw: unknown): Rates | null {
  if (!isRecord(raw)) return null
  if (!NUMBERS.every(key => amount(raw[key])) || !Number.isInteger(raw.maintenanceMonths) || (raw.maintenanceMonths as number) < 1 || !GST.every(key => (raw[key] as number) < 1)) return null
  const far = rows(raw.far), sizes = rows(raw.sizes), plc = rows(raw.plc)
  if (!far || !sizes || !plc) return null
  if (!far.every(row => text(row.dimension) && text(row.facing) && amount(row.bua))) return null
  if (!sizes.every(row => text(row.dimension) && amount(row.plotArea))) return null
  if (!plc.every(row => text(row.type) && amount(row.rate))) return null
  // The schedule and terms are optional extras: a bad one is dropped (original text applies) instead of discarding every rate.
  const schedule = sanitizeSchedule(raw.schedule), terms = sanitizeTerms(raw.terms)
  return {
    ...(Object.fromEntries(NUMBERS.map(key => [key, raw[key]])) as Pick<Rates, (typeof NUMBERS)[number]>),
    far: far.map(row => ({ dimension: String(row.dimension).trim(), facing: String(row.facing).trim(), bua: row.bua as number })),
    sizes: sizes.map(row => ({ dimension: String(row.dimension).trim(), plotArea: row.plotArea as number })),
    plc: plc.map(row => ({ type: String(row.type).trim(), rate: row.rate as number })),
    ...(schedule ? { schedule } : {}),
    ...(terms ? { terms } : {}),
  }
}

const EMPTY: RatesDoc = { rates: null }

export const RATES_SPEC = createSpec<RatesDoc>({
  storageKey: 'sterlitee.rates',
  empty: EMPTY,
  fromRemote: raw => ({ rates: isRecord(raw) ? sanitizeRates(raw.rates) : null }),
  toRemote: doc => ({ version: 1, updatedAt: Date.now(), rates: doc.rates }),
})
