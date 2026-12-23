// Quote requests, the comparison and why one quote was chosen (R9.4).
import type { Firestore, Transaction } from 'firebase-admin/firestore'
import { getFirestore } from 'firebase-admin/firestore'
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https'
import { gstOnTaxable } from '../crm/taxLib'
import { isInterState } from '../crm/payablesLib'
import { istToday } from '../crm/receiptLib'
import { loadFinanceContext } from '../finance/financeAccess'
import { nextNumber } from '../numbering'
import { requireActor } from '../hr/auth'
import { lineAmount, MAX_PAISE, validRate, type Line } from './procLib'
import { stamp, type Requisition } from './requisitions'
import { bad, caller, dataOf, dateOf, idOf, refused, sameRev, text, vendorOf, type History, type Row, type Need } from './store'

type Selection = { quoteId: string; vendorId: string; totalPaise: number; lowestPaise: number; reason: string; by: string; at: string }
export type Rfq = {
  number: string; requisitionId: string; projectId: string; vendorIds: string[]; dueDate: string; lines: Line[]
  status: 'open' | 'awarded' | 'cancelled'; selection?: Selection; version: number; history: History[]; createdBy: string; createdAt: string
}

const signedIn = async (request: CallableRequest<unknown>, need: Need) => {
  const db = getFirestore()
  return caller(await requireActor(db, request), need)
}

const MAX_VENDORS = 20
const MAX_REVISIONS = 20

// Request: { id?, version?, requisitionId, vendorIds, dueDate, cancel? }. Lines are the approved requisition's.
export const procRfqSave = onCall(async request => {
  const { db, actor } = await signedIn(request, 'buy')
  const data = dataOf(request)
  const ref = data.id ? db.doc(`rfqs/${idOf(data.id, 'Quote request')}`) : db.collection('rfqs').doc()
  if (!Array.isArray(data.vendorIds) || !data.vendorIds.length || data.vendorIds.length > MAX_VENDORS) throw bad(`Choose 1 to ${MAX_VENDORS} vendors`)
  const vendorIds = [...new Set(data.vendorIds.map(id => idOf(id, 'Vendor')))]
  for (const id of vendorIds) await vendorOf(db, id)
  const dueDate = dateOf(data.dueDate, 'Due date')
  const requisitionId = idOf(data.requisitionId, 'Requisition')
  const ctx = await loadFinanceContext(db)
  return db.runTransaction(async tx => {
    const old = data.id ? (await tx.get(ref)).data() as Rfq | undefined : undefined
    if (data.id && !old) throw new HttpsError('not-found', 'Quote request not found')
    if (old) {
      sameRev(old, data.version)
      if (old.status !== 'open') throw refused('This quote request is closed')
      if (old.requisitionId !== requisitionId) throw refused('The requisition of a quote request cannot change')
    }
    const requisition = (await tx.get(db.doc(`requisitions/${requisitionId}`))).data() as Requisition | undefined
    // An open request can still be cancelled after its requisition was.
    if (!requisition || (requisition.status !== 'approved' && !(old && data.cancel === true))) throw refused('Quotes are asked for an approved requisition only')
    const entity = ctx.entities.find(item => item.id === requisition.entityId) ?? ctx.entities[0]
    const number = old?.number ?? await nextNumber(tx, entity, 'rfq', istToday(), requisition.projectId)
    const version = (old?.version ?? 0) + 1
    const lines = old?.lines ?? requisition.lines.map(({ itemId, name, unitId, qty }) => ({ itemId, name, unitId, qty }))
    tx.set(ref, {
      number, requisitionId, projectId: requisition.projectId, vendorIds, dueDate, lines, status: data.cancel === true ? 'cancelled' : 'open', version,
      history: [...(old?.history ?? []), stamp(actor.email, data.cancel === true ? 'cancel' : old ? 'change' : 'create')], createdBy: old?.createdBy ?? actor.email, createdAt: old?.createdAt ?? new Date().toISOString(),
    })
    return { id: ref.id, number, version }
  })
})

const stillWanted = async (tx: Transaction, db: Firestore, rfq: Rfq) => {
  if ((await tx.get(db.doc(`requisitions/${rfq.requisitionId}`))).data()?.status !== 'approved') throw refused('The requisition of this quote request is no longer approved')
}

// Request: { rfqId, vendorId, version?, lines: [{ itemId, ratePaise, gstRateBp }], deliveryDays?, note? }. Entered by the buyer.
// One quote per vendor; a revision keeps the earlier figures. One entered after the due date is marked late.
export const procQuoteSave = onCall(async request => {
  const { db, actor } = await signedIn(request, 'buy')
  const data = dataOf(request)
  const rfqId = idOf(data.rfqId, 'Quote request')
  const vendor = await vendorOf(db, data.vendorId)
  const { finance } = await loadFinanceContext(db)
  const interState = isInterState(vendor.state, finance.tax.homeState)
  const given = Array.isArray(data.lines) ? data.lines as Row[] : []
  const deliveryDays = data.deliveryDays ?? 0
  if (!Number.isInteger(deliveryDays) || (deliveryDays as number) < 0 || (deliveryDays as number) > 3650) throw bad('Delivery days is not valid')
  if (new Set(given.map(row => row?.itemId)).size !== given.length) throw bad('Give one price for each item')
  const ref = db.doc(`quotes/${rfqId}_${vendor.id}`)
  return db.runTransaction(async tx => {
    const rfqRef = db.doc(`rfqs/${rfqId}`)
    const rfq = (await tx.get(rfqRef)).data() as Rfq | undefined
    if (!rfq) throw new HttpsError('not-found', 'Quote request not found')
    if (rfq.status !== 'open') throw refused('This quote request is closed')
    if (!rfq.vendorIds.includes(vendor.id)) throw refused('This vendor was not asked for a quote')
    await stillWanted(tx, db, rfq)
    const old = (await tx.get(ref)).data()
    if (old) sameRev(old, data.version)
    // Every earlier figure is kept, so revisions are limited rather than dropped.
    if (((old?.revisions ?? []) as unknown[]).length >= MAX_REVISIONS) throw refused('This quote has been revised too many times')
    const tax = { cgst: 0, sgst: 0, igst: 0 }
    let taxablePaise = 0
    // Every line is priced, so totals compare like for like.
    const lines = rfq.lines.map(line => {
      const quoted = given.find(row => row?.itemId === line.itemId)
      const gstRateBp = quoted?.gstRateBp ?? 0
      if (!quoted || !validRate(quoted.ratePaise)) throw bad(`Give a rate for ${line.name}`)
      if (!Number.isInteger(gstRateBp) || (gstRateBp as number) < 0 || (gstRateBp as number) > 10_000) throw bad('GST rate must be 0 to 10000 basis points')
      const amount = lineAmount(line.qty, quoted.ratePaise as number)
      const gst = gstOnTaxable(amount, gstRateBp as number, interState)
      taxablePaise += amount
      tax.cgst += gst.cgst
      tax.sgst += gst.sgst
      tax.igst += gst.igst
      return { itemId: line.itemId, ratePaise: quoted.ratePaise as number, gstRateBp: gstRateBp as number, amountPaise: amount }
    })
    const totalPaise = taxablePaise + tax.cgst + tax.sgst + tax.igst
    if (totalPaise > MAX_PAISE) throw bad('The total is too large')
    const receivedOn = istToday()
    const version = Number(old?.version ?? 0) + 1
    const { revisions, ...previous } = old ?? {}
    tx.set(ref, {
      rfqId, vendorId: vendor.id, vendorName: vendor.name, lines, taxablePaise, tax, totalPaise, deliveryDays, note: text(data.note, 500),
      receivedOn, late: receivedOn > rfq.dueDate, enteredBy: actor.email, version, createdAt: new Date().toISOString(),
      revisions: [...((revisions ?? []) as unknown[]), ...(old ? [previous] : [])],
    })
    // Touched so that choosing a quote and changing one cannot both go through.
    tx.update(rfqRef, { version: rfq.version + 1 })
    return { id: ref.id, version, rfqVersion: rfq.version + 1 }
  })
})

const quotesOf = async (rows: Promise<{ docs: { id: string; data(): unknown }[] }>) =>
  (await rows).docs.map(snap => ({ id: snap.id, ...(snap.data() as { vendorId: string; totalPaise: number; late: boolean }) }))
    .sort((a, b) => a.totalPaise - b.totalPaise || a.id.localeCompare(b.id))

// Request: { id }. The comparison: cheapest first, the lowest and the late ones marked.
export const procRfqGet = onCall(async request => {
  const { db } = await signedIn(request, 'view')
  const id = idOf(dataOf(request).id, 'Quote request')
  const rfq = (await db.doc(`rfqs/${id}`).get()).data() as Rfq | undefined
  if (!rfq) throw new HttpsError('not-found', 'Quote request not found')
  const quotes = await quotesOf(db.collection('quotes').where('rfqId', '==', id).get())
  return { rfq: { id, ...rfq }, quotes: quotes.map(quote => ({ ...quote, lowest: quote.totalPaise === quotes[0].totalPaise })) }
})

// Request: { id, version, quoteId, reason? }. Anything but the lowest total needs a reason; who and when are kept.
export const procRfqSelect = onCall(async request => {
  const { db, actor } = await signedIn(request, 'buy')
  const data = dataOf(request)
  const id = idOf(data.id, 'Quote request')
  const quoteId = idOf(data.quoteId, 'Quote')
  const reason = text(data.reason, 500)
  return db.runTransaction(async tx => {
    const ref = db.doc(`rfqs/${id}`)
    const rfq = (await tx.get(ref)).data() as Rfq | undefined
    if (!rfq) throw new HttpsError('not-found', 'Quote request not found')
    sameRev(rfq, data.version)
    if (rfq.status !== 'open') throw refused('This quote request is closed')
    const quotes = await quotesOf(tx.get(db.collection('quotes').where('rfqId', '==', id)))
    const chosen = quotes.find(quote => quote.id === quoteId)
    if (!chosen) throw new HttpsError('not-found', 'Quote not found')
    await stillWanted(tx, db, rfq)
    await vendorOf(db, chosen.vendorId)
    if (chosen.totalPaise > quotes[0].totalPaise && !reason) throw bad('This is not the lowest quote: say why it was chosen')
    const selection: Selection = { quoteId, vendorId: chosen.vendorId, totalPaise: chosen.totalPaise, lowestPaise: quotes[0].totalPaise, reason, by: actor.email, at: new Date().toISOString() }
    tx.update(ref, { status: 'awarded', selection, version: rfq.version + 1, history: [...rfq.history, stamp(actor.email, 'select', reason)] })
    return { id, version: rfq.version + 1 }
  })
})
