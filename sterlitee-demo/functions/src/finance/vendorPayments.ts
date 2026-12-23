import '../options'
import { getFirestore, FieldValue } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { toPaise } from '../crm/moneyLib'
import { istToday } from '../crm/receiptLib'
import { submitServerApproval } from '../crmApprovals'
import { nextNumber } from '../numbering'
import { loadFinanceContext, requireFinance } from './financeAccess'

type Row = Record<string, unknown>
type Line = { billId: string; amountPaise: number }
const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const outstanding = (bill: Row) => (Number(bill.netPayablePaise) || 0) - (Number(bill.paidPaise) || 0)
const statusAfter = (bill: Row, paidPaise: number) => (paidPaise <= 0 ? 'open' : paidPaise >= (Number(bill.netPayablePaise) || 0) ? 'paid' : 'part-paid')
const validDate = (value: string) => {
  const ms = Date.parse(`${value}T00:00:00Z`)
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value
}
const CASH = 'Cash'
// A requested or approved payment holds its amount until it is paid, rejected or reversed.
const HOLDING = ['requested', 'approved']

function parseLines(raw: unknown): Line[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > 200) throw new HttpsError('invalid-argument', 'Choose the bills to pay')
  const seen = new Set<string>()
  return raw.map(entry => {
    const row = (entry ?? {}) as Row
    const billId = text(row.billId, 200)
    let amountPaise: number
    try { amountPaise = toPaise(row.amount as string | number) } catch { throw new HttpsError('invalid-argument', 'Amount is not valid') }
    if (!billId || seen.has(billId)) throw new HttpsError('invalid-argument', 'Each bill can be listed once')
    if (amountPaise <= 0) throw new HttpsError('invalid-argument', 'Each amount must be more than 0')
    seen.add(billId)
    return { billId, amountPaise }
  })
}

// Request: one vendor's bills, each amount within what is still outstanding after other held requests.
export const vendorPaymentRequest = onCall(async request => {
  const db = getFirestore()
  const { actor } = await requireFinance(db, request, 'requestPayment')
  const data = (request.data ?? {}) as Row
  const vendorId = text(data.vendorId, 200)
  const vendor = vendorId ? await db.doc(`crm_vendors/${vendorId}`).get() : null
  if (!vendor?.exists) throw new HttpsError('not-found', 'Vendor not found')
  const lines = parseLines(data.allocations)
  const ref = db.collection('crm_vendor_payments').doc()
  // The lock document is read and written, so two simultaneous requests for one vendor cannot both pass the outstanding check.
  const lockRef = db.doc(`crm_vendor_payment_locks/${vendorId}`)
  const amountPaise = lines.reduce((sum, line) => sum + line.amountPaise, 0)
  await db.runTransaction(async tx => {
    const [lock, open, ...snaps] = await Promise.all([tx.get(lockRef), tx.get(db.collection('crm_vendor_payments').where('vendorId', '==', vendorId).where('status', 'in', HOLDING)), ...lines.map(line => tx.get(db.doc(`crm_bills/${line.billId}`)))])
    const held = new Map<string, number>()
    for (const payment of open.docs) for (const line of (payment.data().allocations ?? []) as Line[]) held.set(line.billId, (held.get(line.billId) ?? 0) + line.amountPaise)
    const bills: Row[] = []
    lines.forEach((line, index) => {
      const bill = snaps[index].data() as Row | undefined
      if (!bill || bill.vendorId !== vendorId) throw new HttpsError('invalid-argument', 'A bill does not belong to this vendor')
      if (bill.status !== 'open' && bill.status !== 'part-paid') throw new HttpsError('failed-precondition', 'Only open bills can be paid')
      if (bill.hold === true) throw new HttpsError('failed-precondition', 'A bill is on hold and cannot be paid')
      if (line.amountPaise > outstanding(bill) - (held.get(line.billId) ?? 0)) throw new HttpsError('invalid-argument', 'An amount is more than the bill still owes')
      bills.push(bill)
    })
    if (new Set(bills.map(bill => bill.entityId)).size > 1) throw new HttpsError('invalid-argument', 'A payment can cover only one company')
    const projectIds = new Set(bills.map(bill => bill.projectId))
    tx.set(lockRef, { count: (Number(lock.data()?.count) || 0) + 1, lastPaymentId: ref.id })
    tx.set(ref, {
      vendorId, entityId: bills[0].entityId, projectId: projectIds.size === 1 ? bills[0].projectId : null, allocations: lines, amountPaise, status: 'requested',
      requestedBy: actor.email, requested: FieldValue.serverTimestamp(), archived: false,
    })
  })
  await submitServerApproval(db, { type: 'vendor-payment', subjectId: ref.id, amount: amountPaise, requestedBy: actor.email, summary: text(data.note, 300) || `Pay ${String(vendor.data()?.name ?? vendorId)}` })
  return { id: ref.id, amountPaise }
})

// Record: only an approved request; numbers it, and settles every bill in one transaction.
export const vendorPaymentRecord = onCall(async request => {
  const db = getFirestore()
  const { actor, finance } = await requireFinance(db, request, 'recordPayment')
  const ctx = await loadFinanceContext(db)
  const data = (request.data ?? {}) as Row
  const id = text(data.id, 200)
  const mode = text(data.mode, 40)
  if (!ctx.lists.paymentModes.some(item => item.id === mode && item.active)) throw new HttpsError('invalid-argument', 'Choose a payment mode from the list')
  const reference = text(data.reference, 100)
  if (mode !== CASH && !reference) throw new HttpsError('invalid-argument', 'Enter the payment reference')
  const paidOn = text(data.paidOn, 10)
  if (!validDate(paidOn)) throw new HttpsError('invalid-argument', 'Paid date is required')
  if (paidOn > istToday()) throw new HttpsError('invalid-argument', 'The date cannot be in the future')
  const bankAccountId = text(data.bankAccountId, 80)
  if (bankAccountId && !finance.bankAccounts.some(account => account.id === bankAccountId && !account.archived)) throw new HttpsError('invalid-argument', 'Choose a bank account from the list')
  const entity = (entityId: string) => ctx.entities.find(item => item.id === entityId) ?? ctx.entities[0]
  const ref = db.doc(`crm_vendor_payments/${id}`)
  const number = await db.runTransaction(async tx => {
    const payment = (await tx.get(ref)).data() as Row | undefined
    if (!id || !payment) throw new HttpsError('not-found', 'Payment not found')
    if (payment.status !== 'approved') throw new HttpsError('failed-precondition', payment.status === 'paid' ? 'The payment is already recorded' : 'The payment is not approved')
    const lines = payment.allocations as Line[]
    const bills = await Promise.all(lines.map(async line => (await tx.get(db.doc(`crm_bills/${line.billId}`))).data() as Row | undefined))
    lines.forEach((line, index) => {
      const bill = bills[index]
      if (!bill || bill.status === 'cancelled' || line.amountPaise > outstanding(bill)) throw new HttpsError('failed-precondition', 'A bill changed since the request; request the payment again')
      if (bill.hold === true) throw new HttpsError('failed-precondition', 'A bill is on hold and cannot be paid')
    })
    const assigned = await nextNumber(tx, entity(String(payment.entityId)), 'payment', paidOn, payment.projectId ? String(payment.projectId) : undefined)
    lines.forEach((line, index) => {
      const paidPaise = (Number(bills[index]?.paidPaise) || 0) + line.amountPaise
      tx.update(db.doc(`crm_bills/${line.billId}`), { paidPaise, status: statusAfter(bills[index] as Row, paidPaise) })
    })
    tx.update(ref, { status: 'paid', number: assigned, series: 'payment', mode, reference, paidOn, ...(bankAccountId ? { bankAccountId } : {}), reconciled: false, reconciledLineId: null, paidBy: actor.email, paidAt: FieldValue.serverTimestamp() })
    return assigned
  })
  return { id, number }
})

// Reverse: a mirror entry with negative amounts; the original stays and the bills are recomputed.
export const vendorPaymentReverse = onCall(async request => {
  const db = getFirestore()
  const { actor } = await requireFinance(db, request, 'recordPayment')
  const data = (request.data ?? {}) as Row
  const id = text(data.id, 200)
  const reason = text(data.reason, 500)
  if (!reason) throw new HttpsError('invalid-argument', 'Give a reason')
  const ref = db.doc(`crm_vendor_payments/${id}`)
  const reversalRef = db.collection('crm_vendor_payments').doc()
  await db.runTransaction(async tx => {
    const payment = (await tx.get(ref)).data() as Row | undefined
    if (!id || !payment) throw new HttpsError('not-found', 'Payment not found')
    if (payment.status !== 'paid' || payment.reversalOf) throw new HttpsError('failed-precondition', 'Only a recorded payment can be reversed')
    const lines = payment.allocations as Line[]
    const bills = await Promise.all(lines.map(async line => (await tx.get(db.doc(`crm_bills/${line.billId}`))).data() as Row | undefined))
    lines.forEach((line, index) => {
      const paidPaise = Math.max(0, (Number(bills[index]?.paidPaise) || 0) - line.amountPaise)
      if (bills[index]) tx.update(db.doc(`crm_bills/${line.billId}`), { paidPaise, status: bills[index]?.status === 'cancelled' ? 'cancelled' : statusAfter(bills[index] as Row, paidPaise) })
    })
    tx.set(reversalRef, { ...payment, number: `${String(payment.number)}-R`, amountPaise: -Number(payment.amountPaise), allocations: lines.map(line => ({ ...line, amountPaise: -line.amountPaise })), status: 'reversed', reversalOf: id, reason, reconciled: false, reconciledLineId: null, reversedBy: actor.email, created: FieldValue.serverTimestamp() })
    tx.update(ref, { status: 'reversed', reversalId: reversalRef.id, reversalReason: reason, reversedBy: actor.email, reversedAt: FieldValue.serverTimestamp() })
  })
  return { id, reversalId: reversalRef.id }
})
