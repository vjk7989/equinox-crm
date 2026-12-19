import './options'
import { randomBytes } from 'node:crypto'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { requireActor } from './hr/auth'

// The browser cannot write integrations/whatsapp (rules), so the webhook verify token is made here.
export async function runWaSetup(db: Firestore, data: Record<string, unknown>) {
  const action = typeof data.action === 'string' ? data.action.trim() : ''
  const ref = db.doc('integrations/whatsapp')
  if (action === 'status') {
    const token = (await ref.get()).data()?.verifyToken
    return { verifyTokenSet: typeof token === 'string' && token !== '' }
  }
  if (action === 'generateVerifyToken') {
    const verifyToken = randomBytes(16).toString('hex')
    await ref.set({ verifyToken }, { merge: true })
    return { verifyToken }
  }
  throw new HttpsError('invalid-argument', 'Unknown action')
}

// Admin only. Request: { action: 'status' } | { action: 'generateVerifyToken' }. The token is returned once and never logged.
export const waSetup = onCall(async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  if (actor.role !== 'admin') throw new HttpsError('permission-denied', 'Admin only')
  return runWaSetup(db, (request.data ?? {}) as Record<string, unknown>)
})
