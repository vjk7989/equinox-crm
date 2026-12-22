// Username and password logins for partner and agency people. Passwords live only in Firebase Auth.
import '../options'
import { randomUUID } from 'node:crypto'
import { getAuth } from 'firebase-admin/auth'
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { requireFinance } from '../finance/financeAccess'
import { isValidUsername, normaliseUsername, ownPasswordError } from '../lib'
import { idOf, text } from './partnersLib'

type Row = Record<string, unknown>
// Never verified and never deliverable, so no staff rule or gate can take it for a person on the invite list.
const EMAIL_DOMAIN = 'partner-login.sterlitee.invalid'

const passwordOf = (value: unknown): string => {
  const problem = ownPasswordError(value)
  if (problem) throw new HttpsError('invalid-argument', problem)
  return value as string
}

async function activePartner(db: Firestore, partnerId: string): Promise<Row> {
  const partner = (await db.doc(`crm_partners/${partnerId}`).get()).data()
  if (!partner) throw new HttpsError('not-found', 'Partner not found')
  if (partner.status !== 'active' || partner.archived === true) throw new HttpsError('failed-precondition', 'The partner is not active')
  return partner
}

async function loginOf(db: Firestore, value: unknown) {
  const uid = idOf(value, 'Login')
  const ref = db.doc(`partner_logins/${uid}`)
  const login = (await ref.get()).data()
  if (!login) throw new HttpsError('not-found', 'Login not found')
  return { uid, ref, login }
}

export const partnerLoginCreate = onCall(async request => {
  const db = getFirestore()
  const { actor } = await requireFinance(db, request, 'commission')
  const data = (request.data ?? {}) as Row
  const partnerId = idOf(data.partnerId, 'Partner')
  const username = normaliseUsername(data.username)
  if (!isValidUsername(username)) throw new HttpsError('invalid-argument', 'Username must be 3-30 characters: a-z, 0-9, dot, dash or underscore')
  const password = passwordOf(data.tempPassword)
  const name = text(data.name, 'Name', 120)
  if (!name) throw new HttpsError('invalid-argument', 'Name is required')
  await activePartner(db, partnerId)

  const usernameRef = db.doc(`usernames/${username}`)
  // create() fails atomically when the username is taken, by staff or by another partner.
  try {
    await usernameRef.create({ partnerId })
  } catch {
    throw new HttpsError('already-exists', 'That username is taken')
  }
  const auth = getAuth()
  const email = `p-${randomUUID()}@${EMAIL_DOMAIN}`
  let uid = ''
  try {
    uid = (await auth.createUser({ email, password, displayName: name })).uid
    // passwordOnly also makes changeOwnPassword keep the 12-character minimum.
    await auth.setCustomUserClaims(uid, { portalPartnerId: partnerId, passwordOnly: true, mustChangePassword: true })
    await usernameRef.set({ email, uid, partnerId })
    await db.doc(`partner_logins/${uid}`).set({ partnerId, username, name, active: true, sessionsAfter: 0, createdBy: actor.email, created: FieldValue.serverTimestamp() })
  } catch {
    await usernameRef.delete().catch(() => undefined)
    if (uid) await auth.deleteUser(uid).catch(() => undefined)
    throw new HttpsError('internal', 'Could not create the login')
  }
  return { uid, username }
})

export const partnerLoginReset = onCall(async request => {
  const db = getFirestore()
  const { actor } = await requireFinance(db, request, 'commission')
  const data = (request.data ?? {}) as Row
  const password = passwordOf(data.tempPassword)
  const { uid, ref, login } = await loginOf(db, data.uid)
  // Portal calls refuse sessions older than this at once, without waiting for the ID token to expire.
  await ref.update({ sessionsAfter: Math.floor(Date.now() / 1000), resetBy: actor.email })
  const auth = getAuth()
  await auth.updateUser(uid, { password })
  // Again: a session opened with the old password while it still worked must not survive the reset.
  await ref.update({ sessionsAfter: Math.floor(Date.now() / 1000) })
  await auth.setCustomUserClaims(uid, { portalPartnerId: String(login.partnerId), passwordOnly: true, mustChangePassword: true })
  await auth.revokeRefreshTokens(uid)
  return { uid }
})

export const partnerLoginSetActive = onCall(async request => {
  const db = getFirestore()
  const { actor } = await requireFinance(db, request, 'commission')
  const data = (request.data ?? {}) as Row
  const active = data.active === true
  const { uid, ref, login } = await loginOf(db, data.uid)
  if (active) await activePartner(db, String(login.partnerId))
  await ref.update({ active, updatedBy: actor.email, ...(active ? {} : { sessionsAfter: Math.floor(Date.now() / 1000) }) })
  const auth = getAuth()
  await auth.updateUser(uid, { disabled: !active })
  if (!active) await auth.revokeRefreshTokens(uid)
  return { uid, active }
})
