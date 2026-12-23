import '../options'
import { getFirestore, FieldValue, type Firestore } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { resolveTags } from '../crm/entityLib'
import { budgetDocId, overBudgetCheck, periodKey, type Budget, type BudgetBill } from '../crm/budgetLib'
import { fyOf, toPaise } from '../crm/moneyLib'
import { isDuplicateBill, isInterState, parseBillInput, type BillVendor } from '../crm/payablesLib'
import { istToday } from '../crm/receiptLib'
import { submitServerApproval } from '../crmApprovals'
import { nextNumber } from '../numbering'
import { holdWords, matchBill, readClaim, receiptIds } from '../procurement/matchLib'
import { sanitizeProcSettings } from '../procurement/procLib'
import { loadFinanceContext, requireFinance } from './financeAccess'

type Row = Record<string, unknown>
const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
// A rejected or cancelled bill is not spend.
const SPENDING = (status: unknown) => status !== 'cancelled' && status !== 'rejected'
const ACTIVE_PAYMENT = ['requested', 'approved', 'paid']

export const billCreate = onCall(async request => {
  const db = getFirestore()
  const { actor, finance } = await requireFinance(db, request, 'recordBill')
  const ctx = await loadFinanceContext(db)
  const data = (request.data ?? {}) as Row
  const tagged = resolveTags(ctx, { projectId: data.projectId, entityId: data.entityId, unitId: data.unitId })
  if (!tagged.ok) throw new HttpsError('invalid-argument', tagged.error)
  // A villa is optional: set, the bill is that villa's direct cost; blank, it is shared across the project. It must be a villa of the bill's project.
  const unitId = tagged.tags.unitId ?? ''
  if (data.unitId !== undefined && data.unitId !== null && typeof data.unitId !== 'string') throw new HttpsError('invalid-argument', 'Villa is not valid')
  if (unitId) {
    const unitSnap = await db.doc(`crm_units/${unitId}`).get()
    if (!unitSnap.exists || text(unitSnap.data()?.project, 200) !== tagged.tags.projectId) throw new HttpsError('invalid-argument', 'Choose a villa of this project')
  }
  const vendorId = text(data.vendorId, 200)
  const vendorSnap = vendorId ? await db.doc(`crm_vendors/${vendorId}`).get() : null
  if (!vendorSnap?.exists) throw new HttpsError('not-found', 'Vendor not found')
  const vendorData = vendorSnap.data() as Row
  const vendor: BillVendor = { id: vendorId, state: text(vendorData.state, 60), termsDays: Number(vendorData.termsDays) || 0, tdsSection: text(vendorData.tdsSection, 40), payeeKind: vendorData.payeeKind === 'individual' ? 'individual' : 'company', archived: vendorData.archived === true }
  let taxablePaise: unknown
  try { taxablePaise = toPaise(data.taxable as string | number) } catch { throw new HttpsError('invalid-argument', 'Amount is not valid') }
  const today = istToday()
  const section = data.tdsSection === undefined ? vendor.tdsSection : text(data.tdsSection, 40)
  const vendorBills = (await db.collection('crm_bills').where('vendorId', '==', vendorId).get()).docs.map((doc): Row & { id: string } => ({ ...doc.data(), id: doc.id }))
  const billDate = text(data.billDate, 10)
  const ytdTdsBasePaise = !section || !billDate ? 0 : vendorBills.filter(bill => SPENDING(bill.status) && bill.tdsSection === section && fyOf(String(bill.billDate)) === fyOf(billDate)).reduce((sum, bill) => sum + Number(bill.taxablePaise || 0), 0)
  const parsed = parseBillInput({ ...tagged.tags, kind: data.kind, vendorBillNo: data.vendorBillNo, billDate: data.billDate, departmentId: data.departmentId, headId: data.headId, taxablePaise, gstRateBp: data.gstRateBp, tdsSection: data.tdsSection }, {
    today, vendor, settings: finance, ytdTdsBasePaise,
    departments: ctx.lists.departments.map(item => ({ id: item.id, archived: !item.active })),
    heads: ctx.lists.expenseHeads.map(item => ({ id: item.id, archived: !item.active })),
  })
  if (!parsed.ok) throw new HttpsError('invalid-argument', parsed.errors.join('; '))
  const bill = parsed.bill
  // A bill may name a purchase order and its goods receipts; agency claims are raised from the claim and never need one.
  const poId = text(data.poId, 200)
  const grnIds = receiptIds(data.grnIds)
  if (poId.includes('/') || (grnIds.length && !poId)) throw new HttpsError('invalid-argument', 'Choose the purchase order of these goods receipts')
  const procurement = sanitizeProcSettings((await db.doc('procurement_settings/main').get()).data())
  if (!poId && (request as { fromClaim?: boolean }).fromClaim !== true && procurement.poRequiredKinds.includes(bill.kind)) throw new HttpsError('failed-precondition', `A purchase order is needed for this ${bill.kind}`)
  const key = { entityId: bill.entityId, projectId: bill.projectId, departmentId: bill.departmentId, headId: bill.headId }
  const policy = finance.budget
  const period = periodKey(bill.billDate, policy.period)
  const ref = db.collection('crm_bills').doc()
  const entity = ctx.entities.find(item => item.id === bill.entityId) ?? ctx.entities[0]
  const numberKey = bill.vendorBillNo.trim().toLowerCase()
  // Both lock documents are read and written in the transaction, so two simultaneous creates cannot both pass the checks.
  const numberRef = db.doc(`crm_bill_keys/${vendorId}_${encodeURIComponent(numberKey)}`)
  const slotRef = db.doc(`crm_bill_slots/${budgetDocId(key, period)}`)
  const result = await db.runTransaction(async tx => {
    const [numberSnap, slotSnap, sameVendor, budgetSnap, slotBills] = await Promise.all([
      numberKey ? tx.get(numberRef) : null,
      tx.get(slotRef),
      tx.get(db.collection('crm_bills').where('vendorId', '==', vendorId)),
      tx.get(db.collection('crm_budgets').where('entityId', '==', key.entityId).where('projectId', '==', key.projectId).where('departmentId', '==', key.departmentId).where('headId', '==', key.headId)),
      tx.get(db.collection('crm_bills').where('entityId', '==', key.entityId).where('projectId', '==', key.projectId).where('departmentId', '==', key.departmentId).where('headId', '==', key.headId)),
    ])
    const existing = sameVendor.docs.map(doc => ({ id: doc.id, vendorId, vendorBillNo: String(doc.data().vendorBillNo ?? ''), status: String(doc.data().status ?? '') }))
    if ((numberSnap?.exists && numberSnap.data()?.active === true) || isDuplicateBill(existing, vendorId, bill.vendorBillNo)) throw new HttpsError('already-exists', 'This vendor bill number is already recorded')
    const bills = slotBills.docs.map(doc => ({ ...(doc.data() as BudgetBill), id: doc.id })).filter(item => SPENDING(item.status))
    const check = overBudgetCheck(budgetSnap.docs.map(doc => doc.data() as Budget), bills, { ...key, billDate: bill.billDate, taxablePaise: bill.taxablePaise }, policy.period, policy.overBudget)
    if (check.result === 'block') throw new HttpsError('failed-precondition', 'This bill is over budget and over-budget bills are blocked')
    const claim = poId ? await readClaim(tx, db, poId, grnIds) : null
    const match = claim && matchBill(ref.id, bill, claim.order, claim.receipts, isInterState(vendor.state, finance.tax.homeState), procurement)
    // Same vendor, date and total as a live bill: warned about, and held if the admin asks for that.
    const twin = sameVendor.docs.find(doc => SPENDING(doc.data().status) && doc.data().billDate === bill.billDate && doc.data().totalPaise === bill.totalPaise)
    const duplicateHold = !!twin && procurement.holdDuplicates
    const warning = twin ? `Bill ${String(twin.data().number)} from this vendor has the same date and total` : ''
    const holdReason = holdWords(match?.reasons ?? [], duplicateHold ? warning : '')
    const checked = {
      ...(match ? { poId, grnIds, matchStatus: match.reasons.length ? 'mismatch' : 'matched', matchReasons: match.reasons } : {}),
      ...(twin ? { duplicateOf: twin.id, duplicateHold, duplicateNote: warning } : {}),
      ...(holdReason ? { hold: true, holdReason } : {}),
    }
    const assigned = await nextNumber(tx, entity, 'bill', bill.billDate, bill.projectId)
    const overBudget = check.result === 'ok' ? null : { mode: check.result, budgetPaise: check.budgetPaise, afterPaise: check.afterPaise, periodKey: period }
    tx.set(ref, { ...bill, ...(unitId ? { unitId } : {}), number: assigned, series: 'bill', paidPaise: 0, status: check.result === 'approval' ? 'pending-approval' : 'open', overBudget, ...checked, archived: false, createdBy: actor.email, created: FieldValue.serverTimestamp() })
    if (numberKey) tx.set(numberRef, { billId: ref.id, vendorId, active: true })
    tx.set(slotRef, { count: (Number(slotSnap.data()?.count) || 0) + 1, lastBillId: ref.id })
    for (const receipt of match?.free ?? []) tx.update(db.doc(`grns/${receipt.id}`), { billId: ref.id })
    return { number: assigned, check, overBudget, checked, warning }
  })
  const { number, check, overBudget, checked, warning } = result
  const needsApproval = check.result === 'approval'
  if (needsApproval) {
    await submitServerApproval(db, { type: 'over-budget', subjectId: ref.id, amount: bill.taxablePaise, requestedBy: actor.email, summary: `Bill ${number} is over budget by ${check.afterPaise - check.budgetPaise} paise (${bill.vendorBillNo || 'expense'})` })
  } else if (check.result === 'flag') {
    // budget.notify lists roles; the allowlist maps them to people.
    const people = policy.notify.length ? (await db.collection('allowlist').where('role', 'in', policy.notify).get()).docs.map(doc => doc.id) : []
    for (const email of people) await db.doc(`notifications/over-budget-${ref.id}-${email}`).set({ toEmail: email, kind: 'over_budget', leadId: '', title: `Bill ${number} is over budget`, at: new Date().toISOString(), read: false })
  }
  return { id: ref.id, number, status: needsApproval ? 'pending-approval' : 'open', overBudget, ...checked, ...(warning ? { warning } : {}) }
})

export const billCancel = onCall(async request => {
  const db = getFirestore()
  const { actor } = await requireFinance(db, request, 'recordBill')
  const data = (request.data ?? {}) as Row
  const id = text(data.id, 200)
  const reason = text(data.reason, 500)
  if (!reason) throw new HttpsError('invalid-argument', 'Give a reason')
  if (!id || id.includes('/')) throw new HttpsError('not-found', 'Bill not found')
  const ref = db.doc(`crm_bills/${id}`)
  // One transaction: the bill, its number and its goods receipts are released together.
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref)
    if (!snap.exists) throw new HttpsError('not-found', 'Bill not found')
    const bill = snap.data() as Row
    if (bill.status === 'cancelled') throw new HttpsError('failed-precondition', 'The bill is already cancelled')
    const payments = await tx.get(db.collection('crm_vendor_payments').where('vendorId', '==', bill.vendorId).where('status', 'in', ACTIVE_PAYMENT))
    const paying = payments.docs.some(doc => ((doc.data().allocations ?? []) as { rowId?: string; billId?: string }[]).some(row => (row.billId ?? row.rowId) === id))
    if (paying || Number(bill.paidPaise) > 0) throw new HttpsError('failed-precondition', 'The bill has active payments; reverse them first')
    const receipts = bill.poId ? (await tx.get(db.collection('grns').where('billId', '==', id))).docs : []
    // A receipt also named by another live bill passes to it (a released one first), so a third cannot claim the goods.
    const others = receipts.length
      ? (await tx.get(db.collection('crm_bills').where('poId', '==', bill.poId))).docs.filter(doc => doc.id !== id && SPENDING(doc.data().status))
          .sort((a, b) => Number(!!b.data().releasedBy) - Number(!!a.data().releasedBy))
      : []
    const numberKey = String(bill.vendorBillNo ?? '').trim().toLowerCase()
    if (numberKey) tx.set(db.doc(`crm_bill_keys/${String(bill.vendorId)}_${encodeURIComponent(numberKey)}`), { billId: id, vendorId: bill.vendorId, active: false })
    tx.update(ref, { status: 'cancelled', cancelReason: reason, cancelledBy: actor.email, cancelledAt: FieldValue.serverTimestamp() })
    for (const receipt of receipts) {
      const heir = others.find(doc => ((doc.data().grnIds ?? []) as string[]).includes(receipt.id))
      tx.update(db.doc(`grns/${receipt.id}`), { billId: heir?.id ?? '' })
    }
  })
  return { id }
})
