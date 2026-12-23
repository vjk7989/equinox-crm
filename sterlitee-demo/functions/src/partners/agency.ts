// Agency contracts, targets, people, claims and termination.
import '../options'
import { FieldValue, getFirestore, type Firestore, type QuerySnapshot } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { billCreate } from '../finance/bills'
import { requireFinance } from '../finance/financeAccess'
import { claimKeyPath, createClaim } from './claimsLib'
import { dateOf, idOf, text } from './partnersLib'
import { revokeLogins } from './partnerStore'

type Row = Record<string, unknown>
const MAX_STAFF = 100
const DEAD_BILL = ['cancelled', 'rejected']
// Well past the callable's time limit.
const BILLING_STALE_MS = 5 * 60_000

const count = (value: unknown, label: string): number => {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new HttpsError('invalid-argument', `${label} must be a whole number, zero or more`)
  return value as number
}

async function agencyOf(db: Firestore, value: unknown) {
  const id = idOf(value, 'Partner')
  const ref = db.doc(`crm_partners/${id}`)
  const partner = (await ref.get()).data()
  if (partner?.kind !== 'agency') throw new HttpsError('not-found', 'Agency not found')
  return { id, ref, partner }
}

const openAgency = async (db: Firestore, value: unknown) => {
  const agency = await agencyOf(db, value)
  if (agency.partner.archived === true) throw new HttpsError('failed-precondition', 'The agency is archived')
  return agency
}

export const agencyContractSave = onCall(async request => {
  const db = getFirestore()
  const { actor } = await requireFinance(db, request, 'commission')
  const data = (request.data ?? {}) as Row
  const { id: partnerId } = await openAgency(db, data.partnerId)
  const title = text(data.title, 'Title', 120)
  const from = dateOf(data.from, 'Start date')
  const to = dateOf(data.to, 'End date')
  if (!title || !from) throw new HttpsError('invalid-argument', 'Title and start date are required')
  if (to && to < from) throw new HttpsError('invalid-argument', 'The end date is before the start date')
  const contract = { partnerId, title, from, to, amountPaise: count(data.amountPaise ?? 0, 'Amount'), terms: text(data.terms, 'Terms', 2000), status: data.status === 'ended' ? 'ended' : 'active', updatedBy: actor.email, updated: FieldValue.serverTimestamp() }
  if (!data.id) {
    const ref = db.collection('agency_contracts').doc()
    await ref.create(contract)
    return { id: ref.id }
  }
  const ref = db.doc(`agency_contracts/${idOf(data.id, 'Contract')}`)
  const existing = (await ref.get()).data()
  if (existing?.partnerId !== partnerId) throw new HttpsError('not-found', 'Contract not found')
  await ref.update(contract)
  return { id: ref.id }
})

export const agencyTargetSave = onCall(async request => {
  const db = getFirestore()
  const { actor } = await requireFinance(db, request, 'commission')
  const data = (request.data ?? {}) as Row
  const { id: partnerId } = await openAgency(db, data.partnerId)
  const month = text(data.month, 'Month', 7)
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new HttpsError('invalid-argument', 'Month must be YYYY-MM')
  const id = `${partnerId}_${month}`
  await db.doc(`agency_targets/${id}`).set({ partnerId, month, leads: count(data.leads, 'Leads'), visits: count(data.visits, 'Visits'), bookings: count(data.bookings, 'Bookings'), updatedBy: actor.email, updated: FieldValue.serverTimestamp() })
  return { id }
})

// The whole list is replaced; portal logins are managed separately.
export const agencyStaffSave = onCall(async request => {
  const db = getFirestore()
  const { actor } = await requireFinance(db, request, 'commission')
  const data = (request.data ?? {}) as Row
  const { ref } = await openAgency(db, data.partnerId)
  if (!Array.isArray(data.staff) || data.staff.length > MAX_STAFF) throw new HttpsError('invalid-argument', `Staff must be a list of at most ${MAX_STAFF}`)
  const staff = data.staff.map(item => {
    const person = (item ?? {}) as Row
    const name = text(person.name, 'Name', 120)
    if (!name) throw new HttpsError('invalid-argument', 'Every person needs a name')
    return { name, role: text(person.role, 'Role', 60), phone: text(person.phone, 'Phone', 30), email: text(person.email, 'Email', 120) }
  })
  await ref.update({ staff, updatedBy: actor.email, updated: FieldValue.serverTimestamp() })
  return { count: staff.length }
})

export const agencyClaimSave = onCall(async request => {
  const db = getFirestore()
  const { actor } = await requireFinance(db, request, 'commission')
  const data = (request.data ?? {}) as Row
  return createClaim(db, idOf(data.partnerId, 'Partner'), data, actor.email)
})

export const agencyClaimReject = onCall(async request => {
  const db = getFirestore()
  const { actor } = await requireFinance(db, request, 'commission')
  const data = (request.data ?? {}) as Row
  const id = idOf(data.id, 'Claim')
  const reason = text(data.reason, 'Reason', 300)
  if (!reason) throw new HttpsError('invalid-argument', 'Reason is required')
  return db.runTransaction(async tx => {
    const ref = db.doc(`agency_claims/${id}`)
    const claim = (await tx.get(ref)).data()
    if (claim?.status !== 'submitted') throw new HttpsError('failed-precondition', 'Only a submitted claim can be rejected')
    // The number is freed so a corrected claim can be sent.
    tx.set(db.doc(claimKeyPath(String(claim.partnerId), String(claim.invoiceNo))), { claimId: '' })
    tx.update(ref, { status: 'rejected', reason, rejectedBy: actor.email })
    return { id }
  })
})

// Staff add the accounting heads; the vendor, number, date and amount come from the claim. billCreate applies its own permission, duplicate, budget and approval checks.
export const agencyClaimBill = onCall(async request => {
  const db = getFirestore()
  await requireFinance(db, request, 'commission')
  const data = (request.data ?? {}) as Row
  const id = idOf(data.id, 'Claim')
  const ref = db.doc(`agency_claims/${id}`)
  const first = (await ref.get()).data()
  if (!first) throw new HttpsError('not-found', 'Claim not found')
  const { partner } = await agencyOf(db, first.partnerId)
  // Claims sent before a termination are still settled.
  if (partner.archived === true && !partner.terminatedAt) throw new HttpsError('failed-precondition', 'The agency is archived')
  if (!partner.vendorId) throw new HttpsError('failed-precondition', 'Link the agency to a vendor first')
  const vendorBills = db.collection('crm_bills').where('vendorId', '==', partner.vendorId)
  // A vendor's invoice number is recorded once, so a live bill matching it, its date and its amount is this claim's bill.
  const billOf = (bills: QuerySnapshot, claim: Row) => bills.docs.find(doc => {
    const bill = doc.data()
    return !DEAD_BILL.includes(String(bill.status)) && String(bill.vendorBillNo ?? '').trim().toLowerCase() === String(claim.invoiceNo).trim().toLowerCase() && bill.billDate === claim.invoiceDate && bill.taxablePaise === claim.amountPaise
  })
  const link = (billId: string) => ref.update({ status: 'billed', billId })
  // What staff should be told about the bill just made: a hold, or that it repeats another.
  type Flags = { hold?: boolean; holdReason?: string; warning?: string }
  const flags = ({ hold, holdReason, warning }: Flags) => ({ ...(hold ? { hold, holdReason } : {}), ...(warning ? { warning } : {}) })

  await ref.update({ billRequestedBy: request.auth?.token.email ?? '' })
  // Status check and claim on the billing in one step, so a rejection or a second click cannot slip between them.
  const found = await db.runTransaction(async tx => {
    const claim = (await tx.get(ref)).data()!
    const oldBill = claim.billId ? (await tx.get(db.doc(`crm_bills/${String(claim.billId)}`))).data() : undefined
    const dead = claim.status === 'billed' && DEAD_BILL.includes(String(oldBill?.status))
    if (claim.status !== 'submitted' && claim.status !== 'billing' && !dead) throw new HttpsError('failed-precondition', 'This claim cannot be billed')
    const made = billOf(await tx.get(vendorBills), claim)
    if (made) return { id: made.id, number: String(made.data().number), status: String(made.data().status), hold: made.data().hold === true, holdReason: String(made.data().holdReason ?? ''), warning: String(made.data().duplicateNote ?? '') }
    // An attempt that died without a bill is taken over once it cannot still be running.
    if (claim.status === 'billing' && Date.now() - Number(claim.billingAt ?? 0) < BILLING_STALE_MS) throw new HttpsError('failed-precondition', 'This claim is being billed. Try again in a few minutes.')
    tx.update(ref, { status: 'billing', billingAt: Date.now() })
    return null
  })
  if (found) {
    await link(found.id)
    return { id, billId: found.id, number: found.number, billStatus: found.status, ...flags(found) }
  }
  const claim = first
  // Server-only mark: a claim's bill never needs a purchase order.
  const fromClaim = { ...request, fromClaim: true }
  const bill = await billCreate.run({ ...fromClaim, data: {
    kind: 'bill', vendorId: partner.vendorId, vendorBillNo: claim.invoiceNo, billDate: claim.invoiceDate, taxable: (Number(claim.amountPaise) / 100).toFixed(2),
    projectId: data.projectId, entityId: data.entityId, departmentId: data.departmentId, headId: data.headId, gstRateBp: data.gstRateBp, tdsSection: data.tdsSection,
  } }).catch(async (error: unknown) => {
    // It may have failed after writing the bill; the claim then points at that bill and never goes back to submitted.
    const made = billOf(await vendorBills.get(), claim)
    if (made) await link(made.id)
    else await db.runTransaction(async tx => {
      if ((await tx.get(ref)).data()?.status === 'billing') tx.update(ref, { status: 'submitted' })
    })
    throw error
  }) as { id: string; number: string; status: string } & Flags
  await link(bill.id)
  return { id, billId: bill.id, number: bill.number, billStatus: bill.status, ...flags(bill) }
})

// Ends contracts and every login at once. Running it again only repeats the login closing.
export const agencyTerminate = onCall(async request => {
  const db = getFirestore()
  const { actor } = await requireFinance(db, request, 'commission')
  const data = (request.data ?? {}) as Row
  const reason = text(data.reason, 'Reason', 300)
  if (!reason) throw new HttpsError('invalid-argument', 'Reason is required')
  const { id, ref, partner } = await agencyOf(db, data.id)
  // A restored agency keeps its old termination date, so being live again is what counts.
  if (!partner.terminatedAt || partner.archived !== true) {
    const contracts = (await db.collection('agency_contracts').where('partnerId', '==', id).get()).docs.filter(doc => doc.data().status === 'active')
    for (const contract of contracts) await contract.ref.update({ status: 'terminated', updatedBy: actor.email })
    const at = new Date().toISOString()
    await ref.update({ archived: true, archivedBy: actor.email, archivedAt: FieldValue.serverTimestamp(), terminatedAt: at, terminatedBy: actor.email, terminatedReason: reason, version: Number(partner.version) + 1 })
  }
  await revokeLogins(db, id, actor.email)
  return { id }
})
