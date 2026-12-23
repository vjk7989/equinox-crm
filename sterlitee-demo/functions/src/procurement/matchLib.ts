// The three-way match (R9.8): a bill against its purchase order and the goods accepted on the receipts it names.
import type { Firestore, Transaction } from 'firebase-admin/firestore'
import { HttpsError } from 'firebase-functions/v2/https'
import { gstOnTaxable } from '../crm/taxLib'
import type { Grn } from './grn'
import type { Order } from './orders'
import { lineAmount, type ProcSettings } from './procLib'

const MAX_RECEIPTS = 50

export type Receipted = Grn & { id: string }
type Claim = { vendorId: string; entityId: string; projectId: string; taxablePaise: number; tax: { cgst: number; sgst: number; igst: number } }

export function receiptIds(raw: unknown): string[] {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw) || raw.length > MAX_RECEIPTS || raw.some(id => typeof id !== 'string' || !id || id.includes('/'))) throw new HttpsError('invalid-argument', 'Goods receipts are not valid')
  return [...new Set(raw as string[])]
}

export async function readClaim(tx: Transaction, db: Firestore, poId: string, grnIds: string[]): Promise<{ order: Order; receipts: Receipted[] }> {
  const order = (await tx.get(db.doc(`purchase_orders/${poId}`))).data() as Order | undefined
  if (!order) throw new HttpsError('not-found', 'Purchase order not found')
  const receipts = await Promise.all(grnIds.map(async id => {
    const found = (await tx.get(db.doc(`grns/${id}`))).data() as Grn | undefined
    if (!found || found.orderId !== poId || found.status === 'cancelled') throw new HttpsError('invalid-argument', 'A goods receipt does not belong to this order')
    return { id, ...found }
  }))
  return { order, receipts }
}

export const holdWords = (reasons: string[], duplicateNote: string) => [...reasons, duplicateNote].filter(Boolean).join('. ')

// Why the bill does not match; empty when it does. `free` are the receipts this bill may claim.
export function matchBill(billId: string, bill: Claim, order: Order, receipts: Receipted[], interState: boolean, settings: ProcSettings): { reasons: string[]; free: Receipted[] } {
  const reasons: string[] = []
  if (order.status !== 'approved') reasons.push('The order is not approved')
  if (order.vendorId !== bill.vendorId) reasons.push('The vendor differs from the order')
  if (order.entityId !== bill.entityId || order.projectId !== bill.projectId) reasons.push('The company or project differs from the order')
  const free = receipts.filter(receipt => !receipt.billId || receipt.billId === billId)
  if (!receipts.length) reasons.push('No goods receipt is named')
  if (free.length < receipts.length) reasons.push('A goods receipt is already billed')
  if (free.some(receipt => receipt.status !== 'inspected')) reasons.push('A goods receipt is not inspected yet')
  let taxable = 0
  let gst = 0
  let lines = 0
  for (const receipt of free.filter(row => row.status === 'inspected')) {
    for (const line of receipt.lines) {
      const ordered = order.lines.find(row => row.itemId === line.itemId)
      if (!ordered || !line.acceptedQty) continue
      const amount = lineAmount(line.acceptedQty, ordered.ratePaise)
      const tax = gstOnTaxable(amount, ordered.gstRateBp, interState)
      taxable += amount
      gst += tax.cgst + tax.sgst + tax.igst
      lines += 1
    }
  }
  // A paisa a line for rounding: the bill rounds once on its total, the order line by line.
  const most = (value: number) => Math.floor((value * (100 + settings.amountTolerancePct)) / 100 + 1e-6) + lines
  const least = (value: number) => Math.ceil((value * (100 - settings.amountTolerancePct)) / 100 - 1e-6) - lines
  const billedGst = bill.tax.cgst + bill.tax.sgst + bill.tax.igst
  if (bill.taxablePaise > most(taxable)) reasons.push('The amount is more than the goods accepted')
  if (billedGst > most(gst)) reasons.push('The GST is more than on the goods accepted')
  // Two-sided: a short bill would still use up the receipt, so someone has to accept it.
  if (lines && bill.taxablePaise < least(taxable)) reasons.push('The amount is less than the goods received')
  return { reasons, free }
}
