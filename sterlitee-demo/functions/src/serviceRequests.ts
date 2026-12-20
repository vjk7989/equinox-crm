import './options'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { entityOfProject } from './crm/entityLib'
import { emailsWithRole } from './crm/notifyLib'
import { istDate } from './crm/moneyLib'
import { computeTargetAt, isClosed, shouldEscalate } from './crm/serviceLib'
import { alertStaff, quietSendAfter, resolveRecipients } from './collectionAlerts'
import { loadPhase4Settings, requireId, text } from './crmDocuments'
import { requireActor } from './hr/auth'
import { isValidEmail, normaliseEmail } from './lib'
import { nextNumber } from './numbering'

// serviceLib names a status by `name`; the admin list keys it by `id`.
const closable = (items: { id: string; closed: boolean }[]) => items.map(item => ({ name: item.id, closed: item.closed }))

export type Caller = { email: string; portalCustomerId: string }

// A portal customer carries the portalCustomerId claim and is never on the allowlist; everyone else must be signed-in staff.
export async function callerOf(db: Firestore, request: Parameters<typeof requireActor>[1]): Promise<Caller> {
  const claim = request.auth?.token?.portalCustomerId
  const email = normaliseEmail(request.auth?.token?.email)
  if (typeof claim === 'string' && claim) {
    if (!email || request.auth?.token?.email_verified !== true) throw new HttpsError('unauthenticated', 'Sign in first')
    return { email, portalCustomerId: claim }
  }
  return { email: (await requireActor(db, request)).email, portalCustomerId: '' }
}

// Staff or portal customer (own booking only). The category's SLA sets the target; the owner is the buyer's executive.
export const serviceCreate = onCall({ timeoutSeconds: 60 }, async request => {
  const db = getFirestore()
  const caller = await callerOf(db, request)
  const data = (request.data ?? {}) as Record<string, unknown>
  const bookingId = requireId(data.bookingId, 'Booking')
  const description = text(data.description, 1000)
  if (!description) throw new HttpsError('invalid-argument', 'Describe the problem')
  const bookingSnap = await db.doc(`crm_bookings/${bookingId}`).get()
  const booking = bookingSnap.data()
  if (!booking || booking.archived === true) throw new HttpsError('not-found', 'Unknown booking')
  const customerId = text(booking.customerId, 200)
  if (caller.portalCustomerId && caller.portalCustomerId !== customerId) throw new HttpsError('permission-denied', 'Not your booking')
  const settings = await loadPhase4Settings(db)
  const categoryId = text(data.category, 80)
  const category = settings.lists.serviceCategories.find(item => item.id === categoryId && item.active)
  if (!category) throw new HttpsError('invalid-argument', 'Choose a valid category')
  const status = settings.lists.serviceStatuses.find(item => item.active && !item.closed)?.id
  if (!status) throw new HttpsError('failed-precondition', 'No open service status is set up')
  const now = new Date()
  if (!(Number(category.slaHours) > 0)) throw new HttpsError('failed-precondition', 'This category has no SLA hours set')
  const targetAt = computeTargetAt(now, category)
  const customer = customerId ? (await db.doc(`crm_customers/${customerId}`).get()).data() : undefined
  const projectId = text(booking.projectId, 200)
  const entity = entityOfProject({ entities: settings.entities, projectMeta: settings.projectMeta }, projectId)
  const dlpEndsOn = text(booking.handover?.dlpEndsOn, 10)
  const ref = db.collection('crm_service_requests').doc()
  const number = await db.runTransaction(async tx => {
    const next = await nextNumber(tx, entity, 'srv', now, projectId)
    tx.create(ref, {
      number: next, kind: category.kind, category: category.id, description, bookingId, customerId, ownerEmail: normaliseEmail(customer?.execEmail) || '', targetAt, status,
      source: caller.portalCustomerId ? 'portal' : 'staff', createdAt: now.toISOString(), createdBy: caller.email, closedAt: null, escalatedAt: null,
      underDlp: category.kind === 'defect' && !!dlpEndsOn && istDate(now) <= dlpEndsOn,
      history: [{ at: now.toISOString(), by: caller.email, action: 'created', status }],
      entityId: entity.id, projectId, archived: false, archivedAt: null, archivedBy: null,
    })
    return next
  })
  return { id: ref.id, number, targetAt, status }
})

// Staff only: change status and/or owner and add a note. Every change is appended to history; nothing is overwritten.
export const serviceUpdate = onCall({ timeoutSeconds: 60 }, async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const data = (request.data ?? {}) as Record<string, unknown>
  const id = requireId(data.id, 'Service request')
  const status = text(data.status, 80)
  const note = text(data.note, 1000)
  const owner = normaliseEmail(data.ownerEmail)
  if (data.ownerEmail && !isValidEmail(owner)) throw new HttpsError('invalid-argument', 'Enter a valid owner email')
  if (!status && !note && !owner) throw new HttpsError('invalid-argument', 'Nothing to change')
  const { lists } = await loadPhase4Settings(db)
  if (status && !lists.serviceStatuses.some(item => item.id === status && item.active)) throw new HttpsError('invalid-argument', 'Unknown status')
  const now = new Date().toISOString()
  return db.runTransaction(async tx => {
    const ref = db.doc(`crm_service_requests/${id}`)
    const snap = await tx.get(ref)
    const current = snap.data()
    if (!current) throw new HttpsError('not-found', 'Unknown service request')
    if (current.archived === true) throw new HttpsError('failed-precondition', 'This request is archived')
    const patch: Record<string, unknown> = {
      history: [...(Array.isArray(current.history) ? current.history : []), { at: now, by: actor.email, action: 'updated', ...(status && { status }), ...(note && { note }), ...(owner && { ownerEmail: owner }) }],
    }
    if (status) {
      patch.status = status
      patch.closedAt = isClosed(status, closable(lists.serviceStatuses)) ? now : null
    }
    if (owner) patch.ownerEmail = owner
    tx.update(ref, patch)
    return { id, status: status || current.status, ownerEmail: owner || current.ownerEmail || '' }
  })
})

// Past the target and not closed: the category's escalateTo (address or role, else admins) is told once. The alert ids are stable,
// so a run that dies before marking the request is safe to repeat.
export async function runServiceEscalation(db: Firestore, nowDate: Date = new Date()): Promise<number> {
  const now = nowDate.getTime()
  const settings = await loadPhase4Settings(db)
  const access = (await db.doc('shared_documents/access').get()).data()
  const open = await db.collection('crm_service_requests').where('escalatedAt', '==', null).get()
  const sendAfter = quietSendAfter(now, settings.quietHours)
  let escalated = 0
  for (const item of open.docs) {
    const request = item.data() ?? {}
    if (request.archived === true || !shouldEscalate({ targetAt: request.targetAt, status: String(request.status ?? ''), escalatedAt: null }, closable(settings.lists.serviceStatuses), nowDate)) continue
    const category = settings.lists.serviceCategories.find(entry => entry.id === request.category)
    const emails = resolveRecipients(access, category?.escalateTo ? [category.escalateTo] : [])
    const recipients = emails.length ? emails : emailsWithRole(access, 'admin')
    if (!recipients.length) continue
    await alertStaff(db, {
      id: `svc-escalated-${item.id}`, emails: recipients, kind: 'service_escalated', now, sendAfter, customerId: String(request.customerId ?? ''),
      title: `Service request ${request.number} is past its target`,
      body: `${request.number} (${category?.label ?? request.category}) was due by ${request.targetAt} and is still ${request.status}. Owner: ${request.ownerEmail || 'unassigned'}.`,
      extra: { serviceRequestId: item.id, bookingId: request.bookingId ?? '' },
    })
    const marked = await db.runTransaction(async tx => {
      const ref = db.doc(`crm_service_requests/${item.id}`)
      const fresh = (await tx.get(ref)).data()
      if (!fresh || fresh.escalatedAt) return false
      tx.update(ref, { escalatedAt: nowDate.toISOString(), history: [...(Array.isArray(fresh.history) ? fresh.history : []), { at: nowDate.toISOString(), by: 'system:escalation', action: 'escalated', to: recipients }] })
      return true
    })
    if (marked) escalated += 1
  }
  return escalated
}

export const serviceEscalationCheck = onSchedule({ schedule: 'every 30 minutes', timeZone: 'Asia/Kolkata', timeoutSeconds: 300, retryCount: 0 }, async () => {
  await runServiceEscalation(getFirestore())
})
