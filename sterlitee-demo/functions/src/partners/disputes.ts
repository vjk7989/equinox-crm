// Freezing a disputed commission: disputed rows cannot be paid or put into a payout. Amounts and rates are not touched.
import '../options'
import { getFirestore } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { requireFinance } from '../finance/financeAccess'
import { idOf, text } from './partnersLib'

type Row = Record<string, unknown>

export const commissionDispute = onCall(async request => {
  const db = getFirestore()
  const { actor } = await requireFinance(db, request, 'commission')
  const data = (request.data ?? {}) as Row
  const bookingId = idOf(data.bookingId, 'Booking')
  const disputed = data.disputed !== false
  const reason = text(data.reason, 'Reason', 300)
  if (!reason) throw new HttpsError('invalid-argument', 'Reason is required')

  return db.runTransaction(async tx => {
    const rows = (await tx.get(db.collection('crm_commissions').where('bookingId', '==', bookingId))).docs.filter(doc => doc.data().kind !== 'clawback')
    if (!rows.length) throw new HttpsError('not-found', 'No commission for this booking')
    const at = new Date().toISOString()
    for (const doc of rows) {
      const history = [...((doc.data().disputeHistory ?? []) as Row[]), { disputed, reason, by: actor.email, at }]
      tx.update(doc.ref, { disputed, disputeReason: reason, disputedBy: actor.email, disputedAt: at, disputeHistory: history })
    }
    // A payout already holding one of these rows cannot be recorded as paid until the dispute is lifted.
    return { bookingId, disputed, rows: rows.length, payoutIds: [...new Set(rows.map(doc => String(doc.data().payoutId ?? '')).filter(Boolean))] }
  })
})
