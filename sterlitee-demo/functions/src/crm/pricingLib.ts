// Villa cost sheet engine, ported from the Regal Park cost-sheet workbook. Pure: rates come from the caller.
import { DEFAULT_SCHEDULE, DEFAULT_TERMS, fillLabel, percentText, renderTerms, type PaymentScheduleSettings } from './paymentLib'
export type FarRow = { dimension: string; facing: string; bua: number }
// A premium goes into villa pricing (A), a charge into additional charges (B). 'fixed' is a flat amount.
export type PriceLine = { id: string; label: string; basis: 'plot-sqft' | 'bua-sqft' | 'fixed'; amount: number; taxable: boolean; gstRate?: number; appliesToAll?: boolean }
export type CostSheetTemplate = { title?: string; footer?: string; validityDays?: number }
// effectiveFrom (ms) is when the new prices start to apply; missing means when they were saved.
export type RatesChange = { by: string; reason: string; at: number; effectiveFrom?: number }
export type RateOverride = { basis: 'sqft' | 'fixed'; value: number }
// What a villa type supplies when the villa has no override of its own; rates are ₹ per sq ft.
export type TypeDefaults = { buaOverride?: number; dimension?: string; baseRate?: number; constructionRate?: number }

// Default text of every cost-sheet row and of the Rates page fields; rates.labels overrides any of them.
export const DEFAULT_LABELS = {
  dimension: 'Villa dimension',
  plotArea: 'Villa area (sq ft)',
  facing: 'Facing',
  bua: 'Built-up area (sq ft)',
  baseSalePrice: 'Base sale price',
  plc: 'Preferred Location Charges (PLC)',
  villaPricing: 'Villa pricing (A)',
  clubhouse: 'Clubhouse',
  infra: 'Infrastructure',
  bescom: 'BESCOM / utilities',
  additional: 'Additional charges (B)',
  totalVillaCost: 'Total villa cost (A + B)',
  perSqft: 'Per sq ft',
  gstHeading: 'GST and legal',
  gstConstruction: 'GST on construction',
  gstAdditional: 'GST on additional charges',
  gstPremiums: 'GST on premiums',
  legal: 'Legal charges',
  gstLegalTotal: 'Total GST and legal',
  prePossessionHeading: 'Pre-possession charges',
  maintenance: 'Maintenance',
  corpus: 'Corpus fund',
  maintenanceGst: 'GST on maintenance',
  maintenanceTotal: 'Total pre-possession charges',
  grandTotal: 'Grand total',
  scheduleHeading: 'Payment schedule',
  termsHeading: 'Terms and conditions',
  sheetTitle: 'Villa Cost Sheet',
  villaNo: 'Villa No.',
  placeholderNote: 'Placeholder — verify',
  estimatedBuaNote: 'BUA estimated — verify',
  noSheetNoBua: 'No cost sheet: the built-up area could not be determined.',
  noRates: 'Rates are not set yet.',
  colParticulars: 'Particulars',
  colPercentage: 'Percentage',
  colTimeline: 'Timeline',
  colAmount: 'Amount',
  total: 'Total',
  asAgreed: 'As agreed',
  adjustedInAtb: 'Adjusted in ATB',
  adjustedInAtbSuffix: '(adjusted in ATB)',
  validityNote: 'This cost sheet is valid for {days} days.',
  bookingNote: 'Booking marks the villa {booked}, creates the deal at the total villa cost',
  bookingNoteLead: 'and moves the lead to Sold.',
  warningPlc: 'PLC not in the PLC table — choose a type',
  warningPlotAreaMissing: 'Plot area missing — PLC, infra and plot-based premiums are shown as ₹0',
  maintenancePeriodYear: 'for {count} year',
  maintenancePeriodYears: 'for {count} years',
  maintenancePeriodMonths: 'for {count} months',
  termsPeriodYear: '{words} ({count}) year',
  termsPeriodYears: '{words} ({count}) years',
  termsPeriodMonths: '{count} months',
  termsPlcLine: '     {letter}. {type}: ₹{rate}/sft',
  'field.baseRate': 'Base rate (per sq ft BUA)',
  'field.constructionRate': 'Construction rate (per sq ft BUA)',
  'field.clubhouse': 'Clubhouse charge',
  'field.infraRate': 'Infrastructure rate (per sq ft villa)',
  'field.bescomRate': 'BESCOM rate (per sq ft BUA)',
  'field.gstConstruction': 'GST on construction (e.g. 0.05)',
  'field.gstAdditional': 'GST on additional charges (e.g. 0.18)',
  'field.legal': 'Legal charges',
  'field.maintenanceRate': 'Maintenance rate (per sq ft per month)',
  'field.maintenanceMonths': 'Maintenance months',
  'field.corpusRate': 'Corpus rate (per sq ft BUA)',
  'field.gstMaintenance': 'GST on maintenance (e.g. 0.18)',
  'field.fallbackFactor': 'Fallback BUA factor (BUA per sq ft villa)',
} as const
export type LabelKey = keyof typeof DEFAULT_LABELS
export const LABEL_KEYS = Object.keys(DEFAULT_LABELS) as LabelKey[]
export const labelOf = (rates: Pick<Rates, 'labels'> | null | undefined, key: LabelKey): string => (rates?.labels?.[key]?.trim() ? rates.labels[key] : undefined) ?? DEFAULT_LABELS[key]

export type Rates = {
  baseRate: number
  constructionRate: number
  clubhouse: number
  infraRate: number
  bescomRate: number
  gstConstruction: number
  gstAdditional: number
  legal: number
  maintenanceRate: number
  maintenanceMonths: number
  corpusRate: number
  gstMaintenance: number
  fallbackFactor: number
  far: FarRow[]
  sizes: { dimension: string; plotArea: number }[]
  plc: { type: string; rate: number }[]
  schedule?: PaymentScheduleSettings // missing means the original schedule
  terms?: string[] // missing means the original terms
  premiums?: PriceLine[]
  charges?: PriceLine[]
  labels?: Partial<Record<LabelKey, string>>
  costSheetTemplate?: CostSheetTemplate
  lastChange?: RatesChange // who saved these rates and why; the price-history trigger reads it
}
export type PricingInput = {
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
  typeDefaults?: TypeDefaults
}
export type PricedLine = { id: string; label: string; amount: number; gst: number }
export type ScheduleRow = { key?: string; particulars: string; percentage: string; timeline: string; amount: number | null; header?: boolean; memo?: boolean }
export type CostSheet = {
  dimension: string
  basis: string
  bua: number
  plcLabel: string
  plcRate: number
  warnings?: 'plot-area-missing'[] // only present when something was assumed
  plcWarning?: string // set when the stored PLC is a raw number or a type missing from the PLC table
  premiums?: PricedLine[] // only present when the villa has premiums; their total is inside villaPricing
  charges?: PricedLine[] // only present when the villa has charges; their total is inside additional
  baseSalePrice: number
  plc: number
  villaPricing: number
  clubhouse: number
  infra: number
  bescom: number
  additional: number
  totalVillaCost: number
  perSqft: number
  constructionCost: number
  gstConstruction: number
  gstPremiums?: number // GST on taxable premiums (part of A); only present when the villa has premiums
  gstAdditional: number
  legal: number
  gstLegalTotal: number
  maintenanceLabel: string
  maintenance: number
  corpus: number
  maintenanceGst: number
  maintenanceTotal: number
  grandTotal: number
  schedule: ScheduleRow[]
  terms: string[]
}

// Excel ROUND/TRUNC act on the decimal text of the double, so shift the decimal point in text to avoid binary drift.
const shifted = (value: number, digits: number) => Number(`${Math.abs(value)}e${digits}`)
export const excelRound = (value: number, digits = 0) => (Math.sign(value) || 1) * Math.round(shifted(value, digits)) / 10 ** digits
export const excelTrunc = (value: number, digits = 0) => (Math.sign(value) || 1) * Math.floor(shifted(value, digits)) / 10 ** digits

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

export function plotDimension(input: PricingInput, rates: Rates): string {
  const literal = input.dimension?.trim() || input.typeDefaults?.dimension?.trim()
  if (literal) return literal
  const size = rates.sizes.find(item => item.plotArea === input.plotArea)
  if (size) return size.dimension
  return input.plot1?.trim() ? 'Combined Plots' : 'Odd Site'
}

const positive = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0)
// Zero counts as "not set" so the next level prices the villa; a free villa is a discount.
const rateOf = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null)

// A malformed override is ignored so the next level (type default, then rate card) prices the villa.
const overrideOf = (value: RateOverride | undefined): RateOverride | null =>
  value && (value.basis === 'sqft' || value.basis === 'fixed') && rateOf(value.value) !== null ? value : null
const priced = (override: RateOverride | null, typeRate: unknown, cardRate: number, bua: number): number => {
  if (override) return excelRound(override.basis === 'fixed' ? override.value : bua * override.value)
  return excelRound(bua * (rateOf(typeRate) ?? cardRate))
}

function lineAmount(line: PriceLine, plotArea: number, bua: number): number {
  if (line.basis === 'fixed') return excelRound(line.amount)
  return excelRound((line.basis === 'plot-sqft' ? plotArea : bua) * line.amount)
}
function pickLines(lines: PriceLine[] | undefined, ids: string[] | undefined, plotArea: number, bua: number, gstDefault: number): PricedLine[] {
  const chosen = new Set(Array.isArray(ids) ? ids : [])
  return (lines ?? []).filter(line => line.appliesToAll || chosen.has(line.id)).map(line => {
    const amount = lineAmount(line, plotArea, bua)
    return { id: line.id, label: line.label, amount, gst: line.taxable ? excelRound(amount * (line.gstRate ?? gstDefault)) : 0 }
  })
}
const sum = (lines: PricedLine[], key: 'amount' | 'gst') => lines.reduce((total, line) => total + line[key], 0)

function areaOf(input: PricingInput, dimension: string, rates: Rates): { bua: number; basis: string } {
  const override = input.buaOverride ?? 0
  if (override > 0) return { bua: excelRound(override, 2), basis: 'Override' }
  const typed = positive(input.typeDefaults?.buaOverride)
  if (typed > 0) return { bua: excelRound(typed, 2), basis: 'Villa type' }
  const key = `${dimension} ${input.facing}`
  const far = rates.far.find(row => same(`${row.dimension} ${row.facing}`, key))
  if (far) return { bua: excelTrunc(far.bua, 2), basis: 'FAR break-up' }
  return { bua: excelRound(input.plotArea * rates.fallbackFactor, 2), basis: `Fallback × ${rates.fallbackFactor.toFixed(5)}` }
}

// Stored PLC is a type name from the PLC table. A raw number (older data) still prices as a typed ₹/sft rate and an unknown type prices at zero; both raise a warning.
function plcOf(plc: string | undefined, rates: Rates): { rate: number; label: string; warning?: string } {
  const value = (plc ?? '').trim()
  const plain = labelOf(rates, 'plc')
  if (!value) return { rate: 0, label: plain }
  if (Number.isFinite(Number(value))) return { rate: Number(value), label: plain, warning: labelOf(rates, 'warningPlc') }
  const found = rates.plc.find(item => same(item.type, value))
  if (!found) return { rate: 0, label: `${plain} – ${value}`, warning: labelOf(rates, 'warningPlc') }
  return { rate: found.rate, label: `${plain} – ${value}` }
}

// True when the built-up area was estimated from plot area × factor instead of the FAR table or an override.
export const isBuaEstimated = (sheet: { basis: string } | null | undefined): boolean => Boolean(sheet?.basis.startsWith('Fallback'))

// Returns null when the unit has no salable area, so no cost sheet can be shown.
export function priceVilla(given: PricingInput, rates: Rates): CostSheet | null {
  const plotKnown = typeof given.plotArea === 'number' && Number.isFinite(given.plotArea)
  const input = plotKnown ? given : { ...given, plotArea: 0 }
  const dimension = plotDimension(input, rates)
  const { bua, basis } = areaOf(input, dimension, rates)
  if (!(bua > 0)) return null
  const { plotArea } = input
  const plcPricing = plcOf(input.plc, rates)

  const baseSalePrice = priced(overrideOf(input.baseRateOverride), input.typeDefaults?.baseRate, rates.baseRate, bua)
  const plc = excelRound(plotArea * plcPricing.rate)
  const premiumLines = pickLines(rates.premiums, input.premiumIds, plotArea, bua, rates.gstAdditional)
  const chargeLines = pickLines(rates.charges, input.chargeIds, plotArea, bua, rates.gstAdditional)
  const villaPricing = baseSalePrice + plc + sum(premiumLines, 'amount')
  const infra = excelRound(plotArea * rates.infraRate)
  const bescom = excelRound(bua * rates.bescomRate)
  const standardAdditional = rates.clubhouse + infra + bescom
  const additional = standardAdditional + sum(chargeLines, 'amount')
  const totalVillaCost = villaPricing + additional

  const constructionCost = priced(overrideOf(input.constructionRateOverride), input.typeDefaults?.constructionRate, rates.constructionRate, bua)
  const gstConstruction = excelRound(constructionCost * rates.gstConstruction)
  // Clubhouse, infrastructure and BESCOM are always taxed; premiums and charges only when flagged taxable. Premium GST is kept apart: premiums belong to A.
  const gstPremiums = sum(premiumLines, 'gst')
  const gstAdditional = excelRound(standardAdditional * rates.gstAdditional) + sum(chargeLines, 'gst')
  const gstLegalTotal = gstConstruction + gstAdditional + gstPremiums + rates.legal

  const maintenance = excelRound(bua * rates.maintenanceRate * rates.maintenanceMonths)
  const corpus = excelRound(bua * rates.corpusRate)
  const maintenanceGst = excelRound(maintenance * rates.gstMaintenance)
  // The workbook rounds the combined formula once; it is not the sum of the displayed rows.
  const maintenanceTotal = excelRound(bua * rates.maintenanceRate * rates.maintenanceMonths * (1 + rates.gstMaintenance) + bua * rates.corpusRate)
  const grandTotal = totalVillaCost + gstLegalTotal + maintenanceTotal

  const landPart = villaPricing - constructionCost
  const constructionWithGst = constructionCost + gstConstruction
  const part = (fraction: number) => excelRound(constructionCost * fraction * (1 + rates.gstConstruction))
  const settings = rates.schedule ?? DEFAULT_SCHEDULE
  const fixed = settings.fixedRows ?? {}
  const atsLand = excelRound(landPart * (settings.atsLandPercent / 100))
  const months = rates.maintenanceMonths
  const years = months / 12

  // Pre-possession charges are split by each row's share; the last row with a share takes what is left, so the rows add up exactly.
  const lastShared = settings.construction.map(row => row.prePossessionPercent > 0).lastIndexOf(true)
  let preUsed = 0
  let constructionUsed = 0
  const construction = settings.construction.map((row, index): ScheduleRow => {
    const last = index === settings.construction.length - 1
    const base = last ? constructionWithGst - constructionUsed : part(row.percent / 100)
    constructionUsed += base
    let pre = 0
    if (row.prePossessionPercent > 0) {
      pre = index === lastShared ? maintenanceTotal - preUsed : excelRound(maintenanceTotal * (row.prePossessionPercent / 100))
      preUsed += pre
    }
    const shown = last ? 100 - settings.construction.slice(0, -1).reduce((sum, item) => sum + item.percent, 0) : row.percent
    return { key: `c${index + 1}`, particulars: row.particulars, percentage: percentText(row, shown), timeline: row.timeline, amount: base + pre }
  })

  const schedule: ScheduleRow[] = [
    { key: 'booking', particulars: fixed.booking?.particulars ?? 'Booking Advance (will be shifted into ATB account)', percentage: fixed.booking?.percentage ?? 'Booking Amount', timeline: fixed.booking?.timeline ?? '0 days', amount: typeof settings.bookingAmount === 'number' && Number.isFinite(settings.bookingAmount) && settings.bookingAmount > 0 ? settings.bookingAmount : null, memo: true },
    { key: 'ats', particulars: fixed.ats?.particulars ?? 'On Registered ATS (incl. Legal Charges)', percentage: fixed.ats?.percentage ?? `${settings.atsLandPercent}%`, timeline: fixed.ats?.timeline ?? '15 Days from Booking', amount: atsLand + rates.legal },
    { key: 'saleDeed', particulars: fixed.saleDeed?.particulars ?? 'On Sale Deed Registration', percentage: fixed.saleDeed?.percentage ?? `${100 - settings.atsLandPercent}%`, timeline: fixed.saleDeed?.timeline ?? '30 Days from ATS', amount: landPart - atsLand + gstPremiums },
    { key: 'atb', particulars: fixed.atb?.particulars ?? 'ATB - AGREEMENT TO BUILD COMMENCES', percentage: '', timeline: '', amount: null, header: true },
    ...construction,
    { key: 'beforePossession', particulars: fixed.beforePossession?.particulars ?? 'Before Possession', percentage: fixed.beforePossession?.percentage ?? 'Additional Charges', timeline: fixed.beforePossession?.timeline ?? 'Before Possession', amount: additional + gstAdditional },
  ]

  return {
    dimension,
    basis,
    bua,
    plcLabel: plcPricing.label,
    plcRate: plcPricing.rate,
    ...(plotKnown ? {} : { warnings: ['plot-area-missing' as const] }),
    plcWarning: plcPricing.warning,
    ...(premiumLines.length ? { premiums: premiumLines } : {}),
    ...(chargeLines.length ? { charges: chargeLines } : {}),
    baseSalePrice,
    plc,
    villaPricing,
    clubhouse: rates.clubhouse,
    infra,
    bescom,
    additional,
    totalVillaCost,
    perSqft: excelRound(totalVillaCost / bua),
    constructionCost,
    gstConstruction,
    ...(premiumLines.length ? { gstPremiums } : {}),
    gstAdditional,
    legal: rates.legal,
    gstLegalTotal,
    maintenanceLabel: fillLabel(labelOf(rates, Number.isInteger(years) ? (years === 1 ? 'maintenancePeriodYear' : 'maintenancePeriodYears') : 'maintenancePeriodMonths'), { count: Number.isInteger(years) ? years : months }),
    maintenance,
    corpus,
    maintenanceGst,
    maintenanceTotal,
    grandTotal,
    schedule,
    terms: renderTerms(rates.terms ?? DEFAULT_TERMS, rates, {
      year: labelOf(rates, 'termsPeriodYear'), years: labelOf(rates, 'termsPeriodYears'), months: labelOf(rates, 'termsPeriodMonths'), plcLine: labelOf(rates, 'termsPlcLine'),
    }),
  }
}
