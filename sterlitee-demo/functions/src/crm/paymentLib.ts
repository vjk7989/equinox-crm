// Pure payment-schedule logic shared by the app (src/crm/paymentSchedule.ts re-exports it) and the booking trigger.
// Only the Rates fields the terms need, so this file does not depend on the app's pricing module.
type TermsRates = { maintenanceMonths: number; maintenanceRate: number; constructionRate: number; plc: { type: string; rate: number }[] }

// The construction-linked part of the payment schedule and the printed terms. Defaults reproduce the original cost sheet exactly.
export type ConstructionRow = { particulars: string; percent: number; timeline: string; prePossessionPercent: number }
// bookingAmount (₹) is shown on the cost sheet only; it is part of the ATB payment and is never added to the totals or the payment plan.
export type FixedRowKey = 'booking' | 'ats' | 'saleDeed' | 'atb' | 'beforePossession'
export type FixedRowText = { particulars?: string; percentage?: string; timeline?: string }
export const FIXED_ROW_KEYS: FixedRowKey[] = ['booking', 'ats', 'saleDeed', 'atb', 'beforePossession']
export type PaymentScheduleSettings = { atsLandPercent: number; construction: ConstructionRow[]; bookingAmount?: number; fixedRows?: Partial<Record<FixedRowKey, FixedRowText>> } // fixedRows: text of the non-milestone rows, missing means the original text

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
  '2. Advance Maintenance Charges of ₹{maintenanceRate} per sq. ft. per month for {maintenancePeriod}, calculated on the saleable area, must be paid 15 days prior to the possession date, along with applicable GST.',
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
// Optional text for the fixed rows: a bad entry is dropped, never the schedule.
function sanitizeFixedRows(raw: unknown): PaymentScheduleSettings['fixedRows'] {
  if (!isRecord(raw)) return undefined
  const out: NonNullable<PaymentScheduleSettings['fixedRows']> = {}
  for (const key of FIXED_ROW_KEYS) {
    const item = raw[key]
    if (!isRecord(item)) continue
    const row: FixedRowText = {}
    for (const field of ['particulars', 'percentage', 'timeline'] as const) {
      const value = clip(item[field], field === 'particulars' ? 120 : 60)
      if (value) row[field] = value
    }
    if (Object.keys(row).length) out[key] = row
  }
  return Object.keys(out).length ? out : undefined
}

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
  const booking = raw.bookingAmount
  if (booking !== undefined && (typeof booking !== 'number' || !Number.isFinite(booking) || booking < 0)) return null
  const fixedRows = sanitizeFixedRows(raw.fixedRows)
  return { atsLandPercent: raw.atsLandPercent, construction: rows, ...(booking && Math.round(booking) > 0 ? { bookingAmount: Math.round(booking) } : {}), ...(fixedRows ? { fixedRows } : {}) }
}

export function sanitizeTerms(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_TERM_LINES) return null
  const lines = raw.map(line => clip(line, 400))
  return lines.some(line => line === '') ? null : lines
}

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']

// Wording of the generated parts of the terms ({words} {count} {letter} {type} {rate} are filled in); the admin sets it through the rate labels.
export type TermsText = { year: string; years: string; months: string; plcLine: string }
const DEFAULT_TERMS_TEXT: TermsText = { year: '{words} ({count}) year', years: '{words} ({count}) years', months: '{count} months', plcLine: '     {letter}. {type}: ₹{rate}/sft' }
// Fills {tokens} in a label; unknown tokens stay as written.
export const fillLabel = (text: string, values: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (match, name: string) => (name in values ? String(values[name]) : match))

export function renderTerms(lines: string[], rates: TermsRates, text: TermsText = DEFAULT_TERMS_TEXT): string[] {
  const years = rates.maintenanceMonths / 12
  const period = Number.isInteger(years) ? fillLabel(years === 1 ? text.year : text.years, { words: NUMBER_WORDS[years] ?? years, count: years }) : fillLabel(text.months, { count: rates.maintenanceMonths })
  const plcLines = rates.plc.map((item, index) => fillLabel(text.plcLine, { letter: String.fromCharCode(97 + index), type: item.type, rate: item.rate }))
  return lines.flatMap(line => {
    if (line === '{plcList}') return plcLines
    return line.split('{maintenanceRate}').join(rates.maintenanceRate.toFixed(2)).split('{maintenancePeriod}').join(period).split('{constructionRate}').join(rates.constructionRate.toLocaleString('en-US'))
  })
}

// "15%", or "10% (add 50% of pre-possession charges)".
export const percentText = (row: Pick<ConstructionRow, 'prePossessionPercent'>, percentValue: number) =>
  `${percentValue}%${row.prePossessionPercent > 0 ? ` (add ${row.prePossessionPercent}% of pre-possession charges)` : ''}`

export type DealForPayments = { id: string; unit?: unknown; customer?: unknown; value?: unknown; execEmail?: unknown; exec?: unknown }
// Set once the deal has a booking: payments then carry the ids and the track / certification flags the admin mapped to each row key.
export type PaymentLink = { bookingId: string; customerId: string; entityId: string; projectId: string; rowTrack: Record<string, string>; rowNeedsCertification: Record<string, boolean> }
export type PlannedPayment = { id: string; data: Record<string, unknown> }

// "15 Days from Booking" is the only timeline with a date; milestone-linked rows have no due date yet.
const dueFromBooking = (timeline: string, bookedOn: string): string => {
  const days = /^(\d+)\s*days?\s+from\s+booking$/i.exec(timeline.trim())
  if (!days) return ''
  const due = new Date(`${bookedOn}T00:00:00.000Z`)
  due.setUTCDate(due.getUTCDate() + Number(days[1]))
  return due.toISOString().slice(0, 10)
}

// Without a priced unit: one payment per construction row, split by the row's percent of the deal value (the last row takes the remainder so the amounts add up exactly).
export type CostSheetRow = { key?: string; particulars: string; timeline: string; amount: number | null; header?: boolean; memo?: boolean }

// With a cost sheet the payments are exactly its priced rows (land/ATS, sale deed, construction, before possession), so they add up to the sheet's grand total.
export function planPayments(deal: DealForPayments, settings: PaymentScheduleSettings | null, bookedOn: string, costSheet?: CostSheetRow[] | null, link?: PaymentLink): PlannedPayment[] {
  const linked = (rowKey: string) => (link ? { bookingId: link.bookingId, customerId: link.customerId, entityId: link.entityId, projectId: link.projectId, rowKey, track: link.rowTrack[rowKey] ?? '', needsCertification: link.rowNeedsCertification[rowKey] === true } : {})
  const priced = (costSheet ?? []).filter(row => !row.header && !row.memo && typeof row.amount === 'number' && row.amount > 0)
  if (priced.length) {
    const sheetTotal = priced.reduce((sum, row) => sum + (row.amount as number), 0)
    const agreed = typeof deal.value === 'number' && Number.isFinite(deal.value) && deal.value > 0 ? Math.round(deal.value) : 0
    // A negotiated price scales every row by the same factor; the last row takes the rounding remainder so the total is exact.
    let cumulative = 0
    let allocated = 0
    return priced.map((row, index) => {
      cumulative += row.amount as number
      // Cumulative rounding keeps every share non-negative and the total exact.
      const upTo = index === priced.length - 1 ? agreed : Math.round((cumulative * agreed) / sheetTotal)
      const scaled = !agreed || agreed === sheetTotal ? (row.amount as number) : upTo - allocated
      allocated = upTo
      return {
        id: `${deal.id}-m${index + 1}`,
        data: {
          dealId: deal.id, booking: typeof deal.unit === 'string' && deal.unit ? deal.unit : deal.id, customer: typeof deal.customer === 'string' ? deal.customer : '',
          milestone: row.particulars, due: dueFromBooking(row.timeline, bookedOn), amount: scaled, paid: 0, status: 'Due', mode: '',
          execEmail: typeof deal.execEmail === 'string' ? deal.execEmail.trim().toLowerCase() : '', ...linked(row.key ?? `m${index + 1}`),
        },
      }
    })
  }
  const value = typeof deal.value === 'number' && Number.isFinite(deal.value) && deal.value > 0 ? Math.round(deal.value) : 0
  if (!value) return []
  const rows = (settings ?? DEFAULT_SCHEDULE).construction
  let cumulative = 0
  let allocated = 0
  return rows.map((row, index) => {
    cumulative = Math.min(100, cumulative + row.percent)
    // Cumulative rounding: row n = round(cum% n of total) - round(cum% n-1 of total); the last row closes at the whole value.
    const upTo = index === rows.length - 1 ? value : Math.round((value * cumulative) / 100)
    const amount = upTo - allocated
    allocated = upTo
    return {
      id: `${deal.id}-m${index + 1}`,
      data: {
        dealId: deal.id, booking: typeof deal.unit === 'string' && deal.unit ? deal.unit : deal.id, customer: typeof deal.customer === 'string' ? deal.customer : '',
        milestone: row.particulars, due: dueFromBooking(row.timeline, bookedOn), amount, paid: 0, status: 'Due', mode: '',
        execEmail: typeof deal.execEmail === 'string' ? deal.execEmail.trim().toLowerCase() : '', ...linked(`c${index + 1}`),
      },
    }
  })
}
