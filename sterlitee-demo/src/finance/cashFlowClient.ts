import { cashForecast, emiSchedule, type CashForecast, type EmiRow, type OutflowItem } from '../../functions/src/crm/cashFlowLib'
import { toPaise } from '../../functions/src/crm/moneyLib'
import { callFn, forecastRows, useCollection, type Row, type TaxContext } from '../crm/receivablesClient'

export { useCollection, type Row } from '../crm/receivablesClient'

const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
const text = (value: unknown) => (typeof value === 'string' ? value : '')

// ---- forecast ----
/** Principal plus interest repaid so far, from the repayment entries (or the principal total when a loan has none). */
const repaidOf = (loan: Row): number => (Array.isArray(loan.entries)
  ? (loan.entries as Row[]).filter(entry => entry.kind === 'repayment').reduce((sum, entry) => sum + num(entry.amountPaise) + num(entry.interestPaise), 0)
  : num(loan.repaidPaise))

/** Opening balance from bank accounts: the sum of active accounts that have one, and the oldest "as of" date. Null when none is set. */
export function openingFromAccounts(accounts: { archived: boolean; openingBalancePaise?: number; openingAsOf?: string }[]): { paise: number; asOf: string } | null {
  const set = accounts.filter(account => !account.archived && typeof account.openingBalancePaise === 'number' && account.openingAsOf)
  if (!set.length) return null
  return { paise: set.reduce((sum, account) => sum + (account.openingBalancePaise ?? 0), 0), asOf: set.map(account => account.openingAsOf ?? '').sort()[0] }
}
/** Unpaid bills, future loan instalments and planned items of live records. Past-due items are pulled into the current month by cashForecast. */
export function outflowsOf(input: { bills: Row[]; loans: Row[]; items: Row[]; today: string }): OutflowItem[] {
  const out: OutflowItem[] = []
  for (const bill of input.bills) {
    if (bill.archived === true || ['cancelled', 'rejected', 'pending-approval'].includes(text(bill.status))) continue
    const open = num(bill.netPayablePaise) - num(bill.paidPaise)
    if (open > 0 && text(bill.dueOn)) out.push({ id: `bill-${bill.id}`, dueOn: text(bill.dueOn), amountPaise: open })
  }
  for (const loan of input.loans) {
    if (loan.archived === true || !Array.isArray(loan.schedule)) continue
    const schedule = loan.schedule as EmiRow[]
    for (const row of schedule) if (row.dueOn >= input.today) out.push({ id: `loan-${loan.id}-${row.n}`, dueOn: row.dueOn, amountPaise: row.emiPaise })
    // Instalments before today minus everything repaid (principal plus interest): what is left is overdue and lands in the first month, flagged.
    const past = schedule.filter(row => row.dueOn < input.today)
    const overdue = past.reduce((sum, row) => sum + row.emiPaise, 0) - repaidOf(loan)
    if (overdue > 0) out.push({ id: `loan-${loan.id}-overdue`, dueOn: past[0].dueOn, amountPaise: overdue })
  }
  for (const item of input.items) if (item.archived !== true && text(item.dueOn)) out.push({ id: `item-${item.id}`, dueOn: text(item.dueOn), amountPaise: num(item.amountPaise) })
  return out
}

export function forecastOf(input: { today: string; horizonMonths: number; openingPaise: number; payments: Row[]; certs: Row[]; bills: Row[]; loans: Row[]; items: Row[]; tax?: TaxContext }): CashForecast {
  return cashForecast({
    today: input.today, horizonMonths: input.horizonMonths, openingPaise: input.openingPaise,
    receivables: forecastRows(input.payments, input.certs, input.tax), outflows: outflowsOf(input),
  })
}

/** Rupee text to paise; null when it is not a valid non-negative amount. */
export function rupeesToPaise(value: string): number | null {
  try { return toPaise(value) } catch { return null }
}

/** As rupeesToPaise, but a leading minus is allowed: an opening balance can be overdrawn. */
export function signedRupeesToPaise(value: string): number | null {
  const text = value.trim()
  if (!text.startsWith('-')) return rupeesToPaise(text)
  const paise = rupeesToPaise(text.slice(1))
  return paise === null ? null : -paise
}

// ---- loans ----
export type LoanForm = { id?: string; entityId: string; lender: string; principal: string; ratePercent: string; months: string; firstDueOn: string; note: string }
export type Built<TValue> = { ok: true; value: TValue } | { ok: false; error: string }

/** Rate is typed as a percent (9.5) and stored in basis points. */
export function buildLoanPayload(form: LoanForm): Built<Record<string, unknown>> {
  if (!form.lender.trim()) return { ok: false, error: 'Lender is required' }
  if (!form.entityId) return { ok: false, error: 'Choose an entity' }
  const principalPaise = rupeesToPaise(form.principal)
  if (!principalPaise) return { ok: false, error: 'Enter the loan amount' }
  const rate = Number(form.ratePercent)
  if (form.ratePercent.trim() === '' || !Number.isFinite(rate) || rate < 0) return { ok: false, error: 'Enter the yearly rate in percent' }
  const months = Number(form.months)
  if (!Number.isInteger(months) || months < 1 || months > 600) return { ok: false, error: 'Months must be 1 to 600' }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.firstDueOn)) return { ok: false, error: 'Enter the first due date' }
  const annualRateBp = Math.round(rate * 100)
  try { emiSchedule({ principalPaise, annualRateBp, months, firstDueOn: form.firstDueOn }) } catch (error) { return { ok: false, error: error instanceof Error ? error.message : 'Loan is not valid' } }
  return { ok: true, value: { ...(form.id ? { id: form.id } : {}), entityId: form.entityId, lender: form.lender.trim(), principalPaise, annualRateBp, months, firstDueOn: form.firstDueOn, note: form.note.trim() } }
}

export type EntryForm = { loanId: string; kind: 'disbursement' | 'repayment'; amount: string; interest: string; on: string; reference: string }
export function buildEntryPayload(form: EntryForm): Built<Record<string, unknown>> {
  const amountPaise = rupeesToPaise(form.amount)
  if (!amountPaise) return { ok: false, error: 'Enter the amount' }
  const interest = form.kind === 'repayment' && form.interest.trim() ? rupeesToPaise(form.interest) : 0
  if (interest === null) return { ok: false, error: 'Enter the interest as an amount' }
  if (!form.on) return { ok: false, error: 'Enter the date' }
  return { ok: true, value: { loanId: form.loanId, kind: form.kind, amountPaise, ...(form.kind === 'repayment' ? { interestPaise: interest } : {}), on: form.on, reference: form.reference.trim() } }
}

export type ItemForm = { id?: string; entityId: string; label: string; amount: string; dueOn: string; note: string }
export function buildItemPayload(form: ItemForm): Built<Record<string, unknown>> {
  if (!form.label.trim()) return { ok: false, error: 'Label is required' }
  if (!form.entityId) return { ok: false, error: 'Choose an entity' }
  const amountPaise = rupeesToPaise(form.amount)
  if (!amountPaise) return { ok: false, error: 'Enter the amount' }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.dueOn)) return { ok: false, error: 'Enter the due date' }
  return { ok: true, value: { ...(form.id ? { id: form.id } : {}), entityId: form.entityId, label: form.label.trim(), amountPaise, dueOn: form.dueOn, note: form.note.trim() } }
}

/** Next instalment on or after today, and what is still owed. */
export const loanSummary = (loan: Row, today: string) => ({
  outstandingPaise: num(loan.outstandingPaise),
  next: (Array.isArray(loan.schedule) ? (loan.schedule as EmiRow[]) : []).find(row => row.dueOn >= today) ?? null,
})

// ---- callables ----
export const saveLoan = (payload: Record<string, unknown>) => callFn<{ id: string }>('loanSave', payload)
export const archiveLoan = (id: string, archived: boolean) => callFn('loanArchive', { id, archived })
export const addLoanEntry = (payload: Record<string, unknown>) => callFn<{ entryId: string; outstandingPaise: number }>('loanEntryAdd', payload)
export const saveCashItem = (payload: Record<string, unknown>) => callFn<{ id: string }>('cashItemSave', payload)
export const archiveCashItem = (id: string, archived: boolean) => callFn('cashItemSave', { id, archived })
