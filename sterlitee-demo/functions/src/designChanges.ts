import './options'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { rupeesToPaise } from './crm/moneyLib'
import { entityOfProject } from './crm/entityLib'
import { canTransitionDesignChange, transitionDesignChange } from './crm/serviceLib'
import { execEmailOf, issueDocumentInternal, loadPhase4Settings, mayDo, requireId, text } from './crmDocuments'
import { requireActor } from './hr/auth'
import { callerOf } from './serviceRequests'

const MAX_QUOTE_RUPEES = 1e12

type Row = Record<string, unknown>

async function bookingFor(db: Firestore, bookingId: string): Promise<Row> {
  const booking = (await db.doc(`crm_bookings/${bookingId}`).get()).data()
  if (!booking || booking.archived === true) throw new HttpsError('not-found', 'Unknown booking')
  return booking
}

const history = (row: Row, entry: Row): Row[] => [...(Array.isArray(row.history) ? (row.history as Row[]) : []), entry]

// Staff, or the buyer on their own booking, asks for a change.
export const designChangeRequest = onCall({ timeoutSeconds: 60 }, async request => {
  const db = getFirestore()
  const caller = await callerOf(db, request)
  const data = (request.data ?? {}) as Row
  const bookingId = requireId(data.bookingId, 'Booking')
  const description = text(data.request, 1000)
  if (!description) throw new HttpsError('invalid-argument', 'Describe the change')
  const booking = await bookingFor(db, bookingId)
  const customerId = text(booking.customerId, 200)
  if (caller.portalCustomerId && caller.portalCustomerId !== customerId) throw new HttpsError('permission-denied', 'Not your booking')
  const projectId = text(booking.projectId, 200)
  const settings = await loadPhase4Settings(db)
  const customer = customerId ? (await db.doc(`crm_customers/${customerId}`).get()).data() : undefined
  const now = new Date().toISOString()
  const ref = db.collection('crm_design_changes').doc()
  await ref.create({
    bookingId, customerId, request: description, quotePaise: null, status: 'requested', requestedBy: caller.email, requestedAt: now,
    history: [{ at: now, by: caller.email, action: 'requested', status: 'requested' }],
    entityId: entityOfProject({ entities: settings.entities, projectMeta: settings.projectMeta }, projectId).id, projectId, execEmail: execEmailOf(booking, customer), archived: false, archivedAt: null, archivedBy: null,
  })
  return { id: ref.id, status: 'requested' }
})

// Quote step: stores the amount, issues the quote document and moves requested -> quoted. Whole rupees only, as payments are.
export const designChangeQuote = onCall({ timeoutSeconds: 120 }, async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const settings = await loadPhase4Settings(db)
  if (!mayDo(actor, settings, 'issueDocument')) throw new HttpsError('permission-denied', 'Not permitted')
  const data = (request.data ?? {}) as Row
  const id = requireId(data.id, 'Design change')
  const rupees = data.quoteRupees
  if (typeof rupees !== 'number' || !Number.isSafeInteger(rupees) || rupees <= 0 || rupees > MAX_QUOTE_RUPEES || !Number.isSafeInteger(rupees * 100)) throw new HttpsError('invalid-argument', 'The quote must be a whole number of rupees above 0')
  const quotePaise = rupeesToPaise(rupees)
  const ref = db.doc(`crm_design_changes/${id}`)
  const current = (await ref.get()).data()
  if (!current || current.archived === true) throw new HttpsError('not-found', 'Unknown design change')
  if (!canTransitionDesignChange(String(current.status), 'quoted')) throw new HttpsError('failed-precondition', `Cannot quote a request that is ${current.status}`)
  const document = await issueDocumentInternal(db, { bookingId: String(current.bookingId), templateId: 'design-change-quote', issuedBy: actor.email, designChange: { request: String(current.request), quotePaise } })
  const now = new Date().toISOString()
  await db.runTransaction(async tx => {
    const fresh = (await tx.get(ref)).data() ?? {}
    const status = (() => { try { return transitionDesignChange(String(fresh.status), 'quoted') } catch { throw new HttpsError('failed-precondition', 'The request changed meanwhile') } })()
    tx.update(ref, { status, quotePaise, quoteDocumentId: document.id, history: history(fresh, { at: now, by: actor.email, action: 'quoted', status, quotePaise, documentId: document.id }) })
  })
  return { id, status: 'quoted', quotePaise, documentId: document.id, url: document.url }
})

// Buyer decision (the buyer in the portal, or staff with the confirm role on their behalf). Approval adds the "Design change" payment
// row on the buyer track in the same transaction, so a quote can never be approved without its row.
export const designChangeRespond = onCall({ timeoutSeconds: 60 }, async request => {
  const db = getFirestore()
  const caller = await callerOf(db, request)
  const data = (request.data ?? {}) as Row
  const id = requireId(data.id, 'Design change')
  if (data.decision !== 'approve' && data.decision !== 'reject') throw new HttpsError('invalid-argument', 'Choose approve or reject')
  const note = text(data.note, 500)
  const ref = db.doc(`crm_design_changes/${id}`)
  const current = (await ref.get()).data()
  if (!current || current.archived === true) throw new HttpsError('not-found', 'Unknown design change')
  const bookingId = String(current.bookingId)
  if (caller.portalCustomerId) {
    if (caller.portalCustomerId !== current.customerId) throw new HttpsError('permission-denied', 'Not your booking')
  } else {
    const settings = await loadPhase4Settings(db)
    if (!mayDo(await requireActor(db, request), settings, 'confirm')) throw new HttpsError('permission-denied', 'Not permitted')
  }
  const booking = await bookingFor(db, bookingId)
  const [customer, unit] = await Promise.all([
    current.customerId ? db.doc(`crm_customers/${current.customerId}`).get() : null,
    booking.unitId ? db.doc(`crm_units/${text(booking.unitId, 200)}`).get() : null,
  ])
  const paymentId = `DC-${id}`
  const now = new Date().toISOString()
  const approve = data.decision === 'approve'
  return db.runTransaction(async tx => {
    const fresh = (await tx.get(ref)).data() ?? {}
    const paymentExists = approve && (await tx.get(db.doc(`crm_payments/${paymentId}`))).exists
    let status: string
    try {
      status = transitionDesignChange(String(fresh.status), approve ? 'buyer-approved' : 'rejected')
      // The row is created now, so an approved request goes straight on to demanded.
      if (approve) status = transitionDesignChange(status, 'demanded')
    } catch { throw new HttpsError('failed-precondition', `This request is already ${fresh.status}`) }
    if (paymentExists) throw new HttpsError('failed-precondition', 'The payment row already exists')
    const quotePaise = Number(fresh.quotePaise)
    if (approve) {
      const applicants = (customer?.data()?.applicants ?? []) as { name?: string }[]
      tx.create(db.doc(`crm_payments/${paymentId}`), {
        dealId: String(booking.dealId ?? ''), booking: text(unit?.data()?.unitNo, 40) || String(booking.dealId ?? ''), customer: text(applicants[0]?.name, 120),
        milestone: 'Design change', due: '', amount: quotePaise / 100, paid: 0, status: 'Due', mode: '', execEmail: execEmailOf(booking, customer?.data()),
        bookingId, customerId: String(fresh.customerId ?? ''), entityId: String(fresh.entityId ?? ''), projectId: String(fresh.projectId ?? ''),
        rowKey: 'design-change', track: 'atb', needsCertification: false, designChangeId: id,
      })
    }
    tx.update(ref, {
      status, decidedAt: now, decidedBy: caller.email, ...(approve && { paymentId }),
      history: history(fresh, { at: now, by: caller.email, action: approve ? 'approved' : 'rejected', status, ...(note && { note }), ...(approve && { paymentId }) }),
    })
    return { id, status, ...(approve && { paymentId }) }
  })
})
