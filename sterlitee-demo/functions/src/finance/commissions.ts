import '../options'
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore'
import { onDocumentWritten } from 'firebase-functions/v2/firestore'
import { accrue, clawbackFor, eligible, pickRule, sanitizeCommission, type CommissionSettings } from '../crm/commissionLib'
import { entityOfProject, resolveTags, sanitizeEntities, sanitizeProjectMeta, type Tags } from '../crm/entityLib'
import { sanitizeLists } from '../crm/listsLib'
import { fyOf, istDate } from '../crm/moneyLib'
import { partnerIdOf, unrecordedPending, verifiedPartner, verifiedPath } from '../partners/verifiedLib'
import { TDS_MODE } from '../receipts'
import type { Row } from './treasuryCommon'

const OPEN = ['accrued', 'eligible']
const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)

async function loadSettings(db: Firestore) {
  const doc = (await db.doc('shared_documents/crm_settings').get()).data()?.doc as Row | undefined
  const entities = sanitizeEntities(doc?.entities)
  return { unrecorded: await unrecordedPending(db, doc), commission: sanitizeCommission(doc?.commission), lists: sanitizeLists(doc?.lists), entity: { entities, projectMeta: sanitizeProjectMeta(doc?.projectMeta, entities) } }
}

async function partnerOf(db: Firestore, booking: Row, list: ReturnType<typeof sanitizeLists>['channelPartners'], unrecorded: boolean): Promise<string> {
  const deal = booking.dealId ? (await db.doc(`crm_deals/${String(booking.dealId)}`).get()).data() : undefined
  const lead = typeof deal?.leadId === 'string' && deal.leadId ? (await db.doc(`crm_leads/${deal.leadId}`).get()).data() : undefined
  if (!lead) return ''
  // Not the lead's own field alone: a browser can write that one.
  return partnerIdOf(verifiedPartner(lead, (await db.doc(verifiedPath(String(deal?.leadId))).get()).data(), list, unrecorded), list)
}

async function receiptTotals(db: Firestore, bookingId: string, byTrack: boolean) {
  let receiptsPaise = 0
  let tds26qbPaise = 0
  let atsPaise = 0
  let atbPaise = 0
  for (const doc of (await db.collection('crm_receipts').where('bookingId', '==', bookingId).get()).docs) {
    const r = doc.data() as Row
    if (r.status !== 'active' || r.reversalOf) continue
    if (r.mode === TDS_MODE) tds26qbPaise += num(r.amountPaise)
    else receiptsPaise += num(r.amountPaise)
    const split = (r.trackSplit ?? {}) as Row
    atsPaise += num(split.ats)
    atbPaise += num(split.atb)
    if (!byTrack || !num(r.advancePaise)) continue
    // An advance counts for no track until it is applied; each use names the rows it went to.
    for (const application of (await db.collection(`crm_receipts/${doc.id}/applications`).get()).docs) {
      if (application.data().status !== 'active') continue
      for (const part of (application.data().allocations ?? []) as Row[]) {
        const track = (await db.doc(`crm_payments/${String(part.rowId)}`).get()).data()?.track
        if (track === 'ats') atsPaise += num(part.amountPaise)
        if (track === 'atb') atbPaise += num(part.amountPaise)
      }
    }
  }
  return { receiptsPaise, tds26qbPaise, split: { atsPaise, atbPaise } }
}

// The agreed value divided in the proportion of the booking's payment schedule; charges and design changes are not part of it.
async function scheduleSplit(db: Firestore, bookingId: string, agreedPaise: number) {
  const sums = { ats: 0, atb: 0, none: 0 }
  for (const doc of (await db.collection('crm_payments').where('bookingId', '==', bookingId).get()).docs) {
    const row = doc.data() as Row
    if (row.kind === 'charge' || row.designChangeId || row.archived === true) continue
    sums[row.track === 'ats' || row.track === 'atb' ? row.track : 'none'] += Math.round(num(row.amount) * 100)
  }
  const total = sums.ats + sums.atb + sums.none
  const atsPaise = total ? Math.round((agreedPaise * sums.ats) / total) : 0
  return { atsPaise, atbPaise: total ? Math.min(agreedPaise - atsPaise, Math.round((agreedPaise * sums.atb) / total)) : 0 }
}

// A dispute covers the whole booking, so an entry added later is frozen too.
const disputeOf = (entry: Row): Row => (entry.disputed === true ? { disputed: true, disputeReason: entry.disputeReason, disputedBy: entry.disputedBy, disputedAt: entry.disputedAt } : {})

// Makes crm_commissions match the booking: accrual on confirm, eligibility, adjustment after a payout, clawback on cancel. Safe to call any number of times.
export async function syncBookingCommission(db: Firestore, bookingId: string): Promise<void> {
  const booking = (await db.doc(`crm_bookings/${bookingId}`).get()).data() as Row | undefined
  if (!booking || (booking.status !== 'confirmed' && booking.status !== 'cancelled')) return
  const settings = await loadSettings(db)
  const entries: (Row & { id: string })[] = (await db.collection('crm_commissions').where('bookingId', '==', bookingId).get()).docs.map(d => ({ id: d.id, ...(d.data() as Row) }))
  const main = entries.find(e => e.id === `C-${bookingId}`)
  const now = Date.now()

  if (booking.status === 'cancelled') return cancelCommission(db, bookingId, entries, settings.commission, now)

  const partnerId = main ? String(main.partnerId) : await partnerOf(db, booking, settings.lists.channelPartners, settings.unrecorded)
  if (!partnerId) return
  const projectId = String(booking.projectId ?? '')
  const rule = main ? (main.ruleSnapshot as ReturnType<typeof pickRule>) : pickRule(settings.commission.rules, partnerId, projectId)
  if (!rule) return
  const resolved = resolveTags(settings.entity, { projectId, entityId: booking.entityId, unitId: booking.unitId })
  // TODO(FIN-A7 follow-up): an archived project still keeps its own tags for existing bookings.
  const tags: Tags = resolved.ok ? resolved.tags : { entityId: String(booking.entityId ?? entityOfProject(settings.entity, projectId).id), projectId }
  const bookedOn = typeof booking.bookedOn === 'string' && booking.bookedOn ? booking.bookedOn : istDate(now)
  const fy = main ? String(main.fy) : fyOf(bookedOn)
  let villaCountInFy = num(main?.villaCountInFy) || 1
  if (!main && rule.kind === 'slab') {
    const same = (await db.collection('crm_commissions').where('partnerId', '==', partnerId).where('kind', '==', 'accrual').get()).docs.filter(d => d.data().fy === fy && d.data().status !== 'reversed')
    villaCountInFy = same.length + 1
  }
  const byTrack = rule.atsRateBp !== undefined || rule.atbRateBp !== undefined
  const totals: { receiptsPaise?: number; tds26qbPaise?: number; split?: { atsPaise: number; atbPaise: number } } = rule.basis === 'receipts' ? await receiptTotals(db, bookingId, byTrack)
    : byTrack ? { split: await scheduleSplit(db, bookingId, num(booking.agreedValuePaise)) } : {}
  const basePaise = rule.basis === 'receipts' ? (totals.receiptsPaise ?? 0) + (totals.tds26qbPaise ?? 0) : num(booking.agreedValuePaise)
  const target = accrue({ rule, agreementValuePaise: num(booking.agreedValuePaise), ...totals, villaCountInFy })
  const adjustments = entries.filter(e => e.kind === 'adjustment')
  const check = (invoiceReceived: boolean) => eligible({ bookingConfirmed: true, agreementSigned: signed(booking, settings.lists), kycValid: booking.kycComplete === true, invoiceReceived }, settings.commission.eligibility)

  await db.runTransaction(async tx => {
    const mainRef = db.doc(`crm_commissions/C-${bookingId}`)
    const current = (await tx.get(mainRef)).data() as Row | undefined
    const base = { bookingId, partnerId, ...tags, fy, archived: false }
    if (!current) {
      const first = check(false)
      tx.set(mainRef, { ...base, kind: 'accrual', ruleSnapshot: rule, villaCountInFy, basePaise, accruedPaise: target, status: first.status === 'payable' ? 'eligible' : 'accrued', eligibility: { missing: first.missing }, payoutId: '', invoiceReceivedOn: '', accruedOn: istDate(now), createdBy: 'system', created: FieldValue.serverTimestamp() })
      return
    }
    const result = check(!!current.invoiceReceivedOn)
    const status = result.status === 'payable' ? 'eligible' : 'accrued'
    const total = num(current.accruedPaise) + adjustments.reduce((sum, a) => sum + num(a.accruedPaise), 0)
    const patch: Row = {}
    if (target !== total) {
      // Until money is paid out the entry itself follows the base; afterwards the difference is an adjustment entry.
      const untouched = !current.payoutId && !adjustments.length && OPEN.includes(String(current.status))
      if (untouched) Object.assign(patch, { accruedPaise: target, basePaise })
      else tx.set(db.doc(`crm_commissions/C-${bookingId}-A${adjustments.length + 1}`), { ...base, kind: 'adjustment', ...disputeOf(current), ruleSnapshot: rule, basePaise, accruedPaise: target - total, status, eligibility: { missing: result.missing }, payoutId: '', accruedOn: istDate(now), createdBy: 'system', created: FieldValue.serverTimestamp() })
    }
    const eligibility = { missing: result.missing }
    const stale = (e: Row) => OPEN.includes(String(e.status)) && !e.payoutId && (e.status !== status || String(((e.eligibility as Row | undefined)?.missing as string[] | undefined) ?? '') !== String(result.missing))
    if (stale(current)) Object.assign(patch, { status, eligibility })
    for (const adj of adjustments) if (stale(adj)) tx.update(db.doc(`crm_commissions/${String(adj.id)}`), { status, eligibility })
    if (Object.keys(patch).length) tx.update(mainRef, patch)
  })
}

// Agreement signed = the land agreement (ATS) is on the last active step of the admin's agreement-status list.
function signed(booking: Row, lists: ReturnType<typeof sanitizeLists>): boolean {
  const last = [...lists.agreementStatuses].reverse().find(item => item.active)
  return !!last && (booking.ats as Row | undefined)?.status === last.id
}

async function cancelCommission(db: Firestore, bookingId: string, entries: Row[], settings: CommissionSettings, now: number): Promise<void> {
  const accruals = entries.filter(e => e.kind === 'accrual' || e.kind === 'adjustment')
  if (!accruals.length || entries.some(e => e.kind === 'clawback')) return
  const paidPaise = accruals.filter(e => e.status === 'paid' || e.status === 'in-payout').reduce((sum, e) => sum + num(e.accruedPaise), 0)
  const accruedPaise = accruals.filter(e => e.status !== 'reversed').reduce((sum, e) => sum + num(e.accruedPaise), 0)
  const { clawbackPaise } = clawbackFor({ accruedPaise: Math.max(accruedPaise, 0), paidPaise: Math.max(paidPaise, 0), policy: settings.clawback })
  const main = accruals.find(e => e.kind === 'accrual') as Row
  await db.runTransaction(async tx => {
    const marker = db.doc(`crm_commissions/C-${bookingId}-CB`)
    if ((await tx.get(marker)).exists) return
    for (const e of accruals) if (OPEN.includes(String(e.status)) && !e.payoutId) tx.update(db.doc(`crm_commissions/${String(e.id)}`), { status: 'reversed', reversedAt: now })
    // In-payout counts as paid: the payout may still be recorded. Always written, even for 0, so a repeat run finds it; an open clawback is deducted from the partner's next payout.
    tx.set(marker, { bookingId, partnerId: main.partnerId, entityId: main.entityId, projectId: main.projectId, fy: main.fy, kind: 'clawback', accruedPaise: clawbackPaise, status: clawbackPaise > 0 ? 'eligible' : 'reversed', payoutId: '', accruedOn: istDate(now), archived: false, createdBy: 'system', created: FieldValue.serverTimestamp() })
  })
}

export const commissionOnBooking = onDocumentWritten('crm_bookings/{bookingId}', async event => {
  if (!event.data?.after.exists) return
  await syncBookingCommission(getFirestore(), event.params.bookingId)
})

// Receipts change the base only for receipts-basis rules; the sync is a no-op otherwise.
export const commissionOnReceipt = onDocumentWritten('crm_receipts/{receiptId}', async event => {
  const receipt = (event.data?.after.data() ?? event.data?.before.data()) as Row | undefined
  if (typeof receipt?.bookingId !== 'string') return
  await syncBookingCommission(getFirestore(), receipt.bookingId)
})
