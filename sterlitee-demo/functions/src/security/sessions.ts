import '../options'
import { getAuth } from 'firebase-admin/auth'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https'
import { requireActor } from '../hr/auth'
import { isOwnerEmail, normaliseEmail } from '../lib'

const devices = (db: Firestore, uid: string) => db.collection(`user_sessions/${uid}/devices`)
const input = (request: CallableRequest<unknown>) => (request.data ?? {}) as { deviceId?: unknown; label?: unknown; email?: unknown; all?: unknown }

const requireDeviceId = (value: unknown): string => {
  if (typeof value !== 'string' || !/^(?!__.*__$)[\w-]{8,64}$/.test(value)) throw new HttpsError('invalid-argument', 'Device id must be 8-64 letters, digits, dash or underscore')
  return value
}

// The caller's own sessions, or another account's for an admin.
async function target(db: Firestore, request: CallableRequest<unknown>, forChange: boolean): Promise<string> {
  const actor = await requireActor(db, request, { allowDesk: true })
  const given = input(request).email
  // null is what the client SDK sends for an omitted value; anything else must name an account, never fall back to the caller.
  if (given != null && !normaliseEmail(given)) throw new HttpsError('invalid-argument', 'Email must be text')
  const email = normaliseEmail(given)
  if (!email || email === actor.email) return request.auth!.uid
  if (!actor.isAdmin) throw new HttpsError('permission-denied', 'You can only manage your own sessions')
  if (forChange && isOwnerEmail(email)) throw new HttpsError('permission-denied', 'Only the owner can end the owner\u2019s sessions')
  try {
    return (await getAuth().getUserByEmail(email)).uid
  } catch (error) {
    const code = (error as { code?: string }).code
    if (code === 'auth/user-not-found') throw new HttpsError('not-found', 'No account for that email')
    if (code === 'auth/invalid-email') throw new HttpsError('invalid-argument', 'That is not an email address')
    throw error
  }
}

// Called at sign-in and as a heartbeat. An ended device stays ended until the user signs in again.
export const sessionRegister = onCall(async request => {
  const db = getFirestore()
  await requireActor(db, request, { allowDesk: true })
  const ref = devices(db, request.auth!.uid).doc(requireDeviceId(input(request).deviceId))
  const rawLabel = input(request).label
  const label = typeof rawLabel === 'string' ? rawLabel.trim().slice(0, 100) : ''
  const signedIn = Number(request.auth!.token.auth_time)
  // auth_time is in whole seconds, so a sign-in in the same second as the end counts as new.
  const before = (endedAt: unknown) => typeof endedAt === 'string' && !(signedIn >= Math.floor(Date.parse(endedAt) / 1000))
  const ended = await db.runTransaction(async tx => {
    const endedAllAt: unknown = (await tx.get(db.doc(`user_sessions/${request.auth!.uid}`))).data()?.endedAllAt
    const row = (await tx.get(ref)).data()
    if (before(endedAllAt) || before(row?.endedAt)) return true
    const now = new Date().toISOString()
    tx.set(ref, { label, firstSeen: row?.firstSeen ?? now, lastSeen: now, endedAt: null })
    return false
  })
  return { ended }
})

export const sessionList = onCall(async request => {
  const db = getFirestore()
  const rows = (await devices(db, await target(db, request, false)).get()).docs.map(doc => {
    const { label, firstSeen, lastSeen, endedAt } = doc.data()
    return { deviceId: doc.id, label: String(label ?? ''), firstSeen: String(firstSeen ?? ''), lastSeen: String(lastSeen ?? ''), endedAt: typeof endedAt === 'string' ? endedAt : null }
  })
  return { sessions: rows.sort((a, b) => b.lastSeen.localeCompare(a.lastSeen)) }
})

export const sessionEnd = onCall(async request => {
  const db = getFirestore()
  const uid = await target(db, request, true)
  const { all, deviceId } = input(request)
  if ((all === true) === (deviceId != null)) throw new HttpsError('invalid-argument', 'Give a device id or all')
  const endedAt = new Date().toISOString()
  if (all !== true) {
    const ref = devices(db, uid).doc(requireDeviceId(deviceId))
    const ended = await db.runTransaction(async tx => {
      const row = (await tx.get(ref)).data()
      if (!row) throw new HttpsError('not-found', 'No such session')
      if (row.endedAt) return 0
      tx.update(ref, { endedAt })
      return 1
    })
    return { ended }
  }
  // Revoking leaves custom claims (passwordOnly) as they are.
  await getAuth().revokeRefreshTokens(uid)
  // Kept so an old ID token, valid for up to an hour more, cannot register a new device.
  await db.doc(`user_sessions/${uid}`).set({ endedAllAt: endedAt })
  const open = (await devices(db, uid).where('endedAt', '==', null).get()).docs
  for (let from = 0; from < open.length; from += 400) {
    const batch = db.batch()
    for (const doc of open.slice(from, from + 400)) batch.update(doc.ref, { endedAt })
    await batch.commit()
  }
  return { ended: open.length }
})
