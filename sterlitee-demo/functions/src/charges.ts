import './options'
import { FieldValue, getFirestore } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { ledgerRowOf, paymentPatch } from './crm/approvalsLib'
import { isLapsed } from './crm/demandLib'
import { resolveTags } from './crm/entityLib'
import { sanitizeLists } from './crm/listsLib'
import { toPaise } from './crm/moneyLib'
import { allocate, istToday } from './crm/receiptLib'
import { grossLedger, rowEffect, ruleOfRow, withTaxable } from './crm/taxSnapshot'
import { requireActor } from './hr/auth'
import { idOf, LAPSED_REFUSAL, loadCollectionSettings, mayDo, parseTargets, parseTrack, readOpenRows, validDate } from './receipts'

type Row = Record<string, unknown>
const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const paiseOf = (value: unknown, label: string): number => {
  try {
    const paise = toPaise(value as string | number)
    if (paise <= 0) throw new Error(`${label} must be more than 0`)
    return paise
  } catch (error) {
    throw new HttpsError('invalid-argument', error instanceof Error ? error.message : `${label} is not valid`)
  }
}

// An extra amount on a booking (registration, legal ...) added to the ledger as one more payable row; receipts pay it like any other row.
export const addCharge = onCall(async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const settings = await loadCollectionSettings(db)
  if (!mayDo(actor.role, 'recordReceipt', settings)) throw new HttpsError('permission-denied', 'Not permitted')
  const data = (request.data ?? {}) as Row
  const bookingId = idOf(data.bookingId, 'Booking')
  const amountPaise = paiseOf(data.amount, 'Amount')
  const track = parseTrack(data.track)
  const today = istToday()
  const dueOn = text(data.dueOn, 10) || today
  if (!validDate(dueOn)) throw new HttpsError('invalid-argument', 'Due date is not valid')
  const doc = ((await db.doc('shared_documents/crm_settings').get()).data() as { doc?: { lists?: unknown } } | undefined)?.doc
  const chargeType = sanitizeLists(doc?.lists).chargeTypes.find(item => item.id === text(data.chargeType, 80) && item.active)
  if (!chargeType) throw new HttpsError('invalid-argument', 'Choose a charge type from the list')
  const booking = (await db.doc(`crm_bookings/${bookingId}`).get()).data() as Row | undefined
  if (!booking) throw new HttpsError('not-found', 'Booking not found')
  if (booking.status === 'cancelled' || booking.archived === true) throw new HttpsError('failed-precondition', 'The booking is cancelled')
  const resolved = resolveTags(settings, { projectId: booking.projectId, unitId: booking.unitId })
  if (!resolved.ok) throw new HttpsError('failed-precondition', resolved.error)
  // The Collections screens drop a row with no customer, so it carries the same names as a deal's instalments.
  const [customer, unit] = await Promise.all([db.doc(`crm_customers/${String(booking.customerId || '-')}`).get(), db.doc(`crm_units/${String(booking.unitId || '-')}`).get()])
  const applicants = (customer.data()?.applicants ?? []) as { name?: string }[]
  const ref = db.collection('crm_payments').doc()
  await ref.set({
    dealId: String(booking.dealId ?? ''), booking: text(unit.data()?.unitNo, 40) || String(booking.dealId ?? ''), customer: text(applicants[0]?.name, 120) || String(booking.number || bookingId),
    execEmail: String(booking.execEmail ?? ''),
    kind: 'charge', chargeType: chargeType.id, milestone: chargeType.id, bookingId, customerId: booking.customerId ?? null, ...resolved.tags, ...(track ? { track } : {}),
    due: dueOn, amount: amountPaise / 100, paid: 0, paidPaise: 0, status: dueOn < today ? 'Overdue' : 'Due', note: text(data.note, 300),
    createdBy: actor.email, created: FieldValue.serverTimestamp(), archived: false,
  })
  return { id: ref.id }
})

// Moves money a receipt held as advance onto open rows. The receipt is not rewritten except for the derived advanceLeftPaise; each use is an `applications` entry.
export const applyAdvance = onCall({ timeoutSeconds: 60 }, async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const settings = await loadCollectionSettings(db)
  if (!mayDo(actor.role, 'recordReceipt', settings)) throw new HttpsError('permission-denied', 'Not permitted')
  const data = (request.data ?? {}) as Row
  const receiptId = idOf(data.receiptId, 'Receipt')
  const wanted = data.amount === undefined || data.amount === null ? undefined : paiseOf(data.amount, 'Amount')
  const targets = parseTargets(data.allocations)
  return db.runTransaction(async tx => {
    const receiptRef = db.doc(`crm_receipts/${receiptId}`)
    const receipt = (await tx.get(receiptRef)).data() as Row | undefined
    if (!receipt) throw new HttpsError('not-found', 'Receipt not found')
    if (receipt.status !== 'active' || receipt.reversalOf) throw new HttpsError('failed-precondition', 'The receipt is cancelled')
    const left = Number.isInteger(receipt.advanceLeftPaise) ? (receipt.advanceLeftPaise as number) : Number(receipt.advancePaise) || 0
    if (left <= 0) throw new HttpsError('failed-precondition', 'This receipt has no advance left')
    if (wanted !== undefined && wanted > left) throw new HttpsError('invalid-argument', 'The amount is more than the advance left')
    const bookingId = String(receipt.bookingId)
    const booking = (await tx.get(db.doc(`crm_bookings/${bookingId}`))).data() as Row | undefined
    if (!booking) throw new HttpsError('not-found', 'Booking not found')
    if (isLapsed(booking)) throw new HttpsError('failed-precondition', LAPSED_REFUSAL)
    const rows = await readOpenRows(tx, db, bookingId, booking)
    const ledger = rows.map(row => ledgerRowOf(row.id, row.data() as Row))
    const rules = new Map(rows.map(row => [row.id, ruleOfRow(row.data() as Row, settings.finance, settings.taxableCharges)]))
    const track = receipt.track === 'ats' || receipt.track === 'atb' ? receipt.track : undefined
    let split: ReturnType<typeof allocate>
    try {
      split = allocate(wanted ?? left, grossLedger(ledger, rules), settings.bookings.allocationOrder, { track, targets })
    } catch (error) {
      throw new HttpsError('invalid-argument', error instanceof Error ? error.message : 'Allocation is not valid')
    }
    const appliedPaise = (wanted ?? left) - split.advancePaise
    if (appliedPaise <= 0) throw new HttpsError('failed-precondition', 'There is no open row to apply the advance to')
    const today = istToday()
    const applied = withTaxable(split.allocations, ledger, rules)
    for (const { rowId } of applied) {
      tx.update(db.doc(`crm_payments/${rowId}`), { ...paymentPatch(ledger.find(item => item.id === rowId)!, rowEffect(applied), today), lastReceiptNumber: receipt.number })
    }
    const application = db.collection(`crm_receipts/${receiptId}/applications`).doc()
    tx.set(application, { allocations: applied, amountPaise: appliedPaise, appliedOn: today, status: 'active', by: actor.email, created: FieldValue.serverTimestamp() })
    tx.update(receiptRef, { advanceLeftPaise: left - appliedPaise })
    return { id: application.id, allocations: applied, appliedPaise, advanceLeftPaise: left - appliedPaise }
  })
})
