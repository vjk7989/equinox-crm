// GST and TDS registers. Pure; integer paise; dates are IST 'YYYY-MM-DD' strings.
import { formatRupees } from './moneyLib'

export type Period = { from?: string; to?: string } // inclusive
export type GstParts = { taxablePaise: number; cgst: number; sgst: number; igst: number }
export type GstRow = GstParts & { date: string; ref: string; totalPaise: number }
export type GstRegister = { rows: GstRow[]; totals: GstParts & { totalPaise: number } }

export type RegReceipt = { id: string; date: string; cancelledOn?: string; tax?: GstParts }
export type RegBill = { id: string; date: string; vendor?: string; gst?: GstParts; tdsSection?: string; tdsPaise?: number }
export type RegPayout = { id: string; date: string; tdsSection?: string; tdsPaise?: number }
export type TdsReceipt = { id: string; date: string; tdsPaise: number; challan?: string; is26QB?: boolean }
export type TdsRow = { fy: string; quarter: 'Q1' | 'Q2' | 'Q3' | 'Q4'; section: string; tdsPaise: number; count: number }

export const inPeriod = (date: string, p: Period): boolean => (!p.from || date >= p.from) && (!p.to || date <= p.to)

// '2026-27' runs 2026-04-01 to 2027-03-31.
export function fyPeriod(fy: string): Required<Period> {
  const m = /^(\d{4})-(\d{2})$/.exec(fy)
  if (!m) throw new Error(`bad FY ${fy}`)
  return { from: `${m[1]}-04-01`, to: `${Number(m[1]) + 1}-03-31` }
}

export function fyOf(date: string): string {
  const y = Number(date.slice(0, 4))
  const start = Number(date.slice(5, 7)) >= 4 ? y : y - 1
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`
}

export function quarterOf(date: string): TdsRow['quarter'] {
  const m = Number(date.slice(5, 7))
  return m >= 4 && m <= 6 ? 'Q1' : m >= 7 && m <= 9 ? 'Q2' : m >= 10 ? 'Q3' : 'Q4'
}

const int = (n: number, what: string): number => {
  if (!Number.isInteger(n)) throw new Error(`${what} must be an integer`)
  return n
}
const gstRow = (date: string, ref: string, p: GstParts, sign: 1 | -1): GstRow => ({
  date, ref, taxablePaise: sign * int(p.taxablePaise, 'taxablePaise'), cgst: sign * int(p.cgst, 'cgst'), sgst: sign * int(p.sgst, 'sgst'), igst: sign * int(p.igst, 'igst'),
  totalPaise: sign * (p.cgst + p.sgst + p.igst),
})
function gstRegister(rows: GstRow[]): GstRegister {
  const totals = { taxablePaise: 0, cgst: 0, sgst: 0, igst: 0, totalPaise: 0 }
  for (const r of rows) { totals.taxablePaise += r.taxablePaise; totals.cgst += r.cgst; totals.sgst += r.sgst; totals.igst += r.igst; totals.totalPaise += r.totalPaise }
  return { rows, totals }
}

// A cancelled receipt reverses its tax as a negative row dated in the cancellation month.
export function gstOutput(receipts: RegReceipt[], period: Period = {}): GstRegister {
  const rows: GstRow[] = []
  for (const r of receipts) {
    if (!r.tax) continue
    if (inPeriod(r.date, period)) rows.push(gstRow(r.date, r.id, r.tax, 1))
    if (r.cancelledOn && inPeriod(r.cancelledOn, period)) rows.push(gstRow(r.cancelledOn, r.id, r.tax, -1))
  }
  return gstRegister(rows)
}

export function gstInput(bills: RegBill[], period: Period = {}): GstRegister {
  return gstRegister(bills.filter((b) => b.gst && inPeriod(b.date, period)).map((b) => gstRow(b.date, b.id, b.gst!, 1)))
}

// TDS we deduct and owe, by FY quarter and section; bills and payouts count alike.
export function tdsPayable(bills: RegBill[], payouts: RegPayout[], period: Period = {}): TdsRow[] {
  const map = new Map<string, TdsRow>()
  for (const x of [...bills, ...payouts]) {
    if (!x.tdsPaise || !x.tdsSection || !inPeriod(x.date, period)) continue
    const fy = fyOf(x.date), quarter = quarterOf(x.date)
    const k = `${fy}|${quarter}|${x.tdsSection}`
    const row = map.get(k) ?? { fy, quarter, section: x.tdsSection, tdsPaise: 0, count: 0 }
    row.tdsPaise += int(x.tdsPaise, 'tdsPaise'); row.count++
    map.set(k, row)
  }
  return [...map.values()].sort((a, b) => (a.fy + a.quarter + a.section < b.fy + b.quarter + b.section ? -1 : 1))
}

// TDS the buyer deducted (26QB); only counted once a challan is recorded.
export function tdsReceivable(receipts: TdsReceipt[], period: Period = {}): { rows: TdsReceipt[]; totalPaise: number } {
  const rows = receipts.filter((r) => r.is26QB !== false && r.challan && inPeriod(r.date, period))
  return { rows, totalPaise: rows.reduce((s, r) => s + int(r.tdsPaise, 'tdsPaise'), 0) }
}

// Text starting with = + - @ tab or CR runs as a formula in Excel, so it gets a leading '. Numbers and numeric strings (amounts) are left alone.
const NUMERIC = /^-?[\d,]+(\.\d+)?$/
const cell = (v: string | number): string => {
  let t = String(v)
  if (typeof v === 'string' && !NUMERIC.test(t) && /^[=+\-@\t\r]/.test(t)) t = `'${t}`
  return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t
}
export function csvText(header: string[], rows: (string | number)[][]): string {
  return [header, ...rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n'
}

export function gstCsv(reg: GstRegister): string {
  const rows = reg.rows.map((r) => [r.date, r.ref, r.taxablePaise, r.cgst, r.sgst, r.igst, r.totalPaise].map((v, i) => (i < 2 ? v : formatRupees(v as number))))
  const t = reg.totals
  rows.push(['Total', '', ...[t.taxablePaise, t.cgst, t.sgst, t.igst, t.totalPaise].map(formatRupees)])
  return csvText(['Date', 'Ref', 'Taxable', 'CGST', 'SGST', 'IGST', 'Total'], rows)
}

export function tdsCsv(rows: TdsRow[]): string {
  return csvText(['FY', 'Quarter', 'Section', 'TDS', 'Entries'], rows.map((r) => [r.fy, r.quarter, r.section, formatRupees(r.tdsPaise), r.count]))
}
