// Goods receipts (R9.6). A receipt is recorded, then inspected; only what is accepted enters stock.
import type { Firestore, Transaction } from 'firebase-admin/firestore'
import { getFirestore } from 'firebase-admin/firestore'
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https'
import { istToday } from '../crm/receiptLib'
import { loadFinanceContext } from '../finance/financeAccess'
import { nextNumber } from '../numbering'
import { requireActor } from '../hr/auth'
import type { Order } from './orders'
import { allowedMilli, milli, takenOf, validQty, type Receipt } from './procLib'
import { stamp } from './requisitions'
import { planMoves, type Move } from './stockLib'
import { bad, caller, dataOf, dateOf, idOf, refused, sameRev, text, type History, type Row, type Need } from './store'

type GrnLine = { itemId: string; name: string; unitId: string; categoryId: string; receivedQty: number; acceptedQty: number; reason: string }
export type Grn = Omit<Receipt, 'lines'> & {
  number: string; billId?: string; orderId: string; orderNumber: string; vendorId: string; vendorName: string; projectId: string; entityId: string; storeId: string
  receivedOn: string; challanNo: string; note: string; lines: GrnLine[]; version: number; history: History[]; createdBy: string; createdAt: string
}

const signedIn = async (request: CallableRequest<unknown>, need: Need) => {
  const db = getFirestore()
  return caller(await requireActor(db, request), need)
}

const approvedOrder = async (tx: Transaction, db: Firestore, orderId: string): Promise<Order> => {
  const order = (await tx.get(db.doc(`purchase_orders/${orderId}`))).data() as Order | undefined
  if (order?.status !== 'approved') throw refused('Goods can be received only against an approved order')
  return order
}
const readGrn = async (tx: Transaction, db: Firestore, id: string, version: unknown): Promise<Grn> => {
  const found = (await tx.get(db.doc(`grns/${id}`))).data() as Grn | undefined
  if (!found) throw new HttpsError('not-found', 'Goods receipt not found')
  sameRev(found, version)
  return found
}
const linesBy = (raw: unknown): Map<string, Row> => {
  if (!Array.isArray(raw) || !raw.length) throw bad('Give at least one line')
  const rows = new Map((raw as Row[]).map(row => [String(row?.itemId), row]))
  if (rows.size !== raw.length) throw bad('Each item goes on one line')
  return rows
}

// Request: { id?, version?, orderId, storeId, receivedOn, challanNo?, note?, lines: [{ itemId, qty }] }. Editable until inspected.
export const procGrnSave = onCall(async request => {
  const { db, actor, settings } = await signedIn(request, 'store')
  const data = dataOf(request)
  const ref = data.id ? db.doc(`grns/${idOf(data.id, 'Goods receipt')}`) : db.collection('grns').doc()
  const orderId = idOf(data.orderId, 'Purchase order')
  const receivedOn = dateOf(data.receivedOn, 'Received date')
  if (receivedOn > istToday()) throw bad('Goods cannot be received in the future')
  const given = linesBy(data.lines)
  const ctx = await loadFinanceContext(db)
  return db.runTransaction(async tx => {
    const old = data.id ? await readGrn(tx, db, ref.id, data.version) : undefined
    if (old && (old.status !== 'received' || old.orderId !== orderId || old.billId)) throw refused('This receipt can no longer be changed')
    if (!settings.stores.some(store => store.id === data.storeId && (store.active || store.id === old?.storeId))) throw bad('Store is not valid')
    const order = await approvedOrder(tx, db, orderId)
    const others = (await tx.get(db.collection('grns').where('orderId', '==', orderId))).docs.filter(snap => snap.id !== ref.id).map(snap => snap.data() as Grn)
    const taken = takenOf(others)
    const lines = [...given].map(([itemId, row]): GrnLine => {
      const ordered = order.lines.find(line => line.itemId === itemId)
      if (!ordered) throw refused('An item is not on the order')
      if (!validQty(row.qty)) throw bad('Give a quantity for every line')
      if ((taken.get(itemId) ?? 0) + milli(row.qty) > allowedMilli(ordered.qty, settings)) throw refused(`More ${ordered.name} than was ordered`)
      return { itemId, name: ordered.name, unitId: ordered.unitId, categoryId: ordered.categoryId, receivedQty: row.qty, acceptedQty: 0, reason: '' }
    })
    const number = old?.number ?? await nextNumber(tx, ctx.entities.find(entity => entity.id === order.entityId) ?? ctx.entities[0], 'grn', istToday(), order.projectId)
    const version = (old?.version ?? 0) + 1
    const now = new Date().toISOString()
    tx.set(ref, {
      number, orderId, orderNumber: order.number, vendorId: order.vendorId, vendorName: order.vendorName, projectId: order.projectId, entityId: order.entityId,
      storeId: data.storeId, receivedOn, challanNo: data.challanNo === undefined ? old?.challanNo ?? '' : text(data.challanNo, 60), note: data.note === undefined ? old?.note ?? '' : text(data.note, 500), lines, status: 'received', version,
      history: [...(old?.history ?? []), stamp(actor.email, old ? 'edit' : 'receive')], createdBy: old?.createdBy ?? actor.email, createdAt: old?.createdAt ?? now,
    })
    // Two receipts, or a receipt and an amendment, cannot both work from the same order.
    tx.update(db.doc(`purchase_orders/${orderId}`), { receivedAt: now })
    return { id: ref.id, number, version }
  })
})

// Request: { id, version, lines: [{ itemId, acceptedQty, reason? }] }, one for every line received.
export const procGrnInspect = onCall(async request => {
  const { db, actor, settings } = await signedIn(request, 'store')
  const data = dataOf(request)
  const id = idOf(data.id, 'Goods receipt')
  const given = linesBy(data.lines)
  return db.runTransaction(async tx => {
    const found = await readGrn(tx, db, id, data.version)
    if (found.status !== 'received') throw refused('This receipt has already been inspected or cancelled')
    await approvedOrder(tx, db, found.orderId)
    if (given.size !== found.lines.length) throw bad('Inspect every line')
    const lines = found.lines.map((line): GrnLine => {
      const row = given.get(line.itemId)
      const accepted = row?.acceptedQty
      if (accepted !== 0 && !validQty(accepted)) throw bad(`Give the accepted quantity of ${line.name}`)
      if (accepted > line.receivedQty) throw bad(`More ${line.name} accepted than received`)
      const reason = text(row!.reason, 500)
      if (accepted < line.receivedQty && !reason) throw bad(`Say why some ${line.name} is rejected`)
      return { ...line, acceptedQty: accepted, reason }
    })
    const write = await planMoves(tx, db, settings, actor.email, lines.filter(line => line.acceptedQty > 0).map((line): Move => ({
      id: `grn-${id}-${line.itemId}`, storeId: found.storeId, itemId: line.itemId, name: line.name, unitId: line.unitId, qty: line.acceptedQty,
      kind: 'receipt', ref: found.number, projectId: found.projectId, date: found.receivedOn, note: '',
    })))
    write()
    tx.update(db.doc(`grns/${id}`), { lines, status: 'inspected', version: found.version + 1, history: [...found.history, stamp(actor.email, 'inspect')] })
    tx.update(db.doc(`purchase_orders/${found.orderId}`), { receivedAt: new Date().toISOString() })
    return { id, version: found.version + 1 }
  })
})

// Request: { id, version, reason }. Accepted goods leave stock again by new moves, if they are still there.
export const procGrnCancel = onCall(async request => {
  const { db, actor, settings } = await signedIn(request, 'store')
  const data = dataOf(request)
  const id = idOf(data.id, 'Goods receipt')
  const reason = text(data.reason, 500)
  if (!reason) throw bad('Give a reason')
  return db.runTransaction(async tx => {
    const found = await readGrn(tx, db, id, data.version)
    if (found.status === 'cancelled') throw refused('It is already cancelled')
    if (found.billId) throw refused('This receipt is billed: cancel the bill first')
    const entered = found.status === 'inspected' ? found.lines.filter(line => line.acceptedQty > 0) : []
    const write = await planMoves(tx, db, settings, actor.email, entered.map((line): Move => ({
      id: `rev-grn-${id}-${line.itemId}`, storeId: found.storeId, itemId: line.itemId, name: line.name, unitId: line.unitId, qty: -line.acceptedQty,
      kind: 'reversal', ref: found.number, projectId: found.projectId, date: istToday(), note: reason,
    })))
    write()
    tx.update(db.doc(`grns/${id}`), { status: 'cancelled', version: found.version + 1, history: [...found.history, stamp(actor.email, 'cancel', reason)] })
    tx.update(db.doc(`purchase_orders/${found.orderId}`), { receivedAt: new Date().toISOString() })
    return { id, version: found.version + 1 }
  })
})
