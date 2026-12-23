// Held bills (R9.8): matching again as goods arrive, and release by approval.
import '../options'
import { getFirestore } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { registerApproval } from '../approvalRegistry'
import { isInterState } from '../crm/payablesLib'
import { submitServerApproval } from '../crmApprovals'
import { requireFinance } from '../finance/financeAccess'
import { holdWords, matchBill, readClaim, receiptIds } from './matchLib'
import { RELEASE_APPROVAL, RELEASE_CHAIN, sanitizeProcSettings } from './procLib'
import { closeStale, dataOf, idOf, refused, settingsRef, text, type Row } from './store'

const heldBill = (bill: Row | undefined): Row => {
  if (!bill) throw new HttpsError('not-found', 'Bill not found')
  if (bill.hold !== true || bill.status === 'cancelled' || bill.status === 'rejected') throw refused('This bill is not on hold')
  return bill
}

// Bills on hold, with why and which receipts could still be added to each.
export const billHeldList = onCall(async request => {
  const db = getFirestore()
  await requireFinance(db, request, 'recordBill')
  const bills = (await db.collection('crm_bills').where('hold', '==', true).get()).docs.filter(doc => !['cancelled', 'rejected'].includes(String(doc.data().status)))
  const rows = await Promise.all(bills.map(async doc => {
    const bill = doc.data()
    const named = (bill.grnIds ?? []) as string[]
    const [vendor, receipts] = await Promise.all([
      db.doc(`crm_vendors/${String(bill.vendorId)}`).get(),
      bill.poId ? db.collection('grns').where('orderId', '==', bill.poId).get() : null,
    ])
    return {
      id: doc.id, number: String(bill.number ?? ''), vendorName: String(vendor.data()?.name ?? ''), vendorBillNo: String(bill.vendorBillNo ?? ''),
      billDate: String(bill.billDate ?? ''), totalPaise: Number(bill.totalPaise), holdReason: String(bill.holdReason ?? ''), hasOrder: !!bill.poId,
      receipts: (receipts?.docs ?? []).filter(grn => !named.includes(grn.id) && grn.data().status !== 'cancelled' && !grn.data().billId)
        .map(grn => ({ id: grn.id, number: String(grn.data().number), receivedOn: String(grn.data().receivedOn), inspected: grn.data().status === 'inspected' })),
    }
  }))
  return { rows: rows.sort((a, b) => b.billDate.localeCompare(a.billDate)) }
})

// Request: { id, grnIds? }. Adds receipts to a held bill and matches it again.
export const billRematch = onCall(async request => {
  const db = getFirestore()
  const { actor, finance } = await requireFinance(db, request, 'recordBill')
  const data = dataOf(request)
  const id = idOf(data.id, 'Bill')
  const added = receiptIds(data.grnIds)
  return db.runTransaction(async tx => {
    const ref = db.doc(`crm_bills/${id}`)
    const bill = heldBill((await tx.get(ref)).data() as Row | undefined)
    if (!bill.poId) throw refused('This bill names no purchase order')
    const settings = sanitizeProcSettings((await tx.get(settingsRef(db))).data())
    const vendor = (await tx.get(db.doc(`crm_vendors/${String(bill.vendorId)}`))).data() ?? {}
    const grnIds = receiptIds([...(bill.grnIds as string[]), ...added])
    const { order, receipts } = await readClaim(tx, db, String(bill.poId), grnIds)
    const match = matchBill(id, bill as Parameters<typeof matchBill>[1], order, receipts, isInterState(String(vendor.state ?? ''), finance.tax.homeState), settings)
    // A request to release it was about the bill as it stood.
    const close = await closeStale(tx, db, RELEASE_APPROVAL, id, actor.email)
    close()
    const holdReason = holdWords(match.reasons, bill.duplicateHold === true ? String(bill.duplicateNote ?? '') : '')
    const hold = holdReason !== ''
    tx.update(ref, { grnIds, matchStatus: match.reasons.length ? 'mismatch' : 'matched', matchReasons: match.reasons, hold, holdReason })
    for (const receipt of match.free) tx.update(db.doc(`grns/${receipt.id}`), { billId: id })
    return { id, hold, ...(hold ? { holdReason } : {}), matchReasons: match.reasons }
  })
})

// Request: { id, reason }. Asks for a held bill to be released; the usual rules on approving one's own request apply.
export const billReleaseRequest = onCall(async request => {
  const db = getFirestore()
  const { actor } = await requireFinance(db, request, 'recordBill')
  const data = dataOf(request)
  const id = idOf(data.id, 'Bill')
  const reason = text(data.reason, 400)
  if (!reason) throw new HttpsError('invalid-argument', 'Give a reason')
  const bill = heldBill((await db.doc(`crm_bills/${id}`).get()).data() as Row | undefined)
  const approval = await submitServerApproval(db, { type: RELEASE_APPROVAL, subjectId: id, amount: Number(bill.totalPaise), requestedBy: actor.email, summary: `Release bill ${String(bill.number)}: ${reason}` })
  return { id, approvalId: approval.id }
})

registerApproval(RELEASE_APPROVAL, RELEASE_CHAIN, {
  collection: 'crm_bills',
  serverOnly: true,
  noReduce: true,
  approve: async (tx, db, approval, by) => {
    const ref = db.doc(`crm_bills/${approval.subjectId}`)
    heldBill((await tx.get(ref)).data() as Row | undefined)
    tx.update(ref, { hold: false, releasedBy: by, releasedAt: new Date().toISOString() })
  },
})
