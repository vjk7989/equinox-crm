// R9.10 reads, computed when asked.
import { getFirestore } from 'firebase-admin/firestore'
import { onCall, type CallableRequest } from 'firebase-functions/v2/https'
import { istToday } from '../crm/receiptLib'
import { requireActor } from '../hr/auth'
import type { Grn } from './grn'
import type { Order } from './orders'
import { vendorPerformance } from './performanceLib'
import { priceHistory } from './priceLib'
import { caller, dataOf, idOf, type Need } from './store'

const signedIn = async (request: CallableRequest<unknown>, need: Need) => {
  const db = getFirestore()
  return caller(await requireActor(db, request), need)
}

// Request: { itemId }.
export const procPriceHistory = onCall(async request => {
  const { db } = await signedIn(request, 'view')
  const itemId = idOf(dataOf(request).itemId, 'Item')
  const approved = (await db.collection('purchase_orders').where('status', '==', 'approved').get()).docs.map(snap => snap.data() as Order)
  return { rows: priceHistory(itemId, approved) }
})

export const procVendorPerformance = onCall(async request => {
  const { db } = await signedIn(request, 'view')
  const [orders, receipts] = await Promise.all([db.collection('purchase_orders').get(), db.collection('grns').get()])
  return { rows: vendorPerformance(orders.docs.map(snap => ({ id: snap.id, ...(snap.data() as Order) })), receipts.docs.map(snap => snap.data() as Grn), istToday()) }
})
