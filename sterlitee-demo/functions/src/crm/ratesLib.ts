import { sanitizeSchedule, sanitizeTerms } from './paymentLib'
import { LABEL_KEYS, type CostSheetTemplate, type LabelKey, type PriceLine, type Rates, type RatesChange } from './pricingLib'

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

const MAX_ROWS = 500
const NUMBERS = ['baseRate', 'constructionRate', 'clubhouse', 'infraRate', 'bescomRate', 'gstConstruction', 'gstAdditional', 'legal', 'maintenanceRate', 'maintenanceMonths', 'corpusRate', 'gstMaintenance', 'fallbackFactor'] as const
const GST = ['gstConstruction', 'gstAdditional', 'gstMaintenance'] as const

const amount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0
const text = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''
const rows = (value: unknown): Record<string, unknown>[] | null => (Array.isArray(value) && value.length <= MAX_ROWS && value.every(isRecord) ? value : null)

const MAX_LINES = 50
const BASES = ['plot-sqft', 'bua-sqft', 'fixed']
const clip = (value: unknown, max: number): string => (typeof value === 'string' ? value.trim().slice(0, max) : '')

// Premiums and charges: one bad line drops the whole list (a half list would misprice), never the rates.
function sanitizeLines(raw: unknown): PriceLine[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_LINES) return null
  const lines: PriceLine[] = []
  for (const item of raw) {
    if (!isRecord(item)) return null
    const id = clip(item.id, 40), label = clip(item.label, 80)
    const gst = item.gstRate
    if (!id || !label || !BASES.includes(item.basis as string) || !amount(item.amount) || typeof item.taxable !== 'boolean') return null
    if (gst !== undefined && !(amount(gst) && gst < 1)) return null
    if (item.appliesToAll !== undefined && typeof item.appliesToAll !== 'boolean') return null
    if (lines.some(line => line.id === id)) return null
    lines.push({ id, label, basis: item.basis as PriceLine['basis'], amount: item.amount, taxable: item.taxable, ...(gst !== undefined ? { gstRate: gst as number } : {}), ...(item.appliesToAll ? { appliesToAll: true } : {}) })
  }
  return lines
}

// Unknown keys and blank texts are dropped one by one.
function sanitizeLabels(raw: unknown): Rates['labels'] | null {
  if (!isRecord(raw)) return null
  const out: Partial<Record<LabelKey, string>> = {}
  for (const key of LABEL_KEYS) {
    const value = clip(raw[key], 120)
    if (value) out[key] = value
  }
  return Object.keys(out).length ? out : null
}

function sanitizeTemplate(raw: unknown): CostSheetTemplate | null {
  if (!isRecord(raw)) return null
  const out: CostSheetTemplate = {}
  const title = clip(raw.title, 120), footer = clip(raw.footer, 600), days = raw.validityDays
  if (title) out.title = title
  if (footer) out.footer = footer
  if (typeof days === 'number' && Number.isInteger(days) && days >= 1 && days <= 3650) out.validityDays = days
  return Object.keys(out).length ? out : null
}

function sanitizeChange(raw: unknown): RatesChange | null {
  if (!isRecord(raw) || typeof raw.at !== 'number' || !Number.isFinite(raw.at)) return null
  const by = clip(raw.by, 120), reason = clip(raw.reason, 300)
  const from = raw.effectiveFrom
  if (!by && !reason) return null
  return { by, reason, at: raw.at, ...(typeof from === 'number' && Number.isFinite(from) ? { effectiveFrom: from } : {}) }
}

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
  const premiums = sanitizeLines(raw.premiums), charges = sanitizeLines(raw.charges), labels = sanitizeLabels(raw.labels), costSheetTemplate = sanitizeTemplate(raw.costSheetTemplate), lastChange = sanitizeChange(raw.lastChange)
  return {
    ...(Object.fromEntries(NUMBERS.map(key => [key, raw[key]])) as Pick<Rates, (typeof NUMBERS)[number]>),
    far: far.map(row => ({ dimension: String(row.dimension).trim(), facing: String(row.facing).trim(), bua: row.bua as number })),
    sizes: sizes.map(row => ({ dimension: String(row.dimension).trim(), plotArea: row.plotArea as number })),
    plc: plc.map(row => ({ type: String(row.type).trim(), rate: row.rate as number })),
    ...(schedule ? { schedule } : {}),
    ...(terms ? { terms } : {}),
    ...(premiums?.length ? { premiums } : {}),
    ...(charges?.length ? { charges } : {}),
    ...(labels ? { labels } : {}),
    ...(costSheetTemplate ? { costSheetTemplate } : {}),
    ...(lastChange ? { lastChange } : {}),
  }
}

