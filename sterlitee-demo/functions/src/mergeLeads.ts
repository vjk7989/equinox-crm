import './options'
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { isPortalToken } from './hr/auth'
import { isArchivedLead, isErasedLead } from './archived'
import { EARLIER_UNKNOWN, isBlank, planMerge } from './crm/mergeLib'
import { googleBlocked, isOwnerEmail, normaliseEmail } from './lib'

type Row = Record<string, unknown>
// Child collections that point at a lead, and the field holding the lead id.
export const MERGE_CHILDREN: [collection: string, field: string][] = [['crm_visits', 'leadId'], ['crm_tasks', 'leadId'], ['crm_deals', 'leadId'], ['lead_activities', 'lead_id']]
const BATCH = 400
const blank = isBlank
export { planMerge }

async function requireAdmin(db: Firestore, token: { email?: unknown; email_verified?: unknown; passwordOnly?: unknown; firebase?: { sign_in_provider?: unknown } } | undefined) {
  const email = normaliseEmail(token?.email)
  const allowed = !!token && token.email_verified === true && !!email && !isPortalToken(token) && !googleBlocked(token) && (isOwnerEmail(email) || (await db.doc(`allowlist/${email}`).get()).data()?.role === 'admin')
  if (!allowed) throw new HttpsError('permission-denied', 'Admins only')
  return email
}

// Step 1 is one transaction (the commit point); step 2 re-points children in batches. A re-run after a partial step 2 finishes it; after a full run it changes nothing.
export async function runMerge(db: Firestore, primaryId: string, otherId: string, by: string, now = new Date()) {
  if (!primaryId || !otherId || primaryId === otherId) throw new HttpsError('invalid-argument', 'Pick two different leads')
  const primaryRef = db.doc(`crm_leads/${primaryId}`)
  const otherRef = db.doc(`crm_leads/${otherId}`)
  const at = now.toISOString()
  const { merged, partly } = await db.runTransaction(async tx => {
    const [primarySnap, otherSnap] = await Promise.all([tx.get(primaryRef), tx.get(otherRef)])
    if (!primarySnap.exists || !otherSnap.exists) throw new HttpsError('not-found', 'Lead not found')
    const primary = primarySnap.data() as Row
    const other = otherSnap.data() as Row
    if (!blank(primary.mergedInto)) throw new HttpsError('failed-precondition', 'A lead that was already merged cannot be merged again')
    if (other.mergedInto === primaryId) return { merged: false, partly: !Array.isArray(other.movedRecords) }
    if (isErasedLead(primary) || isErasedLead(other)) throw new HttpsError('failed-precondition', 'A lead whose details were erased on request cannot be merged')
    if (!blank(other.mergedInto)) throw new HttpsError('failed-precondition', 'A lead that was already merged cannot be merged again')
    if (isArchivedLead(primary)) throw new HttpsError('failed-precondition', 'The lead to keep is archived')
    const plan = planMerge(primary, other, otherId)
    tx.update(primaryRef, { ...plan.fill, registrations: [...(Array.isArray(primary.registrations) ? primary.registrations : []), ...plan.registrations], updatedBy: by })
    // filledInto and movedRecords let a privacy erase tell this lead's values and history from the survivor's.
    tx.update(otherRef, { archived: true, mergedInto: primaryId, mergedAt: at, updatedBy: by, filledInto: Object.keys(plan.fill), movedRecords: [] })
    const note = (leadId: string, body: string) => tx.set(db.doc(`lead_activities/merge-${otherId}-into-${primaryId}-${leadId}`), { lead_id: leadId, at, kind: 'system', author_email: by, author_name: 'Admin', body, meta: { merge: true, primaryId, otherId }, edited_at: null })
    note(primaryId, `Merged lead ${otherId} into this lead. Fields filled: ${Object.keys(plan.fill).join(', ') || 'none'}.`)
    note(otherId, `Merged into lead ${primaryId} and archived.`)
    return { merged: true, partly: false }
  })
  const moved: Record<string, number> = {}
  for (const [collection, field] of MERGE_CHILDREN) {
    moved[collection] = 0
    for (;;) {
      const snap = await db.collection(collection).where(field, '==', otherId).limit(BATCH).get()
      // The note on the other lead belongs to it: it stays as the record of the merge.
      const rows = snap.docs.filter(row => row.id !== `merge-${otherId}-into-${primaryId}-${otherId}`)
      if (!rows.length) break
      const batch = db.batch()
      rows.forEach(row => batch.update(row.ref, { [field]: primaryId }))
      batch.update(otherRef, { movedRecords: FieldValue.arrayUnion(...(partly ? [EARLIER_UNKNOWN] : []), ...rows.map(row => `${collection}/${row.id}`)) })
      await batch.commit()
      moved[collection] += rows.length
      if (snap.size < BATCH) break
    }
  }
  return { merged, moved }
}

// Admin only. Keeps the primary lead, moves visits, tasks, deals and activities to it, archives the other (never deletes).
export const mergeLeads = onCall(async request => {
  const db = getFirestore()
  const by = await requireAdmin(db, request.auth?.token)
  const data = (request.data ?? {}) as Row
  const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
  return runMerge(db, text(data.primaryId), text(data.otherId), by)
})
