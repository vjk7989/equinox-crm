import type { Rates } from './pricingLib'
import { cleanIds, toNumber } from './unitPricingInput'

// Price history: one entry per changed price figure, kept so "what did this villa cost on that date" can be answered.
export type PriceScope = 'project' | 'villa' | 'type'
export type HistoryValue = number | string | boolean | null | HistoryValue[] | { [key: string]: HistoryValue }
export type PriceChange = { field: string; from: HistoryValue; to: HistoryValue }
export type PriceHistoryEntry = { scope: PriceScope; subjectId: string; field: string; from: HistoryValue; to: HistoryValue; effectiveFrom: number; by: string; reason: string; at: number }

// The project's rates document is one subject.
export const RATES_SUBJECT = 'rates'
const RATE_FIELDS = ['baseRate', 'constructionRate', 'clubhouse', 'infraRate', 'bescomRate', 'gstConstruction', 'gstAdditional', 'legal', 'maintenanceRate', 'maintenanceMonths', 'corpusRate', 'gstMaintenance', 'fallbackFactor'] as const
export const UNIT_PRICE_FIELDS = ['plotArea', 'buaOverride', 'plc', 'villaTypeId', 'baseRateOverride', 'constructionRateOverride', 'premiumIds', 'chargeIds'] as const

// Key order does not matter: {basis, value} and {value, basis} are the same override.
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (typeof value === 'object' && value !== null) return `{${Object.entries(value as Record<string, unknown>).filter(([, item]) => item !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`
  return JSON.stringify(value) ?? 'null'
}
const same = (a: unknown, b: unknown) => canonical(a) === canonical(b)
const clean = (value: unknown): HistoryValue => {
  if (value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0)) return null
  if (Array.isArray(value)) return value.map(clean)
  if (typeof value === 'object') return Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([, item]) => item !== undefined).map(([key, item]) => [key, clean(item)]))
  return typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean' ? value : null
}

function lineValue(line: { amount: number; basis: string; taxable: boolean; gstRate?: number }): HistoryValue {
  return clean({ amount: line.amount, basis: line.basis, taxable: line.taxable, gstRate: line.gstRate })
}

// Price figures that differ between two rate cards. A missing side (first save, invalid document) gives no history.
export function diffRates(before: Rates | null | undefined, after: Rates | null | undefined): PriceChange[] {
  if (!before || !after) return []
  const out: PriceChange[] = []
  const push = (field: string, from: unknown, to: unknown) => { if (!same(from, to)) out.push({ field, from: clean(from), to: clean(to) }) }
  for (const key of RATE_FIELDS) push(key, before[key], after[key])
  // Pricing uses the first row that matches a key, so a repeated key counts once, as its first row.
  const firstByKey = <TItem,>(items: TItem[] | undefined, key: (item: TItem) => string, value: (item: TItem) => HistoryValue) => {
    const rows = new Map<string, HistoryValue>()
    for (const item of items ?? []) if (!rows.has(key(item))) rows.set(key(item), value(item))
    return rows
  }
  const compare = <TItem,>(oldItems: TItem[] | undefined, newItems: TItem[] | undefined, key: (item: TItem) => string, value: (item: TItem) => HistoryValue, prefix: string) => {
    const was = firstByKey(oldItems, key, value)
    const now = firstByKey(newItems, key, value)
    for (const name of new Set([...was.keys(), ...now.keys()])) push(`${prefix}:${name}`, was.get(name) ?? null, now.get(name) ?? null)
  }
  compare(before.plc, after.plc, item => item.type.trim().toLowerCase(), item => item.rate, 'plc')
  compare(before.far, after.far, item => `${item.dimension} ${item.facing}`, item => item.bua, 'far')
  compare(before.premiums, after.premiums, item => item.id, lineValue, 'premium')
  compare(before.charges, after.charges, item => item.id, lineValue, 'charge')
  return out
}

// Fields are read the way pricing and the records layer read them: pick lists through cleanIds (as sets), plot area through toNumber.
const norm = (field: string, value: unknown): HistoryValue => {
  if (field === 'buaOverride' && value === 0) return null
  if (field === 'premiumIds' || field === 'chargeIds') return clean(cleanIds(value))
  if (field === 'plotArea') { const number = toNumber(value); return Number.isNaN(number) ? clean(value) : number }
  return clean(value)
}
const sorted = (value: HistoryValue): HistoryValue => (Array.isArray(value) ? [...value].sort() : value)

// Pricing fields of a villa that differ. A created or deleted villa gives no history.
export function diffUnit(before: Record<string, unknown> | null | undefined, after: Record<string, unknown> | null | undefined): PriceChange[] {
  if (!before || !after) return []
  const out: PriceChange[] = []
  for (const field of UNIT_PRICE_FIELDS) {
    const from = norm(field, before[field]), to = norm(field, after[field])
    if (!same(sorted(from), sorted(to))) out.push({ field, from, to })
  }
  return out
}

export function toEntries(changes: PriceChange[], meta: { scope: PriceScope; subjectId: string; by: string; reason: string; at: number; effectiveFrom?: number }): PriceHistoryEntry[] {
  return changes.map(change => ({ ...change, scope: meta.scope, subjectId: meta.subjectId, by: meta.by, reason: meta.reason, at: meta.at, effectiveFrom: meta.effectiveFrom ?? meta.at }))
}

// A change cannot start before it was saved. Dates stored by the Rates page before it used IST are exactly UTC midnight; they mean IST midnight.
const IST_OFFSET = 5.5 * 3600 * 1000
const DAY = 24 * 3600 * 1000
const startOf = (entry: PriceHistoryEntry) => Math.max(entry.effectiveFrom % DAY === 0 ? entry.effectiveFrom - IST_OFFSET : entry.effectiveFrom, entry.at)

// The value of one field in force on `date` (ms): among the changes that had started by then, the one saved last wins (a later save
// supersedes an earlier one); before any has started it is what the first-saved change replaced.
// undefined when nothing was ever recorded; the caller then uses the current value.
export function priceOnDate(entries: PriceHistoryEntry[], subjectId: string, field: string, date: number): HistoryValue | undefined {
  const own = entries.filter(entry => entry.subjectId === subjectId && entry.field === field)
  if (!own.length) return undefined
  const started = own.filter(entry => startOf(entry) <= date).sort((a, b) => a.at - b.at || a.effectiveFrom - b.effectiveFrom)
  if (started.length) return started[started.length - 1].to
  return [...own].sort((a, b) => a.at - b.at || startOf(a) - startOf(b))[0].from
}

const clip = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
export const historyActor = (value: unknown) => clip(value, 120).toLowerCase()
export const historyReason = (value: unknown) => clip(value, 300)
