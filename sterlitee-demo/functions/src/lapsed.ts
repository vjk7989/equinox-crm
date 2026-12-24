import type { DocumentSnapshot, Firestore } from 'firebase-admin/firestore'
import { ledgerRowOf } from './crm/approvalsLib'
import { bookingOf, isLapsed } from './crm/demandLib'
import { outstandingPaise } from './crm/receiptLib'
import { isClosed } from './crm/taxSnapshot'
import { cutKey } from './crm/bookingSettingsLib'

const AT_ONCE = 20

// Where a certificate is kept, for its writer and every reader. Stored ids have this form, so it cannot change.
export const certId = (projectId: string, rowKey: string) => `milestone_certs/${[projectId, rowKey].map(part => encodeURIComponent(part).replace(/_/g, '%5F')).join('_')}`
const idPart = (value: unknown) => (typeof value === 'string' ? cutKey(value) : '')
// What may be logged of an error: its message can quote the record.
export const errorCode = (error: unknown): unknown => (error as { code?: unknown } | null)?.code ?? (error as Error | null)?.name
// The one rule for demands and overdue alerts: the row says so, or the admin's setting for its key does.
export const needsCertification = (row: Record<string, unknown>, byKey: Record<string, boolean>): boolean => row.needsCertification === true || (idPart(row.rowKey) !== '' && byKey[idPart(row.rowKey)] === true)
// '' when the row does not say which certificate it waits for, or says it in text that cannot be encoded. Never throws.
export const certOf = ({ projectId, rowKey }: Record<string, unknown>): string => {
  try { return idPart(projectId) && idPart(rowKey) ? certId(idPart(projectId), idPart(rowKey)) : '' } catch { return '' }
}

// Whether a row's certificate is among these, both read in the form it is stored under.
export function certifiedBy(certs: Record<string, unknown>[]): (row: Record<string, unknown>) => boolean {
  const held = new Set(certs.map(certOf).filter(Boolean))
  return row => held.has(certOf(row))
}

// A real calendar day at the start of a date or ISO timestamp, else ''.
export function dueDay(due: unknown): string {
  if (typeof due !== 'string' || !/^\d{4}-\d{2}-\d{2}($|T| )/.test(due)) return ''
  const day = due.slice(0, 10)
  const at = Date.parse(`${day}T00:00:00Z`)
  return !Number.isNaN(at) && new Date(at).toISOString().startsWith(day) ? day : ''
}
const isNumber = (value: unknown) => (typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')) && Number.isFinite(Number(value))
// ledgerRowOf reads an unreadable figure as 0, so ask these first. No paid figure at all means nothing paid.
export const damagedMoney = ({ amount, paid, paidPaise }: Record<string, unknown>): boolean =>
  !isNumber(amount) || (paid != null && !isNumber(paid)) || (paidPaise != null && !Number.isFinite(paidPaise))
// No date yet is normal; one that is not a day is damage.
export const damagedPayment = (row: Record<string, unknown>): boolean => damagedMoney(row) || ((row.due ?? '') !== '' && !dueDay(row.due))

// The bookings and certificates one job run reads: each once, a few at a time.
export function runReads(db: Firestore) {
  const seen = new Map<string, Promise<DocumentSnapshot>>()
  const get = (path: string): Promise<DocumentSnapshot> => {
    let held = seen.get(path)
    // async: a path Firestore refuses must reject like a failed read, not throw midway through a warm-up.
    if (!held) seen.set(path, held = (async () => db.doc(path).get())())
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
