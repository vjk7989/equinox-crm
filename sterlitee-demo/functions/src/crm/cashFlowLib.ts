// Loans (EMI) and monthly cash-flow forecast. Pure; integer paise; rates in basis points; IST dates.
import { forecastByMonth, type ForecastRow } from './collectionForecastLib'

export interface EmiRow { n: number; dueOn: string; emiPaise: number; interestPaise: number; principalPaise: number; balancePaise: number }

/** Adds months to YYYY-MM-DD, clamping the day to the month end. */
export function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split('-').map(Number)
  const idx = y * 12 + (m - 1) + months
  const ny = Math.floor(idx / 12), nm = (idx % 12) + 1
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate()
  return `${ny}-${String(nm).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`
}

/** Reducing-balance EMI. Each row's interest is rounded; the last row absorbs rounding so the balance ends at exactly 0. */
export function emiSchedule(i: { principalPaise: number; annualRateBp: number; months: number; firstDueOn: string }): EmiRow[] {
  const { principalPaise: P, annualRateBp, months: n, firstDueOn } = i
  if (!Number.isInteger(P) || P <= 0) throw new Error('Principal must be positive integer paise')
  if (!Number.isInteger(n) || n < 1) throw new Error('Months must be a positive integer')
  if (!Number.isInteger(annualRateBp) || annualRateBp < 0) throw new Error('Rate must be non-negative integer basis points')
  const r = annualRateBp / 10000 / 12
  const emi = r === 0 ? Math.round(P / n) : Math.round((P * r * Math.pow(1 + r, n)) / (Math.pow(1 + r, n) - 1))
  const rows: EmiRow[] = []
  let bal = P
  for (let k = 1; k <= n; k++) {
    const interest = Math.round(bal * r)
    const principal = k === n ? bal : Math.min(bal, emi - interest)
    bal -= principal
    rows.push({ n: k, dueOn: addMonths(firstDueOn, k - 1), emiPaise: principal + interest, interestPaise: interest, principalPaise: principal, balancePaise: bal })
  }
  return rows
}

/** Principal still owed after all instalments due on or before asOf. */
export function loanOutstanding(schedule: EmiRow[], principalPaise: number, asOf: string): number {
  let bal = principalPaise
  for (const row of schedule) if (row.dueOn <= asOf) bal = row.balancePaise
  return bal
}

export interface OutflowItem { id?: string; dueOn: string; amountPaise: number }
export interface CashMonth {
  key: string
  inflowPaise: number
  outflowPaise: number
  netPaise: number
  closingPaise: number
  hasOverdue: boolean // overdue amounts were pulled into this (current) month
  negative: boolean
}
export interface CashForecast { months: CashMonth[]; undatedInflowPaise: number }

/**
 * Monthly cash forecast from the month of `today` for `horizonMonths` months.
 * Inflows: receivables via forecastByMonth. Outflows: bills, loan EMIs, planned items.
 * Overdue items land in the current month (flagged). Items beyond the horizon are ignored.
 */
export function cashForecast(i: { today: string; horizonMonths: number; openingPaise: number; receivables: ForecastRow[]; outflows: OutflowItem[] }): CashForecast {
  if (!Number.isInteger(i.horizonMonths) || i.horizonMonths < 1) throw new Error('Horizon must be a positive integer')
  const keys = Array.from({ length: i.horizonMonths }, (_, k) => addMonths(`${i.today.slice(0, 7)}-01`, k).slice(0, 7))
  const cur = keys[0]
  const overdue = new Set<string>()
  const inRows = i.receivables.map(r => {
    if (r.dueOn && r.dueOn < i.today && r.balancePaise > 0) { overdue.add(cur); return { ...r, dueOn: i.today } }
    return r
  })
  const inflow = new Map<string, number>()
  let undated = 0
  for (const b of forecastByMonth(inRows, i.today)) {
    if (b.key === 'undated') undated = b.totalPaise
    else inflow.set(b.key, b.totalPaise)
  }
  const outflow = new Map<string, number>()
  for (const o of i.outflows) {
    if (o.amountPaise <= 0) continue
    let key = o.dueOn.slice(0, 7)
    if (o.dueOn < i.today) { key = cur; overdue.add(cur) }
    outflow.set(key, (outflow.get(key) ?? 0) + o.amountPaise)
  }
  let closing = i.openingPaise
  const months = keys.map((key): CashMonth => {
    const inP = inflow.get(key) ?? 0, outP = outflow.get(key) ?? 0
    closing += inP - outP
    return { key, inflowPaise: inP, outflowPaise: outP, netPaise: inP - outP, closingPaise: closing, hasOverdue: overdue.has(key), negative: closing < 0 }
  })
  return { months, undatedInflowPaise: undated }
}
