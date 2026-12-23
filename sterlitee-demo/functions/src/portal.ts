import './options'
import { createHash } from 'node:crypto'
import { getAuth } from 'firebase-admin/auth'
import { getFirestore } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { isOwnerEmail, isValidEmail, normaliseEmail } from './lib'
import { requireActor } from './hr/auth'
import { blankContext } from './waTriggerLib'
import { isLapsed } from './crm/demandLib'
import { owedPaise } from './crm/taxSnapshot'
import { loadCollectionSettings, rowsOfBooking } from './receipts'

const PORTAL_URL = 'https://regal-park-crm.web.app/#/portal'
const CLAIM = 'portalCustomerId'

async function adminOnly(request: Parameters<typeof requireActor>[1]) {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  if (!actor.isAdmin) throw new HttpsError('permission-denied', 'Admins only')
  return { db, actor }
}

// Strips this customer's claim and disables the login. A login that now serves another customer is left alone; a missing one is fine.
async function release(uid: string, customerId: string): Promise<void> {
  const auth = getAuth()
  try {
    const user = await auth.getUser(uid)
    if (user.customClaims?.[CLAIM] !== customerId) return
    const { [CLAIM]: _removed, ...rest } = user.customClaims
    await auth.setCustomUserClaims(uid, rest)
    await auth.updateUser(uid, { disabled: true })
  } catch (error) {
    if ((error as { code?: string }).code !== 'auth/user-not-found') throw error
  }
}

const customerIdOf = (data: unknown): string => {
  const id = (data as { customerId?: unknown } | null)?.customerId
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(id)) throw new HttpsError('invalid-argument', 'Customer is required')
  return id
}

// Buyers are never added to the allowlist: the claim alone gives portal access, and staff rules reject any token carrying it.
export const portalInvite = onCall(async request => {
  const { db, actor } = await adminOnly(request)
  const customerId = customerIdOf(request.data)
  const customerRef = db.doc(`crm_customers/${customerId}`)
  const customer = (await customerRef.get()).data() as { applicants?: { name?: string; email?: string }[]; portal?: { uid?: string } } | undefined
  if (!customer) throw new HttpsError('not-found', 'Customer not found')
  const applicant = (customer.applicants ?? []).find(item => normaliseEmail(item?.email))
  const email = normaliseEmail(applicant?.email)
  if (!email || !isValidEmail(email)) throw new HttpsError('failed-precondition', 'The customer has no valid email address')
  if (isOwnerEmail(email) || (await db.doc(`allowlist/${email}`).get()).exists) throw new HttpsError('failed-precondition', 'That email belongs to staff')

  const auth = getAuth()
  let user = await auth.getUserByEmail(email).catch((error: { code?: string }) => {
    if (error.code === 'auth/user-not-found') return null
    throw error
  })
  const linked = user?.customClaims?.[CLAIM]
  if (linked && linked !== customerId) throw new HttpsError('already-exists', 'That email is linked to another customer')
  if (!user) user = await auth.createUser({ email, displayName: applicant?.name || undefined })
  else if (user.disabled) await auth.updateUser(user.uid, { disabled: false })
  await auth.setCustomUserClaims(user.uid, { ...(user.customClaims ?? {}), [CLAIM]: customerId })

  if (customer.portal?.uid && customer.portal.uid !== user.uid) await release(customer.portal.uid, customerId)
  const link = await auth.generateSignInWithEmailLink(email, { url: PORTAL_URL })
  const name = applicant?.name || 'Customer'
  const now = Date.now()
  const dedupeKey = `portal-invite:${customerId}:${now}`
  await db.doc(`mail_outbox/${createHash('sha1').update(dedupeKey).digest('hex')}`).create({
    customerId, to: email, category: 'utility', subject: 'Your Sterlitee customer portal access',
    body: `Dear {{name}},\n\nYou can now view your booking, payments and documents in the customer portal. Sign in with this link:\n\n${link}\n\nThe link works only for ${email}. You can also set a password after signing in.`,
    context: blankContext({ name }), dedupeKey, status: 'queued', sendAfter: 0,
  })
  await customerRef.update({ portal: { uid: user.uid, email, invitedAt: now, invitedBy: actor.email, active: true } })
  return { ok: true, uid: user.uid }
})

export const portalRevoke = onCall(async request => {
  const { db, actor } = await adminOnly(request)
  const customerId = customerIdOf(request.data)
  const customerRef = db.doc(`crm_customers/${customerId}`)
  const portal = ((await customerRef.get()).data() as { portal?: { uid?: string } } | undefined)?.portal
  const uid = portal?.uid
  if (!uid) throw new HttpsError('failed-precondition', 'No portal access to revoke')
  await release(uid, customerId)
  await customerRef.update({ portal: { ...portal, active: false, revokedAt: Date.now(), revokedBy: actor.email } })
  return { ok: true }
})

// What the signed-in buyer still has to pay on each live booking, GST included, over every open instalment. Buyers cannot read the instalments.
export const portalBalances = onCall(async request => {
  const customerId = request.auth?.token?.[CLAIM]
  if (typeof customerId !== 'string' || !customerId) throw new HttpsError('permission-denied', 'Not permitted')
  const db = getFirestore()
  const { finance, taxableCharges } = await loadCollectionSettings(db)
  const bookings = (await db.collection('crm_bookings').where('customerId', '==', customerId).get()).docs.filter(booking => !isLapsed(booking.data()))
  const balances: Record<string, number> = {}
  const owed = new Map<string, number>()
  for (const booking of bookings) {
    const rows = new Map((await rowsOfBooking(db, booking.id, booking.data().dealId)).map(row => [row.id, row.data()]))
    const own = [...rows].filter(([, row]) => row.archived !== true && (!row.customerId || row.customerId === customerId))
    // No instalments means the figure is unknown, not nil: the portal shows a dash.
    for (const [id, row] of own) owed.set(id, owedPaise({ ...row, id }, finance, taxableCharges))
    if (own.length) balances[booking.id] = own.reduce((sum, [id]) => sum + (owed.get(id) as number), 0)
  }
  // What is left of each open demand, as the reminder works it out: the buyer cannot read the instalments.
  const demandsLeft: Record<string, number> = {}
  for (const demand of (await db.collection('crm_demands').where('customerId', '==', customerId).get()).docs) {
    const { status, amountPaise, paymentIds } = demand.data()
    const ids = ((paymentIds ?? []) as string[]).filter(id => owed.has(id))
    if (status === 'open' && ids.length) demandsLeft[demand.id] = Math.min(Number(amountPaise) || 0, ids.reduce((sum, id) => sum + (owed.get(id) as number), 0))
  }
  return Object.keys(demandsLeft).length ? { balances, demandsLeft } : { balances }
})
