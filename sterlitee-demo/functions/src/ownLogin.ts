import { randomUUID } from 'node:crypto'
import { getAuth } from 'firebase-admin/auth'
import { getFirestore } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { assertAdmin } from './hr/auth'
import { isValidUsername, normaliseEmail, normaliseUsername, ownPasswordError } from './lib'

const RECENT_SIGN_IN_SECONDS = 600

// userMessage tells the client to show the text of an internal error as it is.
const explained = (message: string) => new HttpsError('internal', message, { userMessage: true })

// Turns the caller's own admin account into a username and password account; googleBlocked then refuses its Google tokens.
export const setOwnLogin = onCall(async request => {
  const db = getFirestore()
  const auth = getAuth()
  await assertAdmin(db, request)
  const { uid, token } = request.auth!
  const email = normaliseEmail(token.email)
  if (!(Date.now() / 1000 - token.auth_time <= RECENT_SIGN_IN_SECONDS)) throw new HttpsError('failed-precondition', 'Sign in again, then set your login')
  const data = (request.data ?? {}) as { username?: unknown; newPassword?: unknown }
  const username = normaliseUsername(data.username)
  if (!isValidUsername(username)) throw new HttpsError('invalid-argument', 'Username must be 3-30 characters: a-z, 0-9, dot, dash or underscore')
  const problem = ownPasswordError(data.newPassword)
  if (problem) throw new HttpsError('invalid-argument', problem)

  const usernameRef = db.doc(`usernames/${username}`)
  // Each request stamps the row, so a failed call never releases a name a later call has taken over.
  const claim = randomUUID()
  const claimed = await db.runTransaction(async transaction => {
    const existing = await transaction.get(usernameRef)
    if (existing.exists && existing.data()?.email !== email) throw new HttpsError('already-exists', 'That username is taken')
    transaction.set(usernameRef, { email, uid, claim })
    return !existing.exists
  })
  const release = async () => {
    if (!claimed) return
    await db.runTransaction(async transaction => {
      if ((await transaction.get(usernameRef)).data()?.claim === claim) transaction.delete(usernameRef)
    }).catch(() => undefined)
  }

  let passwordChanged = false
  let linkedToGoogle = false
  try {
    const user = await auth.getUser(uid)
    linkedToGoogle = user.providerData.some(provider => provider.providerId === 'google.com')
    // Password first: the claim must never lock out an account that has no working password.
    await auth.updateUser(uid, { password: data.newPassword as string })
    passwordChanged = true
    await auth.setCustomUserClaims(uid, { ...user.customClaims, passwordOnly: true, mustChangePassword: false })
  } catch {
    await release()
    if (passwordChanged) throw explained('Your password was changed, but the setup did not finish. Try again.')
    throw new HttpsError('internal', 'Could not set your login')
  }

  // From here the new login works, so a failure must not say it was not saved.
  try {
    if (linkedToGoogle) await auth.updateUser(uid, { providersToUnlink: ['google.com'] })
    await auth.revokeRefreshTokens(uid)
    // One transaction, so two tabs cannot delete each other's choice and leave none.
    await db.runTransaction(async transaction => {
      const chosen = await transaction.get(usernameRef)
      const mine = await transaction.get(db.collection('usernames').where('email', '==', email))
      if (chosen.exists && chosen.data()?.email !== email) throw new HttpsError('already-exists', 'That username is taken')
      for (const item of mine.docs) if (item.id !== username) transaction.delete(item.ref)
      transaction.set(usernameRef, { email, uid })
    })
    // The owner is recognised by email and may have no allowlist row; a row is never created here.
    const entryRef = db.doc(`allowlist/${email}`)
    if ((await entryRef.get()).exists) await entryRef.set({ username, email }, { merge: true })
  } catch (error) {
    if (error instanceof HttpsError) throw error
    throw explained('Your new login is saved. Sign in with it.')
  }
  return { ok: true }
})
