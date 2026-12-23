import { isClosed, owedPaise, type taxContext } from '../../functions/src/crm/taxSnapshot'
import { httpsCallable } from 'firebase/functions'
import { functions } from '../firebase'
import { dateWindow } from './recordConfig'

type Row = Record<string, any>
export type PaymentInput = { amount: number; mode: string; reference: string; date: string }

export const MAX_REFERENCE = 60
export const TDS_MODE = 'TDS (26QB)'
/** What is still to be received on a milestone. */
const rupees = (value: number) => Math.round(value * 100) / 100
export const balanceOf = (row: Row, tax?: ReturnType<typeof taxContext>): number => (isClosed(row) ? 0
  : tax ? owedPaise(row, tax.finance, tax.taxableCharges) / 100 : Math.max(0, rupees((Number(row.amount) || 0) - (Number(row.paid) || 0))))

/** First problem with the entered payment, or '' when it can be reviewed. */
export function paymentProblem(row: Row, input: PaymentInput, now = new Date(), tax?: ReturnType<typeof taxContext>): string {
  const balance = balanceOf(row, tax)
  if (!Number.isFinite(input.amount) || input.amount < 0.01) return 'Enter the amount received'
  if (Math.abs(input.amount * 100 - Math.round(input.amount * 100)) > 1e-6) return 'Amount can have at most two decimals'
  if (Math.round(input.amount * 100) > Math.round(balance * 100)) return `Amount is more than the balance due (₹${balance.toLocaleString('en-IN', { maximumFractionDigits: 2 })})`
  if (!input.mode) return 'Choose the payment mode'
  if (!String(row.bookingId ?? '').trim()) return 'This milestone is not linked to a booking, so a receipt cannot be recorded'
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date) || Number.isNaN(new Date(input.date).getTime()) || new Date(`${input.date}T00:00:00Z`).toISOString().slice(0, 10) !== input.date) return 'Enter the date received'
  if (input.date > dateWindow(now).min) return 'Date received cannot be in the future'
  if (input.reference.trim().length > MAX_REFERENCE) return `Reference can be at most ${MAX_REFERENCE} characters`
  if (input.mode === TDS_MODE && !input.reference.trim()) return 'Enter the challan number for TDS'
  return ''
}

/** What the recordReceipt callable takes: the server numbers the receipt, spreads it over the booking's open rows and updates them. */
export const receiptRequest = (row: Row, input: PaymentInput) => ({ bookingId: String(row.bookingId ?? ''), amount: input.amount, mode: input.mode, reference: input.reference.trim(), receivedOn: input.date })

export async function submitReceipt(row: Row, input: PaymentInput): Promise<{ number: string }> {
  const response = await httpsCallable(functions, 'recordReceipt')(receiptRequest(row, input))
  return { number: String((response.data as { number?: unknown } | null)?.number ?? '') }
}
