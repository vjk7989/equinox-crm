import type { Firestore } from 'firebase-admin/firestore'
import { isLapsed } from './crm/demandLib'

// Reads each booking once per job run. A row with no booking is still owed.
export function lapsedCheck(db: Firestore) {
  const seen = new Map<string, Promise<boolean>>()
  return (bookingId: unknown): Promise<boolean> => {
    if (typeof bookingId !== 'string' || !bookingId) return Promise.resolve(false)
    let held = seen.get(bookingId)
    if (!held) seen.set(bookingId, held = db.doc(`crm_bookings/${bookingId}`).get().then(snap => isLapsed(snap.data())))
    return held
  }
}
