import { SERVICE_ACCOUNT } from './options'
import { initializeApp } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import { getFirestore } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { assertAdmin } from './hr/auth'
import { partnerSession } from './partners/portal'
import { setAccountDisabled } from './hr/offboard'
import { BUILT_IN_ROLE_IDS, WRONG_LOGIN, googleBlocked, isOwnerEmail, mapSignInError, normaliseEmail, normaliseUsername, ownPasswordError, parseCreateUser, passwordError, roleIdsFromAccessDoc } from './lib'

// The explicit service account id lets createCustomToken sign via IAM.
// The project's default bucket is not in FIREBASE_CONFIG, so name it (HR letters, payroll, questionnaire uploads).
initializeApp({ serviceAccountId: SERVICE_ACCOUNT, storageBucket: process.env.STORAGE_BUCKET || 'regal-park-crm.firebasestorage.app' })
const auth = getAuth()
const db = getFirestore()
// Public web key (same one shipped in the client bundle); identity toolkit needs it to verify passwords.
const WEB_API_KEY = 'AIzaSyBg0fN2ORfCNfsi9AVa0fx90ZBQ2FAZ8Ag'
const SIGN_IN_URL = `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${WEB_API_KEY}`

const requireEmail = (data: unknown): string => {
  const email = normaliseEmail((data as { email?: unknown } | null)?.email)
  if (!email) throw new HttpsError('invalid-argument', 'Email is required')
  return email
}

// Accounts already on username and password keep the longer minimum they were set up with.
const requirePassword = (value: unknown, claims: Record<string, unknown> | undefined): string => {
  const message = (claims?.passwordOnly === true ? ownPasswordError : passwordError)(value)
  if (message) throw new HttpsError('invalid-argument', message)
  return value as string
}

const findUser = async (email: string) => {
  try {
    return await auth.getUserByEmail(email)
  } catch (error) {
    if ((error as { code?: string }).code === 'auth/user-not-found') return null
    throw error
  }
}

export const adminCreateUser = onCall(async request => {
  await assertAdmin(db, request)
  const parsed = parseCreateUser(request.data)
  if (!parsed.ok) throw new HttpsError('invalid-argument', parsed.error)
  const { name, email, username, role, tempPassword } = parsed.value
  if (isOwnerEmail(email) && !isOwnerEmail(normaliseEmail(request.auth?.token?.email))) throw new HttpsError('permission-denied', 'Only the owner can create the owner account')
  const access = await db.doc('shared_documents/access').get()
  if (![...BUILT_IN_ROLE_IDS, ...roleIdsFromAccessDoc(access.data())].includes(role)) throw new HttpsError('invalid-argument', 'Unknown role')
  if (await findUser(email)) throw new HttpsError('already-exists', 'That email already has an account')
  const usernameRef = db.doc(`usernames/${username}`)
  // create() fails atomically when the username is taken, so two admins cannot claim it together.
  try {
    await usernameRef.create({ email })
  } catch {
    throw new HttpsError('already-exists', 'That username is taken')
  }
  let createdUid = ''
  try {
    const user = await auth.createUser({ email, password: tempPassword, displayName: name, emailVerified: true })
    createdUid = user.uid
    await auth.setCustomUserClaims(user.uid, { mustChangePassword: true })
    await usernameRef.set({ email, uid: user.uid })
    await db.doc(`allowlist/${email}`).set({ role, email, username })
    return { uid: user.uid }
  } catch (error) {
    await usernameRef.delete().catch(() => undefined)
    if (createdUid) await auth.deleteUser(createdUid).catch(() => undefined)
    if ((error as { code?: string }).code === 'auth/email-already-exists') throw new HttpsError('already-exists', 'That email already has an account')
    throw new HttpsError('internal', 'Could not create the account')
  }
})

// Portal accounts have their own screens, which also keep their login records in step.
function refusePortalAccount(user: { customClaims?: Record<string, unknown> } | null | undefined): void {
  if (user?.customClaims?.portalPartnerId) throw new HttpsError('failed-precondition', 'This is a partner login. Manage it on the Partners page.')
  if (user?.customClaims?.portalCustomerId) throw new HttpsError('failed-precondition', 'This is a customer portal account. Manage it from the customer record.')
}

export const adminResetPassword = onCall(async request => {
  await assertAdmin(db, request)
  const email = requireEmail(request.data)
  if (isOwnerEmail(email) && !isOwnerEmail(normaliseEmail(request.auth?.token?.email))) throw new HttpsError('permission-denied', 'Only the owner can reset the owner password')
  const user = await findUser(email)
  refusePortalAccount(user)
  const password = requirePassword((request.data as { tempPassword?: unknown }).tempPassword, user?.customClaims)
  if (!user) throw new HttpsError('not-found', 'No account for that email')
  await auth.updateUser(user.uid, { password })
  await auth.setCustomUserClaims(user.uid, { ...user.customClaims, mustChangePassword: true })
  await auth.revokeRefreshTokens(user.uid)
  return { ok: true }
})

export const adminSetDisabled = onCall(async request => {
  await assertAdmin(db, request)
  const email = requireEmail(request.data)
  if (isOwnerEmail(email)) throw new HttpsError('failed-precondition', 'The owner account cannot be deactivated')
  const disabled = (request.data as { disabled?: unknown }).disabled === true
  refusePortalAccount(await findUser(email))
  await setAccountDisabled(email, disabled)
  return { ok: true }
})

export const adminDeleteUser = onCall(async request => {
  await assertAdmin(db, request)
  const email = requireEmail(request.data)
  if (isOwnerEmail(email)) throw new HttpsError('failed-precondition', 'The owner account cannot be deleted')
  const user = await findUser(email)
  refusePortalAccount(user)
  if (user) await auth.deleteUser(user.uid)
  const usernames = await db.collection('usernames').where('email', '==', email).get()
  await Promise.all(usernames.docs.map(item => item.ref.delete()))
  await db.doc(`allowlist/${email}`).delete()
  return { ok: true }
})

export const signInWithUsername = onCall(async request => {
  const data = (request.data ?? {}) as { username?: unknown; password?: unknown }
  const username = normaliseUsername(data.username)
  const password = typeof data.password === 'string' ? data.password : ''
  const fail = (failure: typeof WRONG_LOGIN): never => {
    throw new HttpsError(failure.code, failure.message)
  }
  if (!username || !password) return fail(WRONG_LOGIN)
  const entry = await db.doc(`usernames/${username}`).get()
  const email = entry.data()?.email
  if (typeof email !== 'string') return fail(WRONG_LOGIN)
  const response = await fetch(SIGN_IN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: false }),
  })
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { error?: { message?: string } } | null
    return fail(mapSignInError(body?.error?.message))
  }
  // The verified localId, not the stored uid, decides who gets the token.
  const verified = (await response.json().catch(() => null)) as { localId?: unknown } | null
  if (typeof verified?.localId !== 'string' || !verified.localId) return fail(WRONG_LOGIN)
  return { token: await auth.createCustomToken(verified.localId) }
})

export const changeOwnPassword = onCall(async request => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in first')
  if (googleBlocked(request.auth.token)) throw new HttpsError('permission-denied', 'Google sign-in is off for this account')
  const user = await auth.getUser(request.auth.uid)
  // A Google token issued before the switch carries no claim, so the account record decides too.
  if (googleBlocked({ ...user.customClaims, firebase: request.auth.token.firebase })) throw new HttpsError('permission-denied', 'Google sign-in is off for this account')
  // A partner's kept token must not set a password after its login, partner or session was closed.
  if ('portalPartnerId' in request.auth.token || user.customClaims?.portalPartnerId) await partnerSession(db, request)
  const password = requirePassword((request.data as { newPassword?: unknown } | null)?.newPassword, user.customClaims)
  await auth.updateUser(user.uid, { password })
  await auth.setCustomUserClaims(user.uid, { ...user.customClaims, mustChangePassword: false })
  return { ok: true }
})

export { setOwnLogin } from './ownLogin'
export { googleAdsLead } from './googleAdsLead'
export { websiteLead } from './websiteLead'
export { metaLead } from './metaLead'
export { metaAdmin } from './metaAdmin'
export { metaAdsDaily, metaAdsSyncNow } from './metaAds'
export { metaCampaigns } from './metaCampaigns'
export { metaChangeApply } from './metaChangeApply'
export { metaManageSave } from './metaManageSave'
export { metaSpendWatch } from './metaAlerts'
export { metaCreate } from './metaCreate'
export { websiteSlots } from './websiteSlots'
export { calendarSync } from './calendarSync'
export { hrClear, hrDecide, hrSubmit } from './hr/requests'
export { hrFnf, hrPayrollApprove, hrPayrollCompute } from './hr/payroll'
export { hrIssueLetter } from './hr/letters'
export { hrOffboard } from './hr/offboard'
export { hrDaily } from './hr/daily'
export { accessSyncOnLogin } from './accessSync'
export { logClientError } from './clientErrors'
export { leadStatusTriggers, visitDoneTrigger } from './leadTriggers'
export { nightlyRescore } from './rescore'
export { escalateOverdueFollowUps } from './escalation'
export { orphanLeadSweep, orphanSweepDryRun } from './orphanSweep'
export { mergeLeads } from './mergeLeads'
export { leadContactTrigger } from './leadActivityTrigger'
export { dealBookingPayments } from './dealTriggers'
export { dealUnitStatus } from './dealUnitSync'
export { summaryNightly, summaryOnDeal, summaryOnLead, summaryOnUnit, summaryOnVisit } from './summary'
export { notifyLeadAssigned, notifyTasksDue } from './notify'
export { mcubeCall } from './mcubeCall'
export { mcubeEvent } from './mcubeEvent'
export { waOutbox, waFlush } from './waOutbox'
export { waWebhook } from './waWebhook'
export { waBotOnInbound } from './waBot'
export { waBotResume } from './waBotHandover'
export { mailOutbox, mailFlush } from './mailOutbox'
export { mailUnsubscribe } from './mailUnsubscribe'
export { mailTest } from './mailTest'
export { waTriggerLeadCreated, waTriggerLeadStatus, waTriggerDealStage, waTriggerVisitScheduled, waTriggerMissedCall } from './waTriggers'
export { waReminders } from './waReminders'
export { waTemplates } from './waTemplates'
export { waSendManual } from './waManual'
export { waBulk } from './waBulk'
export { waRetry } from './waRetry'
export { waSetup } from './waSetup'
export { qConfig, qLoad, qSave, qUploadUrl, qSubmit } from './questionnaire'
export * from './phase3/approvalsExports'
export * from './phase3/inventoryExports'
export * from './phase3/pricingExports'
export * from './phase3/greExports'
export * from './phase4/bookingExports'
export * from './phase4/collectionExports'
export * from './phase4/customerExports'
export * from './phase4/foundationExports'
export * from './finance/payablesExports'
export * from './finance/ledgerExports'
export * from './finance/treasuryExports'
export * from './security/exports'
export * from './partners/exports'
export * from './marketing/exports'
export * from './command/exports'
export * from './tasks/exports'
export { workReportSave, workReportList } from './tasks/workReport'
export { workflowSave, workflowArchive, workflowStart, workflowStepDone, workflowCancel, workflowList, workflowTaskDone } from './tasks/workflows'
export * from './privacy/exports'
export * from './legal/exports'
export * from './procurement/exports'
export * from './construction/exports'
