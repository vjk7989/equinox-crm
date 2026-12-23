// Purchase orders and their amendments (R9.5). Every revision is kept, one document each under the order; a changed vendor, line or amount needs approval again.
import type { Firestore, Transaction } from 'firebase-admin/firestore'
import { getFirestore } from 'firebase-admin/firestore'
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https'
import { registerApproval } from '../approvalRegistry'
import { isInterState } from '../crm/payablesLib'
import { istToday } from '../crm/receiptLib'
import { gstOnTaxable } from '../crm/taxLib'
import { submitServerApproval } from '../crmApprovals'
import { loadFinanceContext } from '../finance/financeAccess'
import { nextNumber } from '../numbering'
import { requireActor } from '../hr/auth'
import { priceAlerts, type PriceAlert } from './priceLib'
import { kycStateOf } from './vendorKycLib'
import { lineAmount, MAX_LINES, MAX_PAISE, ORDER_APPROVAL, ORDER_CHAIN, allowedMilli, overRequisition, sanitizeProcSettings, validQty, validRate, type ProcSettings } from './procLib'
import { stamp, type Requisition } from './requisitions'
import type { Rfq } from './rfq'
import { bad, caller, closeStale, standing, takenAgainst, dataOf, dateOf, idOf, refused, sameRev, settingsRef, text, vendorOf, type History, type Row, type Need } from './store'

type OrderLine = { itemId: string; name: string; unitId: string; categoryId: string; qty: number; ratePaise: number; gstRateBp: number; amountPaise: number }
type Terms = { vendorId: string; vendorName: string; rfqId: string; lines: OrderLine[]; taxablePaise: number; tax: { cgst: number; sgst: number; igst: number }; totalPaise: number; terms: string; deliveryDate: string }
export type Order = Terms & {
  number: string; requisitionId: string; projectId: string; entityId: string; categoryIds: string[]
  status: 'draft' | 'pending-approval' | 'approved' | 'rejected' | 'cancelled'; approvalId?: string; revision: number
  // What the approval band is chosen on: every live order on the requisition, this one included. Set on submit.
  bandAmount?: number
  // Who the last approval was for: only that vendor is excused from a KYC rule added since.
  approvedVendorId?: string
  // Items priced above the last approved order, worked out on save and again on submit.
  priceAlerts?: PriceAlert[]
  version: number; history: History[]; createdBy: string; createdAt: string
}


const signedIn = async (request: CallableRequest<unknown>, need: Need) => {
  const db = getFirestore()
  return caller(await requireActor(db, request), need)
}

// Read inside the transaction: the requisition must still be approved and hold this order beside every other live one.
async function fits(tx: Transaction, db: Firestore, orderId: string, order: Pick<Order, 'requisitionId' | 'lines' | 'taxablePaise'>, settings: ProcSettings): Promise<{ requisition: Requisition; others: Order[] }> {
  const requisition = (await tx.get(db.doc(`requisitions/${order.requisitionId}`))).data() as Requisition | undefined
  if (requisition?.status !== 'approved') throw refused('A purchase order needs an approved requisition')
  const others: Order[] = []
  for (const snap of (await tx.get(db.collection('purchase_orders').where('requisitionId', '==', order.requisitionId))).docs) {
    const other = snap.data() as Order
    if (snap.id !== orderId && await standing(tx, db, snap.id, other.status)) others.push(other)
  }
  const problem = overRequisition(requisition, [...others, order], settings)
  if (problem) throw refused(problem)
  return { requisition, others }
}

const alertsFor = async (db: Firestore, id: string, lines: OrderLine[], settings: ProcSettings) => {
  const approved = (await db.collection('purchase_orders').where('status', '==', 'approved').get()).docs.filter(snap => snap.id !== id).map(snap => snap.data() as Order)
  return priceAlerts(lines, approved, settings.priceAlertPct)
}

// Only when the admin asks for it; vendors already in use stay usable until then.
async function needsKyc(db: Firestore, vendorId: string, settings: ProcSettings) {
  if (!settings.requireVendorKyc) return
  const [vendor, kyc] = await Promise.all([db.doc(`crm_vendors/${vendorId}`).get(), db.doc(`vendor_kyc/${vendorId}`).get()])
  if (kycStateOf(vendor.data() ?? {}, kyc.data()) !== 'approved') throw refused('This vendor needs approved KYC before a new order')
}

// Field by field: a stored map does not keep its key order.
const priced = (order: Terms) => JSON.stringify([order.vendorId, order.totalPaise, order.lines.map(line => [line.itemId, line.qty, line.ratePaise, line.gstRateBp])])

// Request: { id?, version?, requisitionId, vendorId, rfqId?, deliveryDate, terms?, lines: [{ itemId, qty, ratePaise, gstRateBp }] }.
export const procOrderSave = onCall(async request => {
  const { db, actor, settings } = await signedIn(request, 'buy')
  const data = dataOf(request)
  const ref = data.id ? db.doc(`purchase_orders/${idOf(data.id, 'Purchase order')}`) : db.collection('purchase_orders').doc()
  const requisitionId = idOf(data.requisitionId, 'Requisition')
  const vendor = await vendorOf(db, data.vendorId)
  const deliveryDate = dateOf(data.deliveryDate, 'Delivery date')
  const ctx = await loadFinanceContext(db)
  const interState = isInterState(vendor.state, ctx.finance.tax.homeState)
  if (!Array.isArray(data.lines) || !data.lines.length || data.lines.length > MAX_LINES) throw bad(`Give 1 to ${MAX_LINES} lines`)
  const given = data.lines as Row[]
  return db.runTransaction(async tx => {
    const old = data.id ? (await tx.get(ref)).data() as Order | undefined : undefined
    if (data.id && !old) throw new HttpsError('not-found', 'Purchase order not found')
    if (old) {
      sameRev(old, data.version)
      if (old.status === 'pending-approval') throw refused('This order is waiting for approval')
      if (old.status === 'cancelled') throw refused('This order is cancelled')
      if (old.requisitionId !== requisitionId) throw refused('The requisition of an order cannot change')
    }
    const asked = (await tx.get(db.doc(`requisitions/${requisitionId}`))).data() as Requisition | undefined
    const rfqId = data.rfqId === undefined ? old?.rfqId ?? '' : data.rfqId ? idOf(data.rfqId, 'Quote request') : ''
    if (rfqId) {
      const rfq = (await tx.get(db.doc(`rfqs/${rfqId}`))).data() as Rfq | undefined
      if (rfq?.requisitionId !== requisitionId || rfq.status !== 'awarded' || rfq.selection?.vendorId !== vendor.id) throw refused('The order must go to the vendor chosen in that quote request')
    }
    const tax = { cgst: 0, sgst: 0, igst: 0 }
    const lines = given.map((value, index): OrderLine => {
      const line = asked?.lines.find(row => row.itemId === value?.itemId)
      if (!line) throw refused('An item is not on the requisition')
      if (given.findIndex(other => other?.itemId === value.itemId) !== index) throw bad('Each item goes on one line')
      const gstRateBp = value.gstRateBp ?? 0
      if (!validQty(value.qty) || !validRate(value.ratePaise)) throw bad('Give a quantity and a rate for every line')
      if (!Number.isInteger(gstRateBp) || (gstRateBp as number) < 0 || (gstRateBp as number) > 10_000) throw bad('GST rate must be 0 to 10000 basis points')
      const amountPaise = lineAmount(value.qty, value.ratePaise)
      const gst = gstOnTaxable(amountPaise, gstRateBp as number, interState)
      tax.cgst += gst.cgst
      tax.sgst += gst.sgst
      tax.igst += gst.igst
      return { itemId: line.itemId, name: line.name, unitId: line.unitId, categoryId: line.categoryId, qty: value.qty, ratePaise: value.ratePaise, gstRateBp: gstRateBp as number, amountPaise }
    })
    const taxablePaise = lines.reduce((sum, line) => sum + line.amountPaise, 0)
    const totalPaise = taxablePaise + tax.cgst + tax.sgst + tax.igst
    if (totalPaise > MAX_PAISE) throw bad('The total is too large')
    const terms: Terms = { vendorId: vendor.id, vendorName: vendor.name, rfqId, lines, taxablePaise, tax, totalPaise, terms: data.terms === undefined ? old?.terms ?? '' : text(data.terms, 2000), deliveryDate }
    if (!old || old.vendorId !== vendor.id) await needsKyc(db, vendor.id, settings)
    const alerts = await alertsFor(db, ref.id, lines, settings)
    const { requisition } = await fits(tx, db, ref.id, { requisitionId, lines, taxablePaise }, settings)
    const taken = old ? await takenAgainst(tx, db, ref.id) : new Map<string, number>()
    for (const [itemId, qty] of taken) {
      if (!qty) continue
      if (vendor.id !== old!.vendorId) throw refused('Goods have been received from the vendor on this order')
      const line = lines.find(row => row.itemId === itemId)
      if (!line || qty > allowedMilli(line.qty, settings)) throw refused('The order cannot go below what has been received')
    }
    const entity = ctx.entities.find(item => item.id === requisition.entityId) ?? ctx.entities[0]
    const number = old?.number ?? await nextNumber(tx, entity, 'po', istToday(), requisition.projectId)
    const revision = (old?.revision ?? 0) + 1
    const version = (old?.version ?? 0) + 1
    // Only a delivery date or wording change leaves an approval standing.
    const status = old?.status === 'approved' && priced(old) === priced(terms) ? 'approved' : 'draft'
    const now = new Date().toISOString()
    tx.set(ref, {
      ...terms, priceAlerts: alerts, number, requisitionId, projectId: requisition.projectId, entityId: requisition.entityId, categoryIds: [...new Set(lines.map(line => line.categoryId))],
      status, ...(status === 'approved' && old?.approvalId ? { approvalId: old.approvalId } : {}), ...(old?.approvedVendorId ? { approvedVendorId: old.approvedVendorId } : {}), revision, version,
      history: [...(old?.history ?? []), stamp(actor.email, old ? 'amend' : 'create')], createdBy: old?.createdBy ?? actor.email, createdAt: old?.createdAt ?? now,
    })
    tx.set(db.doc(`purchase_orders/${ref.id}/versions/${revision}`), { ...terms, revision, at: now, by: actor.email })
    // Two orders on one requisition cannot both take what is left.
    tx.update(db.doc(`requisitions/${requisitionId}`), { orderedAt: now })
    return { id: ref.id, number, version, status, priceAlerts: alerts }
  })
})

// Request: { id, version }. Sends a draft for approval; if the approval cannot be raised it stays a draft.
export const procOrderSubmit = onCall(async request => {
  const { db, actor } = await signedIn(request, 'buy')
  const data = dataOf(request)
  const id = idOf(data.id, 'Purchase order')
  const ref = db.doc(`purchase_orders/${id}`)
  const found = await db.runTransaction(async tx => {
    const old = (await tx.get(ref)).data() as Order | undefined
    if (!old) throw new HttpsError('not-found', 'Purchase order not found')
    sameRev(old, data.version)
    if (old.status !== 'draft') throw refused('Only a draft can be sent for approval')
    const settings = sanitizeProcSettings((await tx.get(settingsRef(db))).data())
    const { others } = await fits(tx, db, id, old, settings)
    if (old.approvedVendorId !== old.vendorId) await needsKyc(db, old.vendorId, settings)
    const alerts = await alertsFor(db, id, old.lines, settings)
    const bandAmount = others.reduce((sum, order) => sum + order.totalPaise, old.totalPaise)
    const close = await closeStale(tx, db, ORDER_APPROVAL, id, actor.email)
    close()
    tx.update(ref, { status: 'pending-approval', bandAmount, priceAlerts: alerts, version: old.version + 1, history: [...old.history, stamp(actor.email, 'submit')] })
    return { ...old, bandAmount, priceAlerts: alerts }
  })
  try {
    const approval = await submitServerApproval(db, { type: ORDER_APPROVAL, subjectId: id, amount: found.totalPaise, requestedBy: actor.email, summary: `Purchase order ${found.number} to ${found.vendorName}, revision ${found.revision}; all orders on this requisition: Rs ${(found.bandAmount / 100).toFixed(2)}${found.priceAlerts.map(alert => `; ${alert.name} up ${alert.upPct}% on ${alert.lastOrder}`).join('')}` })
    await ref.update({ approvalId: approval.id })
    return { id, approvalId: approval.id, version: found.version + 1 }
  } catch (error) {
    await ref.update({ status: 'draft' })
    throw error
  }
})

// Request: { id }. Every revision of an order, oldest first.
export const procOrderVersions = onCall(async request => {
  const { db } = await signedIn(request, 'view')
  const id = idOf(dataOf(request).id, 'Purchase order')
  const rows = (await db.collection(`purchase_orders/${id}/versions`).get()).docs.map(snap => snap.data() as Terms & { revision: number })
  return { rows: rows.sort((a, b) => a.revision - b.revision) }
})

// Request: { id, version, reason }. A cancelled order stays on record and frees its quantity.
export const procOrderCancel = onCall(async request => {
  const { db, actor } = await signedIn(request, 'buy')
  const data = dataOf(request)
  const id = idOf(data.id, 'Purchase order')
  const reason = text(data.reason, 500)
  if (!reason) throw bad('Give a reason')
  return db.runTransaction(async tx => {
    const ref = db.doc(`purchase_orders/${id}`)
    const old = (await tx.get(ref)).data() as Order | undefined
    if (!old) throw new HttpsError('not-found', 'Purchase order not found')
    sameRev(old, data.version)
    if (old.status === 'cancelled') throw refused('It is already cancelled')
    if ([...(await takenAgainst(tx, db, id)).values()].some(Boolean)) throw refused('Goods have been received against this order')
    tx.update(ref, { status: 'cancelled', version: old.version + 1, history: [...old.history, stamp(actor.email, 'cancel', reason)] })
    return { id, version: old.version + 1 }
  })
})

registerApproval(ORDER_APPROVAL, ORDER_CHAIN, {
  collection: 'purchase_orders',
  serverOnly: true,
  noReduce: true,
  approve: async (tx, db, approval, by) => {
    const ref = db.doc(`purchase_orders/${approval.subjectId}`)
    const found = (await tx.get(ref)).data() as Order | undefined
    if (!found || found.status !== 'pending-approval' || found.totalPaise !== approval.amount) throw refused('This order is no longer waiting for this approval')
    await fits(tx, db, approval.subjectId, found, sanitizeProcSettings((await tx.get(settingsRef(db))).data()))
    await vendorOf(db, found.vendorId)
    tx.update(ref, { status: 'approved', approvedVendorId: found.vendorId, version: found.version + 1, history: [...found.history, stamp(by, `approve revision ${found.revision}`)] })
  },
  reject: async (tx, db, approval, by) => {
    const ref = db.doc(`purchase_orders/${approval.subjectId}`)
    const found = (await tx.get(ref)).data() as Order | undefined
    if (found?.status === 'pending-approval') tx.update(ref, { status: 'rejected', version: found.version + 1, history: [...found.history, stamp(by, 'reject')] })
  },
})
