import { fyOf, istDate } from './moneyLib'
import type { BudgetPeriod, OverBudget } from './financeSettingsLib'

// Budget vs actual for bills. Pure. Money is integer paise; dates are IST. Years run April to March.
// Actual spend = taxable amount of active bills (GST is recoverable, so it is not budget spend).

export interface BudgetKey { entityId: string; projectId: string; departmentId: string; headId: string }
export interface Budget extends BudgetKey { periodKey: string; amountPaise: number }
export interface BudgetBill extends BudgetKey { id?: string; billDate: string; taxablePaise: number; status?: string }
export interface BudgetRow extends BudgetKey {
  periodKey: string
  budgetPaise: number
  actualPaise: number
  remainingPaise: number // budget - actual; negative when over
  usedBp: number // actual / budget in basis points; 0 when there is no budget
  unbudgeted: boolean
}

/** '2026-27' (year), '2026-27-Q3' (quarter, Apr-Jun = Q1), '2026-12' (month). */
export function periodKey(date: string | Date | number, period: BudgetPeriod): string {
  const d = istDate(date)
  if (period === 'month') return d.slice(0, 7)
  const fy = fyOf(d)
  if (period === 'year') return fy
  const m = Number(d.slice(5, 7))
  return `${fy}-Q${Math.floor(((m + 8) % 12) / 3) + 1}`
}

export const budgetDocId = (k: BudgetKey, key: string): string => `${k.entityId}_${k.projectId}_${k.departmentId}_${k.headId}_${key}`
const slot = (k: BudgetKey, key: string): string => [k.entityId, k.projectId, k.departmentId, k.headId, key].join('\u0001')
const isPaise = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n)
// A cancelled or rejected bill is not spend, the same rule the bill write path uses.
const isActive = (b: BudgetBill): boolean => b.status !== 'cancelled' && b.status !== 'rejected'

export function budgetVsActual(budgets: Budget[], bills: BudgetBill[], period: BudgetPeriod): BudgetRow[] {
  const rows = new Map<string, BudgetRow>()
  const get = (k: BudgetKey, key: string): BudgetRow => {
    const s = slot(k, key)
    let r = rows.get(s)
    if (!r) {
      r = { entityId: k.entityId, projectId: k.projectId, departmentId: k.departmentId, headId: k.headId, periodKey: key, budgetPaise: 0, actualPaise: 0, remainingPaise: 0, usedBp: 0, unbudgeted: true }
      rows.set(s, r)
    }
    return r
  }
  for (const b of budgets) {
    if (!isPaise(b.amountPaise) || b.amountPaise < 0) throw new Error('budget amountPaise must be a non-negative integer')
    const r = get(b, b.periodKey)
    r.budgetPaise += b.amountPaise
    r.unbudgeted = false
  }
  for (const b of bills) {
    if (!isActive(b)) continue
    if (!isPaise(b.taxablePaise) || b.taxablePaise < 0) throw new Error('bill taxablePaise must be a non-negative integer')
    get(b, periodKey(b.billDate, period)).actualPaise += b.taxablePaise
  }
  const out = [...rows.values()]
  for (const r of out) {
    r.remainingPaise = r.budgetPaise - r.actualPaise
    r.usedBp = r.budgetPaise > 0 ? Math.round((r.actualPaise * 10_000) / r.budgetPaise) : 0
  }
  return out.sort((a, b) => slot(a, a.periodKey).localeCompare(slot(b, b.periodKey)))
}

export interface OverBudgetResult {
  result: 'ok' | OverBudget
  unbudgeted: boolean
  budgetPaise: number
  actualPaise: number // already booked, before this bill
  afterPaise: number // actual including this bill
}

/** Would booking `bill` push its budget line over? `mode` is the admin's choice: flag | approval | block. No budget: ok, unbudgeted. */
export function overBudgetCheck(
  budgets: Budget[], bills: BudgetBill[], bill: BudgetBill, period: BudgetPeriod, mode: OverBudget, excludeBillId?: string,
): OverBudgetResult {
  if (!isPaise(bill.taxablePaise) || bill.taxablePaise < 0) throw new Error('bill taxablePaise must be a non-negative integer')
  const key = periodKey(bill.billDate, period)
  const want = slot(bill, key)
  const budgetLines = budgets.filter((b) => slot(b, b.periodKey) === want)
  const others = bills.filter((b) => isActive(b) && (excludeBillId === undefined || b.id !== excludeBillId) && slot(b, periodKey(b.billDate, period)) === want)
  const actualPaise = others.reduce((n, b) => n + b.taxablePaise, 0)
  const afterPaise = actualPaise + bill.taxablePaise
  if (!budgetLines.length) return { result: 'ok', unbudgeted: true, budgetPaise: 0, actualPaise, afterPaise }
  const budgetPaise = budgetLines.reduce((n, b) => n + b.amountPaise, 0)
  return { result: afterPaise > budgetPaise ? mode : 'ok', unbudgeted: false, budgetPaise, actualPaise, afterPaise }
}
