import { dateWindow } from './recordConfig'

type Row = Record<string, any>
export type PaymentInput = { amount: number; mode: string; reference: string; date: string }

export const MAX_REFERENCE = 60
/** What is still to be received on a milestone. */
const rupees = (value: number) => Math.round(value * 100) / 100
export const balanceOf = (row: Row): number => Math.max(0, rupees((Number(row.amount) || 0) - (Number(row.paid) || 0)))

/** First problem with the entered payment, or '' when it can be reviewed. */
export function paymentProblem(row: Row, input: PaymentInput, now = new Date()): string {
  const balance = balanceOf(row)
  if (!Number.isFinite(input.amount) || input.amount < 0.01) return 'Enter the amount received'
  if (Math.abs(input.amount * 100 - Math.round(input.amount * 100)) > 1e-6) return 'Amount can have at most two decimals'
  if (Math.round(input.amount * 100) > Math.round(balance * 100)) return `Amount is more than the balance due (${balance.toLocaleString('en-IN', { maximumFractionDigits: 2 })})`
  if (!input.mode) return 'Choose the payment mode'
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date) || Number.isNaN(new Date(input.date).getTime()) || new Date(`${input.date}T00:00:00Z`).toISOString().slice(0, 10) !== input.date) return 'Enter the date received'
  if (input.date > dateWindow(now).min) return 'Date received cannot be in the future'
  if (input.reference.trim().length > MAX_REFERENCE) return `Reference can be at most ${MAX_REFERENCE} characters`
  return ''
}

/** Fields to write: the amount is added to what was already paid; fully paid becomes Paid, otherwise the milestone stays Due (or Overdue). */
export function paymentChanges(row: Row, input: PaymentInput, now = new Date()): Row {
  const paid = rupees((Number(row.paid) || 0) + input.amount)
  const full = paid >= (Number(row.amount) || 0) - 0.005
  const overdue = String(row.due ?? '') !== '' && new Date(row.due).getTime() < now.getTime()
  return { paid, status: full ? 'Paid' : overdue ? 'Overdue' : 'Due', mode: input.mode, reference: input.reference.trim(), paidOn: new Date(`${input.date}T12:00:00+05:30`).toISOString() }
}

/** The values to write back to undo a recorded payment. */
export const paymentUndo = (row: Row): Row => ({ paid: Number(row.paid) || 0, status: row.status, mode: row.mode, reference: row.reference ?? '', paidOn: row.paidOn ?? '' })
