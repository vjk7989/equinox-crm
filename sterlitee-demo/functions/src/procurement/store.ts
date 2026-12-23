// Who may do what in procurement, and the checks every callable shares.
import '../options'
import { getFirestore, type Firestore, type Transaction } from 'firebase-admin/firestore'
import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https'
import type { Actor } from '../hr/auth'
import { goneEmails } from '../tasks/access'
import { sanitizeProcSettings, takenOf, type ProcSettings, type Receipt } from './procLib'

export type Row = Record<string, unknown>
export type History = { at: string; by: string; action: string; note?: string }
export type Need = 'view' | 'request' | 'buy' | 'store' | 'admin'

export const settingsRef = (db: Firestore) => db.doc('procurement_settings/main')
export const bad = (message: string) => new HttpsError('invalid-argument', message)
export const refused = (message: string) => new HttpsError('failed-precondition', message)
export const denied = () => new HttpsError('permission-denied', 'Not permitted')
export const dataOf = (request: CallableRequest<unknown>) => (request.data ?? {}) as Row
export const text = (value: unknown, max = 200) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
export const idOf = (value: unknown, label: string) => {
  const id = text(value)
  if (!id || id.includes('/')) throw bad(`${label} is not valid`)
  return id
}
export const dateOf = (value: unknown, label: string) => {
  const date = text(value, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date)) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) throw bad(`${label} is not a date`)
  return date
}
export const sameRev = (stored: Row, version: unknown) => {
  if (stored.version !== version) throw new HttpsError('aborted', 'Someone else changed this record. Reload and try again.')
}

export const may = (actor: Actor, settings: ProcSettings, need: Need): boolean => {
  if (actor.isAdmin) return true
  const buys = settings.buyRoles.includes(actor.role)
  if (need === 'admin') return false
  if (need === 'buy') return buys
  const stores = settings.storeRoles.includes(actor.role)
  if (need === 'store') return stores
  if (need === 'request') return buys || settings.requestRoles.includes(actor.role)
  return buys || stores || settings.requestRoles.includes(actor.role) || settings.viewRoles.includes(actor.role)
}

export async function caller(actor: Actor, need: Need) {
  const db = getFirestore()
  if ((await goneEmails(db)).has(actor.email)) throw denied()
  const stored = (await settingsRef(db).get()).data() ?? {}
  const settings = sanitizeProcSettings(stored)
  if (!may(actor, settings, need)) throw denied()
  return { db, actor, settings, version: Number(stored.version ?? 0) }
}

// A draft has no live approval: one still open was raised for an earlier form of the document, and must not be reused or
// answered. Reads now and returns the writes.
export async function closeStale(tx: Transaction, db: Firestore, type: string, subjectId: string, by: string): Promise<() => void> {
  const open = (await tx.get(db.collection('approvals').where('subjectId', '==', subjectId))).docs
    .filter(snap => snap.data().type === type && snap.data().status === 'pending')
  return () => {
    for (const snap of open) {
      tx.update(db.doc(`approvals/${snap.id}`), { status: 'rejected', log: [...(snap.data().log ?? []), { at: Date.now(), by, action: 'reject', note: 'Superseded: the document was sent again' }] })
    }
  }
}

export const takenAgainst = async (tx: Transaction, db: Firestore, orderId: string) =>
  takenOf((await tx.get(db.collection('grns').where('orderId', '==', orderId))).docs.map(snap => snap.data() as Receipt))

// Cancelled orders are over. A rejected one is too, unless goods came in on it before the amendment was refused.
export const standing = async (tx: Transaction, db: Firestore, orderId: string, status: unknown): Promise<boolean> =>
  status !== 'cancelled' && (status !== 'rejected' || [...(await takenAgainst(tx, db, orderId)).values()].some(Boolean))

export async function vendorOf(db: Firestore, id: unknown): Promise<{ id: string; name: string; state: string }> {
  const vendorId = idOf(id, 'Vendor')
  const vendor = (await db.doc(`crm_vendors/${vendorId}`).get()).data()
  if (!vendor || vendor.archived === true) throw refused('Choose a vendor that is not archived')
  return { id: vendorId, name: String(vendor.name ?? ''), state: String(vendor.state ?? '') }
}
