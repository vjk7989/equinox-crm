// How each vendor has delivered (R9.10), from orders and receipts. Values are at order rates, before GST. Pure.
import type { Grn } from './grn'
import type { Order } from './orders'
import { lineAmount, takenOf } from './procLib'

export type VendorPerformance = {
  vendorId: string; vendorName: string; orders: number; orderedPaise: number; receivedPaise: number; acceptedPaise: number
  receipts: number; onTime: number; overdue: number
}

export function vendorPerformance(orders: (Order & { id: string })[], receipts: Grn[], today: string): VendorPerformance[] {
  const out = new Map<string, VendorPerformance>()
  for (const order of orders) {
    const mine = receipts.filter(receipt => receipt.orderId === order.id && receipt.status !== 'cancelled')
    // An order never approved and never delivered against says nothing about the vendor.
    if (order.status !== 'approved' && !mine.length) continue
    const row = out.get(order.vendorId) ?? { vendorId: order.vendorId, vendorName: order.vendorName, orders: 0, orderedPaise: 0, receivedPaise: 0, acceptedPaise: 0, receipts: 0, onTime: 0, overdue: 0 }
    out.set(order.vendorId, row)
    row.orders += 1
    row.orderedPaise += order.taxablePaise
    for (const receipt of mine.filter(found => found.status === 'inspected')) {
      row.receipts += 1
      if (receipt.receivedOn <= order.deliveryDate) row.onTime += 1
      for (const line of receipt.lines) {
        const rate = order.lines.find(found => found.itemId === line.itemId)?.ratePaise ?? 0
        row.receivedPaise += line.receivedQty ? lineAmount(line.receivedQty, rate) : 0
        row.acceptedPaise += line.acceptedQty ? lineAmount(line.acceptedQty, rate) : 0
      }
    }
    // Past its date with something still to come.
    const taken = takenOf(mine)
    if (order.status !== 'cancelled' && order.deliveryDate < today && order.lines.some(line => (taken.get(line.itemId) ?? 0) < Math.round(line.qty * 1000))) row.overdue += 1
  }
  return [...out.values()].sort((a, b) => a.vendorName.localeCompare(b.vendorName))
}
