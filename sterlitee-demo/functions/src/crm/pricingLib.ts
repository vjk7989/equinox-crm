// Villa cost sheet engine, ported from the Regal Park cost-sheet workbook. Pure: rates come from the caller.
import { DEFAULT_SCHEDULE, DEFAULT_TERMS, percentText, renderTerms, type PaymentScheduleSettings } from './paymentLib'
export type FarRow = { dimension: string; facing: string; bua: number }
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
}
export type PricingInput = { plotArea: number; facing: string; dimension?: string; buaOverride?: number; plc?: string; plot1?: string }
export type ScheduleRow = { particulars: string; percentage: string; timeline: string; amount: number | null; header?: boolean; memo?: boolean }
export type CostSheet = {
  dimension: string
  basis: string
  bua: number
  plcLabel: string
  plcRate: number
  plcWarning?: string // set when the stored PLC is a raw number or a type missing from the PLC table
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
  const literal = input.dimension?.trim()
  if (literal) return literal
  const size = rates.sizes.find(item => item.plotArea === input.plotArea)
  if (size) return size.dimension
  return input.plot1?.trim() ? 'Combined Plots' : 'Odd Site'
}

function areaOf(input: PricingInput, dimension: string, rates: Rates): { bua: number; basis: string } {
  const override = input.buaOverride ?? 0
  if (override > 0) return { bua: excelRound(override, 2), basis: 'Override' }
  const key = `${dimension} ${input.facing}`
  const far = rates.far.find(row => same(`${row.dimension} ${row.facing}`, key))
  if (far) return { bua: excelTrunc(far.bua, 2), basis: 'FAR break-up' }
  return { bua: excelRound(input.plotArea * rates.fallbackFactor, 2), basis: `Fallback × ${rates.fallbackFactor.toFixed(5)}` }
}

// Stored PLC is a type name from the PLC table. A raw number (older data) still prices as a typed ₹/sft rate and an unknown type prices at zero; both raise a warning.
function plcOf(plc: string | undefined, rates: Rates): { rate: number; label: string; warning?: string } {
  const value = (plc ?? '').trim()
  const plain = 'Preferred Location Charges (PLC)'
  if (!value) return { rate: 0, label: plain }
  if (Number.isFinite(Number(value))) return { rate: Number(value), label: plain, warning: 'PLC not in the PLC table — choose a type' }
  const found = rates.plc.find(item => same(item.type, value))
  if (!found) return { rate: 0, label: `${plain} – ${value}`, warning: 'PLC not in the PLC table — choose a type' }
  return { rate: found.rate, label: `${plain} – ${value}` }
}

// True when the built-up area was estimated from plot area × factor instead of the FAR table or an override.
export const isBuaEstimated = (sheet: { basis: string } | null | undefined): boolean => Boolean(sheet?.basis.startsWith('Fallback'))

// Returns null when the unit has no salable area, so no cost sheet can be shown.
export function priceVilla(input: PricingInput, rates: Rates): CostSheet | null {
  const dimension = plotDimension(input, rates)
  const { bua, basis } = areaOf(input, dimension, rates)
  if (!(bua > 0)) return null
  const { plotArea } = input
  const plcPricing = plcOf(input.plc, rates)

  const baseSalePrice = excelRound(bua * rates.baseRate)
  const plc = excelRound(plotArea * plcPricing.rate)
  const villaPricing = baseSalePrice + plc
  const infra = excelRound(plotArea * rates.infraRate)
  const bescom = excelRound(bua * rates.bescomRate)
  const additional = rates.clubhouse + infra + bescom
  const totalVillaCost = villaPricing + additional

  const constructionCost = excelRound(bua * rates.constructionRate)
  const gstConstruction = excelRound(constructionCost * rates.gstConstruction)
  const gstAdditional = excelRound(additional * rates.gstAdditional)
  const gstLegalTotal = gstConstruction + gstAdditional + rates.legal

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
    return { particulars: row.particulars, percentage: percentText(row, shown), timeline: row.timeline, amount: base + pre }
  })

  const schedule: ScheduleRow[] = [
    { particulars: 'Booking Advance (will be shifted into ATB account)', percentage: 'Booking Amount', timeline: '0 days', amount: typeof settings.bookingAmount === 'number' && Number.isFinite(settings.bookingAmount) && settings.bookingAmount > 0 ? settings.bookingAmount : null, memo: true },
    { particulars: 'On Registered ATS (incl. Legal Charges)', percentage: `${settings.atsLandPercent}%`, timeline: '15 Days from Booking', amount: atsLand + rates.legal },
    { particulars: 'On Sale Deed Registration', percentage: `${100 - settings.atsLandPercent}%`, timeline: '30 Days from ATS', amount: landPart - atsLand },
    { particulars: 'ATB - AGREEMENT TO BUILD COMMENCES', percentage: '', timeline: '', amount: null, header: true },
    ...construction,
    { particulars: 'Before Possession', percentage: 'Additional Charges', timeline: 'Before Possession', amount: additional + gstAdditional },
  ]

  return {
    dimension,
    basis,
    bua,
    plcLabel: plcPricing.label,
    plcRate: plcPricing.rate,
    plcWarning: plcPricing.warning,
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
    gstAdditional,
    legal: rates.legal,
    gstLegalTotal,
    maintenanceLabel: Number.isInteger(years) ? `for ${years} ${years === 1 ? 'year' : 'years'}` : `for ${months} months`,
    maintenance,
    corpus,
    maintenanceGst,
    maintenanceTotal,
    grandTotal,
    schedule,
    terms: renderTerms(rates.terms ?? DEFAULT_TERMS, rates),
  }
}
