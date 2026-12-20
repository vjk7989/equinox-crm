// Money in integer paise (never floats) and IST dates. Shared by the app (src/crm/money.ts re-exports it) and the functions.
export type Paise = number

// Parses a rupee string such as "1,23,456.50" or "Rs. 500" into integer paise. Throws on negatives, NaN, junk or more than 2 decimals.
export function toPaise(input: string | number): Paise {
  const text = (typeof input === 'number' ? (Number.isFinite(input) ? String(input) : 'NaN') : String(input ?? ''))
    .replace(/^\s*(?:rs\.?|inr|₹)\s*/i, '').trim()
  if (text.startsWith('-')) throw new Error('Negative amounts are not allowed')
  const [wholeRaw, frac = ''] = text.split('.')
  const groupedOk = !wholeRaw.includes(',') || /^\d{1,2}(,\d{2})*,\d{3}$/.test(wholeRaw) || /^\d{1,3}(,\d{3})+$/.test(wholeRaw)
  if (!groupedOk || !/^(\d|,)*$/.test(wholeRaw) || /e/i.test(text) || !/^[\d,]*(\.\d*)?$/.test(text) || !/\d/.test(text) || text.split('.').length > 2) throw new Error(`Not a valid amount: ${String(input)}`)
  const whole = wholeRaw.replace(/,/g, '')
  if (frac.length > 2) throw new Error('At most 2 decimals are allowed')
  const paise = Number(whole || '0') * 100 + Number(frac.padEnd(2, '0'))
  if (!Number.isSafeInteger(paise)) throw new Error('Amount is too large')
  return paise
}

// Whole/decimal rupees (a number) to paise, rounded to the nearest paisa.
export function rupeesToPaise(rupees: number): Paise {
  if (!Number.isFinite(rupees) || rupees < 0) throw new Error('Amount must be a non-negative number')
  return Math.round((rupees + Number.EPSILON * Math.max(1, rupees)) * 100)
}

export function paiseToRupees(paise: Paise): number { return paise / 100 }

export function sumPaise(values: Paise[]): Paise { return values.reduce((sum, value) => sum + value, 0) }

// Splits total paise by weights. Cumulative rounding keeps the parts adding up to the total exactly.
export function splitProRata(total: Paise, weights: number[]): Paise[] {
  if (!Number.isInteger(total) || total < 0) throw new Error('Total must be non-negative integer paise')
  if (weights.some(weight => !Number.isFinite(weight) || weight < 0)) throw new Error('Weights must be non-negative numbers')
  const weightSum = weights.reduce((sum, weight) => sum + weight, 0)
  if (!weights.length) return []
  if (weightSum <= 0) throw new Error('Weights must not all be zero')
  const parts: Paise[] = []
  let cumulativeWeight = 0
  let allocated = 0
  weights.forEach((weight, index) => {
    cumulativeWeight += weight
    const target = index === weights.length - 1 ? total : Math.round(total * (cumulativeWeight / weightSum))
    parts.push(target - allocated)
    allocated = target
  })
  return parts
}

// Indian digit grouping of integer paise: 12345650 -> "1,23,456.50".
export function formatRupees(paise: Paise): string {
  const negative = paise < 0
  const abs = Math.abs(paise)
  const whole = String(Math.floor(abs / 100))
  const grouped = whole.length > 3 ? `${whole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${whole.slice(-3)}` : whole
  return `${negative ? '-' : ''}${grouped}.${String(abs % 100).padStart(2, '0')}`
}

// PDFs use "Rs." because the PDF font has no rupee glyph.
export function pdfRupees(paise: Paise): string { return `Rs. ${formatRupees(paise)}` }

const IST_OFFSET_MS = 5.5 * 3600_000

// YYYY-MM-DD of an instant in IST (Date, ms, or ISO string). A bare YYYY-MM-DD is returned as is.
export function istDate(at: Date | number | string = new Date()): string {
  if (typeof at === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(at)) {
    if (new Date(`${at}T00:00:00Z`).toISOString().slice(0, 10) !== at) throw new Error('Invalid date')
    return at
  }
  // A date-time without an offset is read as IST.
  const text = typeof at === 'string' && /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(at) ? `${at.replace(' ', 'T')}+05:30` : at
  const ms = text instanceof Date ? text.getTime() : typeof text === 'number' ? text : Date.parse(text)
  if (!Number.isFinite(ms)) throw new Error('Invalid date')
  return new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10)
}

// Financial year (starts 1 April) of an IST date, e.g. 2026-12-20 -> "2026-27", 2027-03-31 -> "2026-27".
export function fyOf(at: Date | number | string = new Date()): string {
  const [year, month] = istDate(at).split('-').map(Number)
  const start = month >= 4 ? year : year - 1
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`
}
