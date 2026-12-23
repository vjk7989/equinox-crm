// Price history and the price-increase alert (R9.10), worked out from approved orders. Pure.
import type { Order } from './orders'

export type PriceAlert = { itemId: string; name: string; ratePaise: number; lastPaise: number; lastOrder: string; vendorName: string; upPct: number }
export type PricePoint = { date: string; vendorId: string; vendorName: string; orderNumber: string; ratePaise: number; gstRateBp: number; qty: number }

export const approvedAt = (order: Pick<Order, 'history' | 'createdAt'>) => [...order.history].reverse().find(entry => entry.action.startsWith('approve'))?.at ?? order.createdAt

// Oldest first; rates are before GST.
export function priceHistory(itemId: string, approved: Order[]): PricePoint[] {
  return approved.flatMap(order => order.lines.filter(line => line.itemId === itemId).map(line => ({
    date: approvedAt(order), vendorId: order.vendorId, vendorName: order.vendorName, orderNumber: order.number, ratePaise: line.ratePaise, gstRateBp: line.gstRateBp, qty: line.qty,
  }))).sort((a, b) => a.date.localeCompare(b.date))
}

// Lines priced more than pct above the latest approved rate of the same item, from any vendor.
export function priceAlerts(lines: { itemId: string; name: string; ratePaise: number }[], approved: Order[], pct: number): PriceAlert[] {
  return lines.flatMap(line => {
    const last = priceHistory(line.itemId, approved).slice(-1)[0]
    if (!last || (line.ratePaise - last.ratePaise) * 10_000 <= last.ratePaise * Math.round(pct * 100)) return []
    return [{
      itemId: line.itemId, name: line.name, ratePaise: line.ratePaise, lastPaise: last.ratePaise, lastOrder: last.orderNumber, vendorName: last.vendorName,
      upPct: Math.round(((line.ratePaise - last.ratePaise) / last.ratePaise) * 1000) / 10,
    }]
  })
}
