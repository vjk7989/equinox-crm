// Villa cost sheet engine, ported from the Regal Park cost-sheet workbook. Pure: rates come from the caller.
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
}
export type PricingInput = { plotArea: number; facing: string; dimension?: string; buaOverride?: number; plc?: string; plot1?: string }
export type ScheduleRow = { particulars: string; percentage: string; timeline: string; amount: number | null; header?: boolean }
export type CostSheet = {
  dimension: string
  basis: string
  bua: number
  plcLabel: string
  plcRate: number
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

// A number is a typed ₹/sft rate; text is a PLC type name (unknown names price at zero).
function plcOf(plc: string | undefined, rates: Rates): { rate: number; label: string } {
  const value = (plc ?? '').trim()
  const plain = 'Preferred Location Charges (PLC)'
  if (!value) return { rate: 0, label: plain }
  if (Number.isFinite(Number(value))) return { rate: Number(value), label: plain }
  return { rate: rates.plc.find(item => same(item.type, value))?.rate ?? 0, label: `${plain} – ${value}` }
}

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']

function termsOf(rates: Rates): string[] {
  const years = rates.maintenanceMonths / 12
  const period = Number.isInteger(years) ? `${NUMBER_WORDS[years] ?? years} (${years}) ${years === 1 ? 'year' : 'years'}` : `${rates.maintenanceMonths} months`
  return [
    '1. Applicable GST must be paid along with each installment.',
    `2. Advance Maintenance Charges of ₹${rates.maintenanceRate.toFixed(2)} per sq. ft. for ${period}, calculated on the saleable area, must be paid 15 days prior to the possession date, along with applicable GST.`,
    '3. E-Stamping charges of 0.5% of the sale consideration value shall be applicable at the time of execution of the ATS.',
    '4. Sale Deed registration charges are payable as per actuals.',
    '5. TDS at 1% of the total land cost shall be deducted and paid directly to the Government through the online process using the builder’s PAN.',
    '6. GST, Stamp Duty, and other statutory charges are subject to change from time to time as per Government norms, without prior notice.',
    '7. PLC (Preferred Location Charges) – Applicable as follows:',
    ...rates.plc.map((item, index) => `     ${String.fromCharCode(97 + index)}. ${item.type}: ₹${item.rate}/sft`),
    '8. Legal charges are payable at the time of ATS execution.',
    '9. Maintenance and Corpus Fund must be paid before villa possession.',
    `10. To calculate Construction cost, multiply BUA x ${rates.constructionRate.toLocaleString('en-US')}/- psf`,
  ]
}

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
  const atsLand = excelRound(landPart * 0.25)
  const halfMaintenance = excelRound(maintenanceTotal * 0.5)
  const milestones = [part(0.15), part(0.15), part(0.2), part(0.2), part(0.1)]
  const milestone = 'On Milestone completion'
  const months = rates.maintenanceMonths
  const years = months / 12

  const schedule: ScheduleRow[] = [
    { particulars: 'Booking Advance (will be shifted into ATB account)', percentage: 'Booking Amount', timeline: '0 days', amount: null },
    { particulars: 'On Registered ATS (incl. Legal Charges)', percentage: '25%', timeline: '15 Days from Booking', amount: atsLand + rates.legal },
    { particulars: 'On Sale Deed Registration', percentage: '75%', timeline: '30 Days from ATS', amount: landPart - atsLand },
    { particulars: 'ATB - AGREEMENT TO BUILD COMMENCES', percentage: '', timeline: '', amount: null, header: true },
    { particulars: 'On Execution of ATB', percentage: '15%', timeline: '15 Days from Booking', amount: milestones[0] },
    { particulars: 'On Completion of Plinth Beam', percentage: '15%', timeline: milestone, amount: milestones[1] },
    { particulars: 'On Completion of 1st Floor Slab', percentage: '20%', timeline: milestone, amount: milestones[2] },
    { particulars: 'On Completion of 2nd Floor Slab', percentage: '20%', timeline: milestone, amount: milestones[3] },
    { particulars: 'On Completion of Brickwork', percentage: '10%', timeline: milestone, amount: milestones[4] },
    { particulars: 'On Completion of Plastering', percentage: '10% (add 50% of pre-possession charges)', timeline: milestone, amount: part(0.1) + halfMaintenance },
    { particulars: 'On Completion of Flooring', percentage: '5% (add 50% of pre-possession charges)', timeline: milestone, amount: part(0.05) + (maintenanceTotal - halfMaintenance) },
    { particulars: 'On Completion (Before Possession)', percentage: '5%', timeline: 'Before Possession', amount: constructionWithGst - milestones.reduce((sum, value) => sum + value, 0) - part(0.1) - part(0.05) },
    { particulars: 'Before Possession', percentage: 'Additional Charges', timeline: 'Before Possession', amount: additional + gstAdditional },
  ]

  return {
    dimension,
    basis,
    bua,
    plcLabel: plcPricing.label,
    plcRate: plcPricing.rate,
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
    terms: termsOf(rates),
  }
}
