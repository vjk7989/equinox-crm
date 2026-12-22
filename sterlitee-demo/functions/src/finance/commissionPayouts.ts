import '../options'
import { FieldValue, type Firestore } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { clawbackFor, netPayout, sanitizeCommission, statementRows, type StatementEntry } from '../crm/commissionLib'
import { entityOfProject, sanitizeEntities, sanitizeProjectMeta } from '../crm/entityLib'
import { fyOf, istDate, pdfRupees } from '../crm/moneyLib'
import { tdsTable, isInterState } from '../crm/payablesLib'
import { gstOnTaxable, tdsOn } from '../crm/taxLib'
import { submitServerApproval } from '../crmApprovals'
import { renderLetter } from '../hr/pdf'
import { nextNumber } from '../numbering'
import { syncBookingCommission } from './commissions'
import { docId, isoDate, requireFinance, str, type Row } from './treasuryCommon'

const TDS_SECTION = '194H'
const DEFAULT_GST_BP = 1800
const PAN = /^[A-Z]{5}[0-9]{4}[A-Z]$/
const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/
const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
type Entry = Row & { id: string }

// Partner tax profile. Server-only; the commission payout reads it for TDS and GST.
export const commissionPartnerSave = onCall(async request => {
  const { db, actor } = await requireFinance(request, 'commission')
  const data = (request.data ?? {}) as Row
  const partnerId = docId(data.partnerId, 'Partner')
  const pan = str(data.pan, 10).toUpperCase()
  const gstin = str(data.gstin, 15).toUpperCase()
  if (pan && !PAN.test(pan)) throw new HttpsError('invalid-argument', 'PAN is not valid')
  if (gstin && !GSTIN.test(gstin)) throw new HttpsError('invalid-argument', 'GSTIN is not valid')
  const payeeKind = data.payeeKind === 'individual' ? 'individual' : 'company'
  const gstRateBp = data.gstRateBp === undefined ? DEFAULT_GST_BP : data.gstRateBp
  if (typeof gstRateBp !== 'number' || !Number.isInteger(gstRateBp) || gstRateBp < 0 || gstRateBp > 10000) throw new HttpsError('invalid-argument', 'GST rate must be 0 to 10000 basis points')
  await db.doc(`crm_commission_partners/${partnerId}`).set({ name: str(data.name, 120), pan, gstin, state: str(data.state, 60), payeeKind, gstRateBp, updatedBy: actor.email, updated: FieldValue.serverTimestamp() })
  return { partnerId }
})

// The partner's invoice for a booking is what makes the commission payable.
export const commissionInvoiceRecord = onCall(async request => {
  const { db, actor } = await requireFinance(request, 'commission')
  const data = (request.data ?? {}) as Row
  const bookingId = docId(data.bookingId, 'Booking')
  const ref = db.doc(`crm_commissions/C-${bookingId}`)
  const entry = (await ref.get()).data()
  if (!entry) throw new HttpsError('not-found', 'No commission for this booking')
  await ref.update({ invoiceReceivedOn: isoDate(data.invoiceOn, 'Invoice date'), invoiceNo: str(data.invoiceNo, 60), invoiceBy: actor.email })
  await syncBookingCommission(db, bookingId)
  return { id: ref.id }
})

async function entitySettings(db: Firestore) {
  const doc = (await db.doc('shared_documents/crm_settings').get()).data()?.doc as Row | undefined
  const entities = sanitizeEntities(doc?.entities)
  return { entities, projectMeta: sanitizeProjectMeta(doc?.projectMeta, entities) }
}

const rowsOf = async (db: Firestore, field: string, value: string): Promise<Entry[]> =>
  (await db.collection('crm_commissions').where(field, '==', value).get()).docs.map(d => ({ id: d.id, ...(d.data() as Row) }))

// Locks the partner's eligible entries into one payout request: net of open clawbacks, TDS 194H, GST when the partner has a GSTIN.
export const commissionPayoutRequest = onCall({ timeoutSeconds: 120 }, async request => {
  const { db, actor, settings } = await requireFinance(request, 'commission')
  const data = (request.data ?? {}) as Row
  const partnerId = docId(data.partnerId, 'Partner')
  const wanted = Array.isArray(data.entryIds) ? new Set(data.entryIds.map(String)) : null
  const all = (await rowsOf(db, 'partnerId', partnerId)).filter(e => e.archived !== true && e.status === 'eligible' && !e.payoutId && e.disputed !== true)
  const accruals = all.filter(e => (e.kind === 'accrual' || e.kind === 'adjustment') && (!wanted || wanted.has(e.id)))
  if (!accruals.length) throw new HttpsError('failed-precondition', 'Nothing is payable for this partner')
  const clawbacks = all.filter(e => e.kind === 'clawback' && num(e.accruedPaise) > num(e.appliedPaise))
  const entityId = String(accruals[0].entityId)
  if (accruals.some(e => e.entityId !== entityId) || clawbacks.some(e => e.entityId !== entityId)) throw new HttpsError('failed-precondition', 'Entries belong to different companies; pay them one company at a time')

  // A net-negative set of adjustments is carried as extra clawback.
  const signed = accruals.reduce((sum, e) => sum + num(e.accruedPaise), 0)
  const openClawback = clawbacks.reduce((sum, e) => sum + num(e.accruedPaise) - num(e.appliedPaise), 0) + Math.max(0, -signed)
  const { grossPaise, clawbackAppliedPaise, netPaise: commissionNet, clawbackCarriedPaise } = netPayout(Math.max(0, signed), openClawback)

  const profile = ((await db.doc(`crm_commission_partners/${partnerId}`).get()).data() ?? {}) as Row
  const today = istDate()
  const fy = fyOf(today)
  const history = (await db.collection('crm_commission_payouts').where('partnerId', '==', partnerId).get()).docs.map(d => d.data() as Row)
  const ytdPaise = history.filter(p => p.fy === fy && ['requested', 'approved', 'paid'].includes(String(p.status))).reduce((sum, p) => sum + num(p.tdsBasePaise), 0)
  let tdsPaise: number
  try {
    tdsPaise = tdsOn(commissionNet, TDS_SECTION, profile.payeeKind === 'individual' ? 'individual' : 'company', tdsTable(settings), ytdPaise)
  } catch (error) {
    throw new HttpsError('failed-precondition', error instanceof Error ? error.message : 'TDS could not be worked out')
  }
  const gstin = typeof profile.gstin === 'string' ? profile.gstin : ''
  const gst = gstin ? gstOnTaxable(commissionNet, typeof profile.gstRateBp === 'number' ? profile.gstRateBp : DEFAULT_GST_BP, isInterState(typeof profile.state === 'string' ? profile.state : undefined, settings.tax.homeState)) : { cgst: 0, sgst: 0, igst: 0, total: 0 }
  const netPaise = commissionNet + gst.total - tdsPaise

  const payoutRef = db.collection('crm_commission_payouts').doc()
  const lockedClaw: { entry: Entry; apply: number }[] = []
  let left = clawbackAppliedPaise
  for (const e of clawbacks) {
    const apply = Math.min(left, num(e.accruedPaise) - num(e.appliedPaise))
    if (apply > 0) { lockedClaw.push({ entry: e, apply }); left -= apply }
  }
  await db.runTransaction(async tx => {
    const fresh = await Promise.all([...accruals, ...lockedClaw.map(c => c.entry)].map(e => tx.get(db.doc(`crm_commissions/${e.id}`))))
    if (fresh.some(s => !s.exists || s.data()?.payoutId || s.data()?.status !== 'eligible' || s.data()?.disputed === true)) throw new HttpsError('aborted', 'Entries changed; try again')
    tx.set(payoutRef, {
      entityId, projectId: String(accruals[0].projectId ?? ''), partnerId, partnerName: str(profile.name, 120), fy, entryIds: [...accruals.map(e => e.id), ...lockedClaw.map(c => c.entry.id)], clawbackIds: lockedClaw.map(c => ({ id: c.entry.id, applied: c.apply })),
      grossPaise, clawbackAppliedPaise, clawbackCarriedPaise, adjustmentCarryPaise: Math.max(0, -signed), tdsSection: TDS_SECTION, tdsBasePaise: commissionNet, tdsPaise, gstPaise: gst.total, gst, netPaise,
      status: 'requested', approvalId: '', requestedBy: actor.email, archived: false, created: FieldValue.serverTimestamp(),
    })
    for (const e of accruals) tx.update(db.doc(`crm_commissions/${e.id}`), { status: 'in-payout', payoutId: payoutRef.id })
    for (const c of lockedClaw) {
      const total = num(c.entry.appliedPaise) + c.apply
      const done = total >= num(c.entry.accruedPaise)
      tx.update(db.doc(`crm_commissions/${c.entry.id}`), { appliedPaise: total, ...(done ? { status: 'in-payout', payoutId: payoutRef.id } : {}) })
    }
  })
  try {
    const approval = await submitServerApproval(db, { type: 'commission-payout', subjectId: payoutRef.id, amount: netPaise, requestedBy: actor.email, summary: `Commission payout to ${str(profile.name, 80) || partnerId}` })
    await payoutRef.update({ approvalId: approval.id })
    return { id: payoutRef.id, approvalId: approval.id, grossPaise, clawbackAppliedPaise, tdsPaise, gstPaise: gst.total, netPaise }
  } catch (error) {
    await releasePayout(db, payoutRef.id, 'approval-failed')
    throw error
  }
})

// Puts a not-yet-paid payout's entries back (and gives clawback its balance back). The payout row stays as 'cancelled'.
// An entry of a booking cancelled meanwhile is reversed instead, and that booking's clawback drops to what is still paid; the rest are re-checked for eligibility.
async function releasePayout(db: Firestore, payoutId: string, reason: string): Promise<void> {
  const ref = db.doc(`crm_commission_payouts/${payoutId}`)
  const before = (await ref.get()).data() as Row | undefined
  if (!before || !['requested', 'approved'].includes(String(before.status))) throw new HttpsError('failed-precondition', 'Only a payout that is not paid can be cancelled')
  const ids = before.entryIds as string[]
  const policy = sanitizeCommission(((await db.doc('shared_documents/crm_settings').get()).data()?.doc as Row | undefined)?.commission).clawback
  const reversedIds = new Map<string, string>()
  const clawbacks = new Map<string, number>()
  const bookings = new Set<string>()
  for (const id of ids) {
    const e = (await db.doc(`crm_commissions/${id}`).get()).data() as Row | undefined
    if (!e || e.kind === 'clawback' || typeof e.bookingId !== 'string') continue
    bookings.add(e.bookingId)
    if ((await db.doc(`crm_bookings/${e.bookingId}`).get()).data()?.status !== 'cancelled') continue
    reversedIds.set(id, e.bookingId)
  }
  for (const bookingId of new Set(reversedIds.values())) {
    const rows = (await rowsOf(db, 'bookingId', bookingId)).filter(e => e.kind !== 'clawback')
    const kept = rows.filter(e => !reversedIds.has(e.id) && e.status !== 'reversed')
    const accrued = kept.reduce((sum, e) => sum + num(e.accruedPaise), 0)
    const paid = kept.filter(e => e.status === 'paid' || e.status === 'in-payout').reduce((sum, e) => sum + num(e.accruedPaise), 0)
    clawbacks.set(bookingId, clawbackFor({ accruedPaise: Math.max(0, accrued), paidPaise: Math.max(0, paid), policy }).clawbackPaise)
  }
  await db.runTransaction(async tx => {
    const payout = (await tx.get(ref)).data() as Row | undefined
    if (!payout || !['requested', 'approved'].includes(String(payout.status))) throw new HttpsError('failed-precondition', 'Only a payout that is not paid can be cancelled')
    const applied = new Map((Array.isArray(payout.clawbackIds) ? (payout.clawbackIds as Row[]) : []).map(c => [String(c.id), num(c.applied)]))
    const entries = await Promise.all(ids.map(async id => ({ id, data: (await tx.get(db.doc(`crm_commissions/${id}`))).data() as Row | undefined })))
    const markers = await Promise.all([...clawbacks.keys()].map(async bookingId => ({ bookingId, ref: db.doc(`crm_commissions/C-${bookingId}-CB`), data: (await tx.get(db.doc(`crm_commissions/C-${bookingId}-CB`))).data() as Row | undefined })))
    for (const { id, data } of entries) {
      if (!data) continue
      const back = applied.get(id)
      if (back !== undefined) tx.update(db.doc(`crm_commissions/${id}`), { status: 'eligible', payoutId: '', appliedPaise: Math.max(0, num(data.appliedPaise) - back) })
      else tx.update(db.doc(`crm_commissions/${id}`), reversedIds.has(id) ? { status: 'reversed', payoutId: '' } : { status: 'eligible', payoutId: '' })
    }
    for (const marker of markers) {
      if (!marker.data) continue
      const next = Math.max(clawbacks.get(marker.bookingId) ?? 0, num(marker.data.appliedPaise))
      tx.update(marker.ref, { accruedPaise: next, status: next > num(marker.data.appliedPaise) ? 'eligible' : 'reversed' })
    }
    tx.update(ref, { status: 'cancelled', cancelReason: reason, cancelledAt: FieldValue.serverTimestamp() })
  })
  // Entries go back as eligible; the sync downgrades any whose conditions no longer hold.
  for (const bookingId of bookings) await syncBookingCommission(db, bookingId)
}

export const commissionPayoutCancel = onCall(async request => {
  const { db } = await requireFinance(request, 'commission')
  const id = docId(((request.data ?? {}) as Row).payoutId, 'Payout')
  await releasePayout(db, id, str(((request.data ?? {}) as Row).reason, 300) || 'cancelled')
  return { id }
})

// Recording is a separate step after approval (ADR 4): it numbers the payout and marks the entries paid.
export const commissionPayoutRecord = onCall({ timeoutSeconds: 60 }, async request => {
  const { db, actor } = await requireFinance(request, 'commission')
  const data = (request.data ?? {}) as Row
  const paidOn = isoDate(data.paidOn, 'Paid on')
  if (paidOn > istDate()) throw new HttpsError('invalid-argument', 'The date cannot be in the future')
  const mode = str(data.mode, 40)
  if (!mode) throw new HttpsError('invalid-argument', 'Mode is required')
  const entitySet = await entitySettings(db)
  const ref = db.doc(`crm_commission_payouts/${docId(data.payoutId, 'Payout')}`)
  return db.runTransaction(async tx => {
    const payout = (await tx.get(ref)).data() as Row | undefined
    if (!payout) throw new HttpsError('not-found', 'Payout not found')
    if (payout.status !== 'approved') throw new HttpsError('failed-precondition', payout.status === 'paid' ? 'Already recorded as paid' : 'The payout is not approved')
    const entity = entitySet.entities.find(e => e.id === payout.entityId) ?? entityOfProject(entitySet, String(payout.projectId ?? ''))
    // A clawback that is only partly applied stays open with its remaining balance; a net-negative adjustment carry becomes a clawback row.
    const locked = await Promise.all((payout.entryIds as string[]).map(async id => ({ id, data: (await tx.get(db.doc(`crm_commissions/${id}`))).data() as Row | undefined })))
    if (locked.some(e => e.data?.disputed === true)) throw new HttpsError('failed-precondition', 'A commission in this payout is disputed; settle the dispute or cancel the payout')
    const number = await nextNumber(tx, entity, 'commission', paidOn, String(payout.projectId ?? ''))
    for (const { id, data: e } of locked) {
      const open = e?.kind === 'clawback' && num(e.appliedPaise) < num(e.accruedPaise)
      tx.update(db.doc(`crm_commissions/${id}`), open ? { payoutId: '' } : { status: 'paid', paidOn })
    }
    if (num(payout.adjustmentCarryPaise) > 0) {
      tx.set(db.doc(`crm_commissions/CF-${ref.id}`), { bookingId: '', partnerId: payout.partnerId, entityId: payout.entityId, projectId: payout.projectId, fy: payout.fy, kind: 'clawback', accruedPaise: num(payout.adjustmentCarryPaise), appliedPaise: 0, status: 'eligible', payoutId: '', accruedOn: paidOn, source: `payout ${ref.id}`, archived: false, createdBy: 'system', created: FieldValue.serverTimestamp() })
    }
    tx.update(ref, { status: 'paid', number, mode, reference: str(data.reference, 100), bankAccountId: str(data.bankAccountId, 100), paidOn, reconciled: false, paidBy: actor.email, paidAt: FieldValue.serverTimestamp() })
    return { id: ref.id, number }
  })
})

// Running statement for one partner; `pdf: true` also returns the PDF (base64) rendered with the letter template.
export const commissionStatement = onCall({ timeoutSeconds: 60 }, async request => {
  const { db } = await requireFinance(request, 'commission')
  const data = (request.data ?? {}) as Row
  const partnerId = docId(data.partnerId, 'Partner')
  const entries: StatementEntry[] = []
  const mine = await rowsOf(db, 'partnerId', partnerId)
  for (const e of mine) {
    if (e.archived === true || e.status === 'reversed') continue
    const date = str(e.accruedOn, 10)
    const amount = num(e.accruedPaise)
    if (e.kind === 'clawback') { if (amount > 0) entries.push({ id: e.id, date, kind: 'clawback', amountPaise: amount, ref: String(e.bookingId) }) }
    else if (amount >= 0) entries.push({ id: e.id, date, kind: 'accrual', amountPaise: amount, ref: String(e.bookingId) })
    else entries.push({ id: e.id, date, kind: 'clawback', amountPaise: -amount, ref: String(e.bookingId) })
  }
  for (const doc of (await db.collection('crm_commission_payouts').where('partnerId', '==', partnerId).get()).docs) {
    const p = doc.data() as Row
    if (p.status === 'paid') entries.push({ id: doc.id, date: String(p.paidOn), kind: 'payout', amountPaise: num(p.grossPaise) - num(p.clawbackAppliedPaise), ref: String(p.number ?? '') })
  }
  const rows = statementRows(entries)
  const closingPaise = rows.length ? rows[rows.length - 1].balancePaise : 0
  if (data.pdf !== true) return { rows, closingPaise }
  const profile = ((await db.doc(`crm_commission_partners/${partnerId}`).get()).data() ?? {}) as Row
  const entitySet = await entitySettings(db)
  const entity = entitySet.entities.find(e => e.id === mine[0]?.entityId) ?? entitySet.entities[0] ?? { name: '' }
  const lines = rows.map(r => `${r.date}  ${r.kind}  ${r.ref ?? ''}  Dr ${pdfRupees(r.debitPaise)}  Cr ${pdfRupees(r.creditPaise)}  Balance ${pdfRupees(r.balancePaise)}`)
  const pdf = await renderLetter(`Commission statement - ${str(profile.name, 80) || partnerId}`, [`As on ${istDate()}`, ...lines, `Closing balance payable: ${pdfRupees(closingPaise)}`], { name: entity.name })
  return { rows, closingPaise, pdfBase64: Buffer.from(pdf).toString('base64') }
})
