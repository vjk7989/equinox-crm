import './options'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { onDocumentUpdated } from 'firebase-functions/v2/firestore'

const BATCH = 400
const clean = (value: unknown) => (typeof value === 'string' ? value.trim().toLowerCase() : '')

// Rows keep the executive they were stamped with, so a reassignment has to re-stamp them or the old executive keeps reading them.
// Rows that already match are skipped, which also makes the deal trigger and the booking trigger safe to run one after the other.
export async function restampExec(db: Firestore, input: { bookingId: string; dealId?: string; from: string; to: string }): Promise<number> {
  const { bookingId, dealId, to } = input
  const sources: { collection: string; field: string; value: string }[] = [
    { collection: 'crm_payments', field: dealId ? 'dealId' : 'bookingId', value: dealId ?? bookingId },
    ...['crm_receipts', 'crm_demands', 'crm_documents', 'crm_design_changes'].map(collection => ({ collection, field: 'bookingId', value: bookingId })),
  ]
  const refs: ReturnType<Firestore['doc']>[] = []
  if (dealId) {
    const booking = await db.doc(`crm_bookings/${bookingId}`).get()
    if (booking.exists && clean(booking.data()?.execEmail) !== to) refs.push(booking.ref)
  }
  for (const { collection, field, value } of sources) {
    for (const row of (await db.collection(collection).where(field, '==', value).get()).docs) if (clean(row.data().execEmail) !== to) refs.push(row.ref)
  }
  for (let start = 0; start < refs.length; start += BATCH) {
    const batch = db.batch()
    for (const ref of refs.slice(start, start + BATCH)) batch.update(ref, { execEmail: to })
    await batch.commit()
  }
  if (refs.length) await db.doc(`crm_bookings/${bookingId}/log/exec-${Date.now()}`).set({ kind: 'exec-change', from: input.from, to, rows: refs.length, at: Date.now() })
  return refs.length
}

export const dealExecRestamp = onDocumentUpdated('crm_deals/{dealId}', async event => {
  const before = clean(event.data?.before.data()?.execEmail)
  const after = clean(event.data?.after.data()?.execEmail)
  if (before === after) return
  await restampExec(getFirestore(), { bookingId: `B-${event.params.dealId}`, dealId: event.params.dealId, from: before, to: after })
})

export const bookingExecRestamp = onDocumentUpdated('crm_bookings/{bookingId}', async event => {
  const before = clean(event.data?.before.data()?.execEmail)
  const after = clean(event.data?.after.data()?.execEmail)
  if (before === after) return
  await restampExec(getFirestore(), { bookingId: event.params.bookingId, from: before, to: after })
})
