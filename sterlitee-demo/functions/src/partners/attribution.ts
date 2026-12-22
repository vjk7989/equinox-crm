// Moving a customer between partners needs an approval. Only lead.partner changes; the locked first-source fields are never written.
import '../options'
import { getFirestore, FieldValue, type Firestore } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { registerApproval } from '../approvalRegistry'
import { sanitizeLists } from '../crm/listsLib'
import { submitServerApproval } from '../crmApprovals'
import { phoneKey } from '../leadIntake'
import { dayOf, enteredAt, isPartner, leadValueOf, phoneLockPath, protectionEnd } from './customerLib'
import { requireFinance } from '../finance/financeAccess'
import { partnerSettings } from './partnerSettingsLib'
import { idOf, text } from './partnersLib'
import { unrecordedPending, verifiedPartner, verifiedPath } from './verifiedLib'

type Row = Record<string, unknown>
const TYPE = 'attribution'

export type AttributionEntry = { at: string; day: string; partnerId: string; partnerName: string; source: string }

const keyOf = (lead: Row): string => String(lead.phoneKey || phoneKey(String(lead.phone ?? '')))

async function partnersOf(db: Firestore) {
  return (await db.collection('crm_partners').where('kind', '==', 'cp').get()).docs.map(doc => ({ id: doc.id, data: doc.data() as Row }))
}

// Accrued and paid commission keeps its partner, so the requester is told when there is some.
async function commissionState(db: Firestore, leadId: string): Promise<'none' | 'accrued' | 'paid'> {
  let state: 'none' | 'accrued' = 'none'
  for (const deal of (await db.collection('crm_deals').where('leadId', '==', leadId).get()).docs) {
    for (const booking of (await db.collection('crm_bookings').where('dealId', '==', deal.id).get()).docs) {
      const rows = (await db.collection('crm_commissions').where('bookingId', '==', booking.id).get()).docs.map(doc => doc.data()).filter(row => row.kind !== 'clawback' && row.status !== 'reversed')
      if (rows.some(row => row.status === 'paid' || row.status === 'in-payout')) return 'paid'
      if (rows.length) state = 'accrued'
    }
  }
  return state
}

// Server-stamped entries for this customer, oldest first: the lead's own first entry and the partner registrations.
async function history(db: Firestore, leadId: string) {
  const lead = (await db.doc(`crm_leads/${leadId}`).get()).data() as Row | undefined
  if (!lead) throw new HttpsError('not-found', 'Lead not found')
  const partners = await partnersOf(db)
  const entry = (at: string, value: string, source: string): AttributionEntry => {
    const found = partners.find(item => isPartner(value, item.id, item.data))
    return { at, day: dayOf(at), partnerId: found?.id ?? value, partnerName: String(found?.data.name ?? value), source }
  }
  const settingsDoc = (await db.doc('shared_documents/crm_settings').get()).data()?.doc
  const list = sanitizeLists(settingsDoc?.lists).channelPartners
  const current = verifiedPartner(lead, (await db.doc(verifiedPath(leadId)).get()).data(), list, await unrecordedPending(db, settingsDoc))
  const changes = (await db.collection('attribution_log').where('leadId', '==', leadId).get()).docs.map(doc => doc.data()).filter(row => row.status === 'approved').sort((a, b) => String(a.at).localeCompare(String(b.at)))
  const entries = [entry(enteredAt(lead), String(changes[0] ? changes[0].from : current), String(lead.firstSource ?? lead.source ?? ''))]
  const registrations = db.collection('partner_registrations')
  const found = [...(await registrations.where('leadId', '==', leadId).get()).docs, ...(await registrations.where('phoneKey', '==', keyOf(lead)).get()).docs]
  for (const doc of new Map(found.map(item => [item.id, item])).values()) {
    const row = doc.data()
    if (row.status !== 'duplicate') entries.push(entry(String(row.at), String(row.partnerId), 'registration'))
  }
  // An undated lead cannot claim to be first.
  entries.sort((a, b) => (a.at || '~').localeCompare(b.at || '~'))
  return { lead, partners, entries, current, suggested: entries[0], commission: await commissionState(db, leadId) }
}

const noteOf = (commission: string) => (commission === 'none' ? '' : `A commission is already ${commission} for this customer and stays as it is. The change affects future commission only.`)

export const attributionCheck = onCall(async request => {
  const db = getFirestore()
  await requireFinance(db, request, 'commission')
  const { current, entries, suggested, commission } = await history(db, idOf(((request.data ?? {}) as Row).leadId, 'Lead'))
  return { current, entries, suggested, commission, note: noteOf(commission) }
})

// partnerId '' gives the customer back to the company.
export const attributionRequest = onCall(async request => {
  const db = getFirestore()
  const { actor } = await requireFinance(db, request, 'commission')
  const data = (request.data ?? {}) as Row
  const leadId = idOf(data.leadId, 'Lead')
  const partnerId = data.partnerId === '' ? '' : idOf(data.partnerId, 'Partner')
  const reason = text(data.reason, 'Reason', 300)
  if (!reason) throw new HttpsError('invalid-argument', 'Reason is required')
  const { lead, partners, current: from, suggested, commission } = await history(db, leadId)
  const target = partners.find(item => item.id === partnerId)
  if (partnerId && (!target || target.data.status !== 'active' || target.data.archived === true)) throw new HttpsError('failed-precondition', 'Choose an active channel partner')
  const to = target ? leadValueOf(target.id, target.data) : ''
  if (target ? isPartner(from, target.id, target.data) : !from) throw new HttpsError('invalid-argument', 'The customer is already attributed this way')

  const id = await db.runTransaction(async tx => {
    // One open request per lead; the lock document makes two simultaneous requests collide.
    const lockRef = db.doc(`partner_keys/attribution-${leadId}`)
    await tx.get(lockRef)
    const open = (await tx.get(db.collection('attribution_log').where('leadId', '==', leadId))).docs.find(doc => doc.data().status === 'requested')
    if (open) {
      if (open.data().to !== to) throw new HttpsError('already-exists', 'Another change for this customer is waiting for approval')
      return open.id
    }
    const ref = db.collection('attribution_log').doc()
    tx.set(lockRef, { requestId: ref.id })
    tx.set(ref, { leadId, from, to, partnerId, reason, suggested: suggested.partnerId, commission, status: 'requested', requestedBy: actor.email, at: new Date().toISOString(), created: FieldValue.serverTimestamp() })
    return ref.id
  })
  const note = noteOf(commission)
  const approval = await submitServerApproval(db, { type: TYPE, subjectId: id, amount: 0, requestedBy: actor.email, summary: `${note ? `${note} ` : ''}Partner of ${String(lead.name)}: ${from || 'company'} to ${to ? String(target!.data.name) : 'company'}. ${reason}` })
  return { id, approvalId: approval.id, suggested, commission, note }
})

registerApproval(TYPE, [{ upTo: null, steps: [{ kind: 'role', role: 'admin' }] }], {
  collection: 'attribution_log',
  serverOnly: true,
  noReduce: true,
  approve: async (tx, db, approval, by, id) => {
    const ref = db.doc(`attribution_log/${approval.subjectId}`)
    const change = (await tx.get(ref)).data()
    if (!change || change.status !== 'requested') throw new HttpsError('failed-precondition', 'This request has already been settled')
    const leadRef = db.doc(`crm_leads/${String(change.leadId)}`)
    const lead = (await tx.get(leadRef)).data()
    if (!lead) throw new HttpsError('not-found', 'Lead not found')
    if (change.partnerId) {
      const partner = (await tx.get(db.doc(`crm_partners/${String(change.partnerId)}`))).data()
      if (partner?.status !== 'active' || partner.archived === true) throw new HttpsError('failed-precondition', 'The new partner is no longer active')
    }
    const doc = (await tx.get(db.doc('shared_documents/crm_settings'))).data()?.doc
    const recordRef = db.doc(verifiedPath(String(change.leadId)))
    if (verifiedPartner(lead, (await tx.get(recordRef)).data(), sanitizeLists(doc?.lists).channelPartners, await unrecordedPending(db, doc)) !== change.from) throw new HttpsError('failed-precondition', 'The partner on this lead has changed since the request')
    const settings = partnerSettings(doc?.partners)
    // Commission may have been booked or paid since the request.
    const commission = await commissionState(db, String(change.leadId))
    const note = noteOf(commission)
    const now = new Date()
    tx.set(recordRef, { partner: change.to, how: 'approval', by, at: now.toISOString(), requestId: approval.subjectId })
    tx.update(leadRef, { partner: change.to, updatedBy: by })
    tx.update(ref, { status: 'approved', decidedBy: by, decidedAt: now.toISOString(), approvalId: id, commission, note })
    // The protection moves with the customer.
    if (keyOf(lead).length === 10) tx.set(db.doc(phoneLockPath(keyOf(lead))), { partnerId: change.to, at: now.toISOString(), protectedUntil: change.to ? protectionEnd(now, settings.protectionDays) : '' })
    return note
  },
  reject: async (tx, db, approval, by, id) => {
    const ref = db.doc(`attribution_log/${approval.subjectId}`)
    if ((await tx.get(ref)).data()?.status === 'requested') tx.update(ref, { status: 'rejected', decidedBy: by, decidedAt: new Date().toISOString(), approvalId: id })
  },
})
