import '../options'
import { FieldValue, getFirestore, type Firestore, type Transaction } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { resolveTags, entityOfProject } from '../crm/entityLib'
import type { FinanceSettings } from '../crm/financeSettingsLib'
import { toPaise } from '../crm/moneyLib'
import { istToday } from '../crm/receiptLib'
import { refundPolicyOf, refundQuote, type RefundQuote } from '../crm/refundLib'
import { submitServerApproval } from '../crmApprovals'
import { nextNumber } from '../numbering'
import { TDS_MODE, idOf, validDate } from '../receipts'
import { loadFinanceContext, requireFinance, type FinanceContext } from './financeAccess'

type Row = Record<string, unknown>
const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const OPEN = ['requested', 'approved']
// Refunds that still hold money back from the next quote.
const COUNTED = ['requested', 'approved', 'paid']

// Quote for one booking from its receipts and refunds. `ignoreRefundId` leaves out the refund being paid, so it is checked against what else is refundable.
export async function quoteBooking(tx: Transaction, db: Firestore, bookingId: string, booking: Row, finance: FinanceSettings, stageKey: string, ignoreRefundId?: string): Promise<{ quote: RefundQuote; refunds: { id: string; data: Row }[] }> {
  const receipts = (await tx.get(db.collection('crm_receipts').where('bookingId', '==', bookingId))).docs.map(doc => doc.data() as Row)
  const refunds = (await tx.get(db.collection('crm_refunds').where('bookingId', '==', bookingId))).docs.map(doc => ({ id: doc.id, data: doc.data() as Row }))
  const asReceipts = receipts.map(data => ({ amountPaise: Number(data.amountPaise) || 0, isTds: !finance.refund.refundTds && data.mode === TDS_MODE, cancelled: data.status === 'cancelled' && !data.reversalOf, reversal: !!data.reversalOf }))
  const agreedValuePaise = Number(booking.agreedValuePaise) || 0
  const received = refundQuote({ receipts: asReceipts, refunds: [], policy: { kind: 'fixed', paise: 0 }, agreedValuePaise }).receivedPaise
  try {
    const quote = refundQuote({
      receipts: asReceipts, agreedValuePaise, stageKey, policy: refundPolicyOf(finance.refund, received),
      refunds: refunds.filter(item => item.id !== ignoreRefundId && COUNTED.includes(String(item.data.status))).map(item => ({ amountPaise: Number(item.data.amountPaise) || 0 })),
    })
    return { quote, refunds }
  } catch (error) {
    throw new HttpsError('failed-precondition', error instanceof Error ? error.message : 'No refund rule applies')
  }
}

// A cancelled booking asks for its refund: the quote is stored and an approval opened; nothing is paid yet.
export const refundRequest = onCall(async request => {
  const db = getFirestore()
  const { actor, finance } = await requireFinance(db, request, 'requestRefund')
  const context = await loadFinanceContext(db)
  const data = (request.data ?? {}) as Row
  const bookingId = idOf(data.bookingId, 'Booking')
  const stageKey = text(data.stageKey, 60)
  const reason = text(data.reason, 500)
  if (!reason) throw new HttpsError('invalid-argument', 'Give a reason')
  let wanted: number | undefined
  if (data.amount !== undefined && data.amount !== null && data.amount !== '') {
    try {
      wanted = toPaise(data.amount as string | number)
    } catch (error) {
      throw new HttpsError('invalid-argument', error instanceof Error ? error.message : 'Amount is not valid')
    }
    if (wanted <= 0) throw new HttpsError('invalid-argument', 'Amount must be more than 0')
  }
  const created = await db.runTransaction(async tx => {
    const booking = (await tx.get(db.doc(`crm_bookings/${bookingId}`))).data() as Row | undefined
    if (!booking) throw new HttpsError('not-found', 'Booking not found')
    if (booking.status !== 'cancelled') throw new HttpsError('failed-precondition', 'Only a cancelled booking can be refunded')
    const { quote, refunds } = await quoteBooking(tx, db, bookingId, booking, finance, stageKey)
    if (refunds.some(item => OPEN.includes(String(item.data.status)))) throw new HttpsError('failed-precondition', 'This booking already has an open refund')
    const amountPaise = wanted ?? quote.refundablePaise
    if (amountPaise <= 0) throw new HttpsError('failed-precondition', 'Nothing is left to refund')
    if (amountPaise > quote.refundablePaise) throw new HttpsError('invalid-argument', 'The amount is more than the refundable amount')
    const projectId = text(booking.projectId, 200)
    const tags = resolveTagsOf(context, projectId, booking.unitId)
    const ref = db.collection('crm_refunds').doc()
    tx.set(ref, {
      bookingId, customerId: booking.customerId ?? null, ...tags, stageKey, quote, amountPaise, forfeitPaise: quote.chargePaise, status: 'requested', reason,
      requestedBy: actor.email, created: FieldValue.serverTimestamp(), archived: false, reconciled: false, reconciledLineId: null,
    })
    return { id: ref.id, amountPaise }
  })
  const refundId = created.id
  try {
    const approval = await submitServerApproval(db, { type: 'refund', subjectId: refundId, amount: created.amountPaise, requestedBy: actor.email, summary: reason })
    await db.doc(`crm_refunds/${refundId}`).update({ approvalId: approval.id })
    return { id: refundId, approvalId: approval.id }
  } catch (error) {
    // No approval, no request: the refund is closed so it does not block a new one.
    await db.doc(`crm_refunds/${refundId}`).update({ status: 'cancelled' })
    throw error
  }
})

// An approval already exists for old bookings in archived projects, so the tags fall back to the project's entity rather than refusing.
function resolveTagsOf(context: FinanceContext, projectId: string, unitId: unknown) {
  const resolved = resolveTags(context, { projectId, unitId })
  if (resolved.ok) return resolved.tags
  const unit = text(unitId, 200)
  return { entityId: entityOfProject(context, projectId).id, projectId, ...(unit ? { unitId: unit } : {}) }
}

// Money goes out only after approval. The amount is checked again against what is refundable now.
export const refundRecord = onCall(async request => {
  const db = getFirestore()
  const { actor, finance } = await requireFinance(db, request, 'recordRefund')
  const context = await loadFinanceContext(db)
  const data = (request.data ?? {}) as Row
  const refundId = idOf(data.refundId, 'Refund')
  const mode = text(data.mode, 40)
  if (!mode || !context.lists.paymentModes.some(item => item.active && item.id === mode)) throw new HttpsError('invalid-argument', 'Choose a payment mode from the list')
  const paidOn = text(data.paidOn, 10)
  if (!validDate(paidOn)) throw new HttpsError('invalid-argument', 'Date is required')
  if (paidOn > istToday()) throw new HttpsError('invalid-argument', 'The date cannot be in the future')
  const reference = text(data.reference, 100)
  return db.runTransaction(async tx => {
    const refundRef = db.doc(`crm_refunds/${refundId}`)
    const refund = (await tx.get(refundRef)).data() as Row | undefined
    if (!refund) throw new HttpsError('not-found', 'Refund not found')
    if (refund.status === 'paid') throw new HttpsError('failed-precondition', 'The refund is already paid')
    if (refund.status !== 'approved') throw new HttpsError('failed-precondition', 'The refund is not approved')
    const bookingId = String(refund.bookingId)
    const booking = ((await tx.get(db.doc(`crm_bookings/${bookingId}`))).data() ?? {}) as Row
    const { quote } = await quoteBooking(tx, db, bookingId, booking, finance, text(refund.stageKey, 60), refundId)
    const amountPaise = Number(refund.amountPaise) || 0
    if (amountPaise > quote.refundablePaise) throw new HttpsError('failed-precondition', 'The refundable amount has changed; request the refund again')
    const entity = entityOfProject(context, text(refund.projectId, 200))
    const number = await nextNumber(tx, entity, 'refund', paidOn, text(refund.projectId, 200) || undefined)
    tx.update(refundRef, { status: 'paid', number, mode, reference, paidOn, paidBy: actor.email, paidAt: FieldValue.serverTimestamp(), forfeitPaise: quote.chargePaise, reconciled: false, reconciledLineId: null })
    return { id: refundId, number }
  })
})
