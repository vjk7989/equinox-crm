import type { Firestore } from 'firebase-admin/firestore'
import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https'
import { googleBlocked, isOwnerEmail, normaliseEmail } from '../lib'

// role is the allowlist role, the same source the security rules use.
export type Actor = { email: string; isAdmin: boolean; isHr: boolean; role: string }

// A signed-in, verified user who is on the invite list. HR staff are admins plus allowlist role 'hr'.
export async function requireActor(db: Firestore, request: CallableRequest<unknown>, opts?: { allowDesk?: boolean }): Promise<Actor> {
  const token = request.auth?.token
  const email = normaliseEmail(token?.email)
  if (!token || token.email_verified !== true || !email) throw new HttpsError('unauthenticated', 'Sign in first')
  // A portal buyer is never staff, even when the email matches an allowlist row.
  if ('portalCustomerId' in token) throw new HttpsError('permission-denied', 'Staff only')
  if (googleBlocked(token)) throw new HttpsError('permission-denied', 'Google sign-in is off for this account')
  if (isOwnerEmail(email)) return { email, isAdmin: true, isHr: true, role: 'admin' }
  const entry = await db.doc(`allowlist/${email}`).get()
  if (!entry.exists) throw new HttpsError('permission-denied', 'Not on the invite list')
  const role = typeof entry.data()?.role === 'string' ? (entry.data()?.role as string) : ''
  if (role === 'gre-desk') {
    // Desk accounts only reach callables that opt in, and only when signed in with username and password (custom token).
    if (!opts?.allowDesk) throw new HttpsError('permission-denied', 'GRE desk accounts can only use the desk')
    if (token.firebase?.sign_in_provider !== 'custom') throw new HttpsError('permission-denied', 'GRE desk accounts sign in with username and password')
  }
  return { email, isAdmin: role === 'admin', isHr: role === 'admin' || role === 'hr', role }
}

export async function assertAdmin(db: Firestore, request: CallableRequest<unknown>): Promise<void> {
  const token = request.auth?.token
  const email = normaliseEmail(token?.email)
  if (!token || token.email_verified !== true || !email || googleBlocked(token)) throw new HttpsError('permission-denied', 'Admins only')
  if (isOwnerEmail(email)) return
  const entry = await db.doc(`allowlist/${email}`).get()
  if (!entry.exists || entry.data()?.role !== 'admin') throw new HttpsError('permission-denied', 'Admins only')
}

export function requireHr(actor: Actor): void {
  if (!actor.isHr) throw new HttpsError('permission-denied', 'HR only')
}
