import type { Rates } from './pricing'

// The construction-linked part of the payment schedule and the printed terms. Defaults reproduce the original cost sheet exactly.
export type ConstructionRow = { particulars: string; percent: number; timeline: string; prePossessionPercent: number }
export type PaymentScheduleSettings = { atsLandPercent: number; construction: ConstructionRow[] }

const MILESTONE = 'On Milestone completion'
export const DEFAULT_SCHEDULE: PaymentScheduleSettings = {
  atsLandPercent: 25,
  construction: [
    { particulars: 'On Execution of ATB', percent: 15, timeline: '15 Days from Booking', prePossessionPercent: 0 },
    { particulars: 'On Completion of Plinth Beam', percent: 15, timeline: MILESTONE, prePossessionPercent: 0 },
    { particulars: 'On Completion of 1st Floor Slab', percent: 20, timeline: MILESTONE, prePossessionPercent: 0 },
    { particulars: 'On Completion of 2nd Floor Slab', percent: 20, timeline: MILESTONE, prePossessionPercent: 0 },
    { particulars: 'On Completion of Brickwork', percent: 10, timeline: MILESTONE, prePossessionPercent: 0 },
    { particulars: 'On Completion of Plastering', percent: 10, timeline: MILESTONE, prePossessionPercent: 50 },
    { particulars: 'On Completion of Flooring', percent: 5, timeline: MILESTONE, prePossessionPercent: 50 },
    // The last row's percent is whatever remains, so the rows always add up to the construction cost.
    { particulars: 'On Completion (Before Possession)', percent: 5, timeline: 'Before Possession', prePossessionPercent: 0 },
  ],
}

// Tokens: {maintenanceRate} {maintenancePeriod} {constructionRate}; a line that is exactly {plcList} becomes one line per PLC type.
export const DEFAULT_TERMS: string[] = [
  '1. Applicable GST must be paid along with each installment.',
  '2. Advance Maintenance Charges of ₹{maintenanceRate} per sq. ft. for {maintenancePeriod}, calculated on the saleable area, must be paid 15 days prior to the possession date, along with applicable GST.',
  '3. E-Stamping charges of 0.5% of the sale consideration value shall be applicable at the time of execution of the ATS.',
  '4. Sale Deed registration charges are payable as per actuals.',
  '5. TDS at 1% of the total land cost shall be deducted and paid directly to the Government through the online process using the builder’s PAN.',
  '6. GST, Stamp Duty, and other statutory charges are subject to change from time to time as per Government norms, without prior notice.',
  '7. PLC (Preferred Location Charges) – Applicable as follows:',
  '{plcList}',
  '8. Legal charges are payable at the time of ATS execution.',
  '9. Maintenance and Corpus Fund must be paid before villa possession.',
  '10. To calculate Construction cost, multiply BUA x {constructionRate}/- psf',
]

const MAX_ROWS = 20
const MAX_TERM_LINES = 40

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const percent = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100
const clip = (value: unknown, max: number): string => (typeof value === 'string' ? value.trim().slice(0, max) : '')

// Anything invalid gives null, which means "use the defaults": a bad schedule must never break pricing.
export function sanitizeSchedule(raw: unknown): PaymentScheduleSettings | null {
  if (!isRecord(raw) || !percent(raw.atsLandPercent) || !Array.isArray(raw.construction)) return null
  if (raw.construction.length < 2 || raw.construction.length > MAX_ROWS) return null
  const rows: ConstructionRow[] = []
  for (const item of raw.construction) {
    if (!isRecord(item) || !percent(item.percent) || !percent(item.prePossessionPercent)) return null
    const particulars = clip(item.particulars, 120)
    if (!particulars) return null
    rows.push({ particulars, percent: item.percent, timeline: clip(item.timeline, 60), prePossessionPercent: item.prePossessionPercent })
  }
  const lead = rows.slice(0, -1).reduce((sum, row) => sum + row.percent, 0)
  const pre = rows.reduce((sum, row) => sum + row.prePossessionPercent, 0)
  // Pre-possession charges must be fully placed or the schedule would not add up to the grand total.
  if (lead > 100 || Math.abs(pre - 100) > 1e-9) return null
  return { atsLandPercent: raw.atsLandPercent, construction: rows }
}

export function sanitizeTerms(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_TERM_LINES) return null
  const lines = raw.map(line => clip(line, 400))
  return lines.some(line => line === '') ? null : lines
}

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']

export function renderTerms(lines: string[], rates: Rates): string[] {
  const years = rates.maintenanceMonths / 12
  const period = Number.isInteger(years) ? `${NUMBER_WORDS[years] ?? years} (${years}) ${years === 1 ? 'year' : 'years'}` : `${rates.maintenanceMonths} months`
  const plcLines = rates.plc.map((item, index) => `     ${String.fromCharCode(97 + index)}. ${item.type}: ₹${item.rate}/sft`)
  return lines.flatMap(line => {
    if (line === '{plcList}') return plcLines
    return line.split('{maintenanceRate}').join(rates.maintenanceRate.toFixed(2)).split('{maintenancePeriod}').join(period).split('{constructionRate}').join(rates.constructionRate.toLocaleString('en-US'))
  })
}

// "15%", or "10% (add 50% of pre-possession charges)".
export const percentText = (row: Pick<ConstructionRow, 'prePossessionPercent'>, percentValue: number) =>
  `${percentValue}%${row.prePossessionPercent > 0 ? ` (add ${row.prePossessionPercent}% of pre-possession charges)` : ''}`
