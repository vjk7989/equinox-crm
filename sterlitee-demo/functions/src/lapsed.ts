import type { DocumentSnapshot, Firestore } from 'firebase-admin/firestore'
import { ledgerRowOf } from './crm/approvalsLib'
import { bookingOf, isLapsed } from './crm/demandLib'
import { outstandingPaise } from './crm/receiptLib'
import { isClosed } from './crm/taxSnapshot'

const AT_ONCE = 20

// The bookings and certificates one job run reads: each once, a few at a time.
export function runReads(db: Firestore) {
  const seen = new Map<string, Promise<DocumentSnapshot>>()
  const get = (path: string): Promise<DocumentSnapshot> => {
    let held = seen.get(path)
    if (!held) seen.set(path, held = db.doc(path).get())
    return held
  }
  return {
    get,
    async prime(paths: string[]): Promise<void> {
      const todo = [...new Set(paths)]
      for (let at = 0; at < todo.length; at += AT_ONCE) await Promise.all(todo.slice(at, at + AT_ONCE).map(get))
    },
    // A row with no booking is still owed.
    async lapsed(row: object): Promise<boolean> {
      const id = bookingOf(row)
      return !!id && isLapsed((await get(`crm_bookings/${id}`)).data())
    },
  }
}

export type RunReads = ReturnType<typeof runReads>
export const bookingPaths = (rows: object[]): string[] => rows.map(bookingOf).filter(Boolean).map(id => `crm_bookings/${id}`)

// Checked again as a queued message goes out: true when none of the instalments it asks for is still owed.
export async function nothingDue(db: Firestore, paymentIds: unknown): Promise<boolean> {
  if (!Array.isArray(paymentIds) || !paymentIds.length) return false
  const reads = runReads(db)
  for (const id of paymentIds) {
    const row = (await reads.get(`crm_payments/${String(id)}`)).data()
    if (!row || row.archived === true || isClosed(row) || outstandingPaise(ledgerRowOf(String(id), row)) <= 0) continue
    if (!(await reads.lapsed(row))) return false
  }
  return true
}
