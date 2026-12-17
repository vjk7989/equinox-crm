import type { Firestore } from 'firebase-admin/firestore'
import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https'
import { isOwnerEmail, normaliseEmail } from '../lib'

export type Actor = { email: string; isAdmin: boolean; isHr: boolean }

// A signed-in, verified user who is on the invite list. HR staff are admins plus allowlist role 'hr'.
export async function requireActor(db: Firestore, request: CallableRequest<unknown>): Promise<Actor> {
  const token = request.auth?.token
  const email = normaliseEmail(token?.email)
  if (!token || token.email_verified !== true || !email) throw new HttpsError('unauthenticated', 'Sign in first')
  if (isOwnerEmail(email)) return { email, isAdmin: true, isHr: true }
  const entry = await db.doc(`allowlist/${email}`).get()
  if (!entry.exists) throw new HttpsError('permission-denied', 'Not on the invite list')
  const role = entry.data()?.role
  return { email, isAdmin: role === 'admin', isHr: role === 'admin' || role === 'hr' }
}

export function requireHr(actor: Actor): void {
  if (!actor.isHr) throw new HttpsError('permission-denied', 'HR only')
}
