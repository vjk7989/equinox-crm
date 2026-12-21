// Which stored rows feed the tax registers, and how they become register rows. Pure and browser-safe: the export callable and the register page both use it.
import { istToday } from './receiptLib'
import { inPeriod, type GstParts, type Period, type RegBill, type RegPayout, type RegReceipt, type TdsReceipt } from './registersLib'

export type RegDoc = { id: string; data: Record<string, unknown> }
type Row = Record<string, unknown>

export const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
export const num = (value: unknown) => (Number.isFinite(value) ? Number(value) : 0)

// A stored Timestamp (or millisecond number) as an IST date; anything else gives undefined.
export function istDateOf(value: unknown): string | undefined {
  const ms = typeof value === 'number' ? value : typeof (value as { toMillis?: unknown } | null)?.toMillis === 'function' ? (value as { toMillis: () => number }).toMillis() : undefined
  return ms === undefined ? undefined : istToday(ms)
}
export const gstOf = (tax: unknown): number => { const t = (tax ?? {}) as Row; return num(t.cgst) + num(t.sgst) + num(t.igst) }
export const partsOf = (tax: unknown): GstParts => {
  const t = (tax ?? {}) as Row
  return { taxablePaise: num(t.taxable ?? t.taxablePaise), cgst: num(t.cgst), sgst: num(t.sgst), igst: num(t.igst) }
}

const label = (item: RegDoc) => text(item.data.number, 80) || item.id

// A reversal row is the cancellation of another receipt; the original carries the story.
export const receiptDocs = (docs: RegDoc[]) => docs.filter(item => !item.data.reversalOf)
export const billDocs = (docs: RegDoc[]) => docs.filter(item => item.data.status !== 'cancelled' && item.data.status !== 'rejected')

export function gstOutputRows(receipts: RegDoc[]): RegReceipt[] {
  return receipts.filter(item => !item.data.opening && item.data.tax && (item.data.status === 'active' || item.data.status === 'cancelled')).map(item => ({
    id: label(item), date: text(item.data.receivedOn, 10),
    ...(item.data.status === 'cancelled' && istDateOf(item.data.cancelledAt) ? { cancelledOn: istDateOf(item.data.cancelledAt) } : {}), tax: partsOf(item.data.tax),
  }))
}
export const untaxedReceiptCount = (receipts: RegDoc[], period: Period) => receipts.filter(item => !item.data.opening && !item.data.tax && inPeriod(text(item.data.receivedOn, 10), period)).length

// Bill GST: the taxable part is the bill's own taxablePaise, the tax comes from its tax snapshot.
export const gstInputRows = (bills: RegDoc[], vendorNames: Map<string, string> = new Map()): RegBill[] => bills.map(item => ({
  id: label(item), date: text(item.data.billDate, 10), vendor: vendorNames.get(text(item.data.vendorId, 200)) || '',
  gst: { ...partsOf({ ...((item.data.tax ?? {}) as Row), taxable: item.data.taxablePaise }) },
}))
export const tdsBillRows = (bills: RegDoc[]): RegBill[] => bills.map(item => ({ id: label(item), date: text(item.data.billDate, 10), tdsSection: text(item.data.tdsSection, 40), tdsPaise: num(item.data.tdsPaise) }))
export const tdsPayoutRows = (payouts: RegDoc[]): RegPayout[] => payouts.filter(item => item.data.status === 'paid').map(item => ({ id: label(item), date: text(item.data.paidOn, 10), tdsSection: text(item.data.tdsSection, 40), tdsPaise: num(item.data.tdsPaise) }))
export const buyerTdsRows = (receipts: RegDoc[], tdsMode: string): TdsReceipt[] => receipts.filter(item => item.data.status === 'active' && item.data.mode === tdsMode)
  .map(item => ({ id: label(item), date: text(item.data.receivedOn, 10), tdsPaise: num(item.data.amountPaise), challan: text(item.data.reference, 100), is26QB: true }))
