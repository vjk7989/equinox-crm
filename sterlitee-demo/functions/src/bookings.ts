import './options'
import { randomUUID } from 'node:crypto'
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore'
import { getStorage } from 'firebase-admin/storage'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { sanitizeBookings, type BookingSettings, type RoleKey } from './crm/bookingSettingsLib'
import { kycWarning, validateWaiver, type KycCustomer } from './crm/kycLib'
import { sanitizeLists, type Lists } from './crm/listsLib'
import { requireActor, type Actor } from './hr/auth'

const SETTINGS_PATH = 'shared_documents/crm_settings'
const MAX_APPLICANTS = 4
const MAX_KYC_BYTES = 10 * 1024 * 1024
const KYC_URL_MINUTES = 15
const KYC_TYPES: Record<string, string> = { 'application/pdf': '.pdf', 'image/jpeg': '.jpg', 'image/png': '.png' }
const PAN = /^[A-Z]{5}[0-9]{4}[A-Z]$/
type Row = Record<string, unknown>

async function loadSettings(db: Firestore): Promise<{ lists: Lists; bookings: BookingSettings }> {
  const doc = ((await db.doc(SETTINGS_PATH).get()).data() as { doc?: { lists?: unknown; bookings?: unknown } } | undefined)?.doc
  return { lists: sanitizeLists(doc?.lists), bookings: sanitizeBookings(doc?.bookings) }
}

const text = (value: unknown, label: string, max: number, required = true): string => {
  const out = typeof value === 'string' ? value.trim() : ''
  if (required && !out) throw new HttpsError('invalid-argument', `${label} is required`)
  if (out.length > max) throw new HttpsError('invalid-argument', `${label} must be ${max} characters or fewer`)
  return out
}
const bookingIdOf = (value: unknown): string => {
  const id = text(value, 'Booking', 100)
  if (!/^B-[A-Za-z0-9_-]+$/.test(id)) throw new HttpsError('invalid-argument', 'Not a booking id')
  return id
}
// Admin is supreme; everyone else needs a role the admin put on this action.
const requireRole = (actor: Actor, bookings: BookingSettings, key: RoleKey, ownerEmail?: unknown): void => {
  if (actor.isAdmin || bookings.roles[key].includes(actor.role) || (ownerEmail && ownerEmail === actor.email)) return
  throw new HttpsError('permission-denied', 'Your role cannot do this')
}

async function loadBooking(db: Firestore, id: string): Promise<{ ref: FirebaseFirestore.DocumentReference; data: Row }> {
  const ref = db.doc(`crm_bookings/${id}`)
  const data = (await ref.get()).data()
  if (!data) throw new HttpsError('not-found', 'Booking not found')
  if (data.archived === true) throw new HttpsError('failed-precondition', 'This booking is archived')
  return { ref, data }
}

// KYC is warn only: this records the result on every booking of the customer and never refuses anything.
async function syncKyc(db: Firestore, customerId: string, lists: Lists) {
  const customer = (await db.doc(`crm_customers/${customerId}`).get()).data() as (KycCustomer & { dealIds?: string[] }) | undefined
  const warning = kycWarning(customer, { kycDocs: lists.kycDocs.filter(item => item.active) })
  for (const dealId of customer?.dealIds ?? []) {
    const ref = db.doc(`crm_bookings/B-${dealId}`)
    if ((await ref.get()).exists) await ref.update({ kycComplete: warning.missing.length === 0 })
  }
  return warning
}

export const bookingUpdateApplicants = onCall(async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const data = (request.data ?? {}) as Row
  const { lists, bookings } = await loadSettings(db)
  const { data: booking } = await loadBooking(db, bookingIdOf(data.bookingId))
  requireRole(actor, bookings, 'confirm', booking.execEmail)
  if (!Array.isArray(data.applicants) || !data.applicants.length || data.applicants.length > MAX_APPLICANTS) throw new HttpsError('invalid-argument', `Give 1 to ${MAX_APPLICANTS} applicants`)
  const buyerTypes = new Set(lists.buyerTypes.filter(item => item.active).map(item => item.id))
  const customerId = String(booking.customerId)
  const customerRef = db.doc(`crm_customers/${customerId}`)
  const customer = (await customerRef.get()).data() as { applicants?: Row[]; kyc?: Record<string, Row> } | undefined
  const before = customer?.applicants ?? []
  const used = new Set<number>()
  const applicants = (data.applicants as Row[]).map((raw, index) => {
    const buyerType = text(raw?.buyerType, 'Buyer type', 60, false)
    if (buyerType && !buyerTypes.has(buyerType)) throw new HttpsError('invalid-argument', 'Unknown buyer type')
    // Same normalising as the deal trigger, so a PAN is valid in both places or neither.
    const pan = text(raw?.pan, 'PAN', 40, false).replace(/[^A-Za-z0-9]/g, '').toUpperCase()
    if (pan && !PAN.test(pan)) throw new HttpsError('invalid-argument', 'PAN must look like ABCDE1234F')
    const name = text(raw?.name, 'Name', 120)
    // The same person as before: by id, then by PAN, then by name in the same slot. Their KYC follows them.
    const same = (old: Row, j: number) => !used.has(j) && ((typeof raw?.applicantId === 'string' && old.applicantId === raw.applicantId) || (!!pan && old.pan === pan) || (j === index && String(old.name).toLowerCase() === name.toLowerCase()))
    const was = before.findIndex(same)
    if (was >= 0) used.add(was)
    return {
      applicant: { applicantId: (was >= 0 && typeof before[was].applicantId === 'string' ? before[was].applicantId : randomUUID()) as string, role: index === 0 ? 'primary' : 'co-applicant', name, phone: text(raw?.phone, 'Phone', 20, false).replace(/\D/g, '').slice(-10),
        email: text(raw?.email, 'Email', 120, false).toLowerCase(), pan, address: text(raw?.address, 'Address', 400, false), buyerType },
      was,
    }
  })
  const list = applicants.map(item => item.applicant)
  const seen = new Set<string>()
  for (const key of list.flatMap(item => [item.pan && `pan:${item.pan}`, item.phone.length === 10 && `phone:${item.phone}`]).filter((k): k is string => !!k)) {
    if (seen.has(key)) throw new HttpsError('invalid-argument', 'Two applicants share the same PAN or phone')
    seen.add(key)
  }
  // KYC is stored by applicant slot, so move each person's entries to their new slot and drop those of anyone who left.
  const kyc: Record<string, Row> = {}
  applicants.forEach((item, index) => { if (item.was >= 0 && customer?.kyc?.[String(item.was)]) kyc[String(index)] = customer.kyc[String(item.was)] })
  await customerRef.update({
    applicants: list, kyc, phones: [...new Set(list.map(item => item.phone).filter(Boolean))], pans: [...new Set(list.map(item => item.pan).filter(Boolean))], updated: FieldValue.serverTimestamp(),
  })
  return { ok: true, kyc: await syncKyc(db, customerId, lists) }
})

export const bookingSetKyc = onCall(async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const data = (request.data ?? {}) as Row
  const { lists, bookings } = await loadSettings(db)
  const { data: booking } = await loadBooking(db, bookingIdOf(data.bookingId))
  const action = data.action
  // Anyone who may edit the booking can upload a file; verifying and waiving need the KYC role.
  if (action === 'upload') requireRole(actor, bookings, 'kycVerify', booking.execEmail)
  else if (action === 'verify' || action === 'waive') requireRole(actor, bookings, 'kycVerify')
  else throw new HttpsError('invalid-argument', 'Action must be upload, verify or waive')
  const docId = text(data.docId, 'Document', 80)
  if (!lists.kycDocs.some(item => item.id === docId)) throw new HttpsError('invalid-argument', 'Unknown KYC document')
  const customerId = String(booking.customerId)
  const customerRef = db.doc(`crm_customers/${customerId}`)
  const index = data.applicant
  const customer = (await customerRef.get()).data() as { applicants?: unknown[]; kyc?: Record<string, Record<string, Row>> } | undefined
  if (!customer || typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= (customer.applicants?.length ?? 0)) throw new HttpsError('invalid-argument', 'Unknown applicant')
  const key = String(index)
  const at = new Date().toISOString()
  const keep = (entries: Record<string, Row>, entry: Row) => ({ ...(customer.kyc ?? {}), [key]: { ...entries, [docId]: entry } })
  const entries = customer.kyc?.[key] ?? {}
  let result: Row = {}
  let entry: Row
  if (action === 'upload') {
    const name = text(data.name, 'File name', 200)
    const type = text(data.type, 'File type', 80)
    const size = Number(data.size)
    if (!KYC_TYPES[type]) throw new HttpsError('invalid-argument', 'Upload a PDF, JPG or PNG')
    if (!Number.isFinite(size) || size <= 0 || size > MAX_KYC_BYTES) throw new HttpsError('invalid-argument', 'File must be 10 MB or smaller')
    // The extension comes from the declared type; whatever the client typed after the first dot is dropped.
    const fileName = `${(name.split(/[\\/]/).pop() ?? '').split('.')[0].replace(/[^A-Za-z0-9_-]/g, '_') || 'file'}${KYC_TYPES[type]}`
    const path = `crm-customers/${customerId}/kyc/${key}/${docId.replace(/[^A-Za-z0-9_-]/g, '_')}/${randomUUID()}-${fileName}`
    const [url] = await getStorage().bucket().file(path).getSignedUrl({
      version: 'v4', action: 'write', expires: Date.now() + KYC_URL_MINUTES * 60_000, contentType: type,
      extensionHeaders: { 'x-goog-content-length-range': `0,${size}` },
    })
    entry = { status: 'uploaded', path, name: fileName, by: actor.email, at }
    result = { url, path, contentType: type }
  } else if (action === 'verify') {
    const current = entries[docId]
    if (!current?.path) throw new HttpsError('failed-precondition', 'Upload the document before verifying it')
    entry = { ...current, status: 'verified', by: actor.email, at }
  } else {
    const waiver = validateWaiver(data.reason)
    if (!waiver.ok) throw new HttpsError('invalid-argument', waiver.error)
    entry = { ...entries[docId], status: 'waived', reason: waiver.reason, by: actor.email, at }
  }
  await customerRef.update({ kyc: keep(entries, entry), updated: FieldValue.serverTimestamp() })
  return { ok: true, ...result, kyc: await syncKyc(db, customerId, lists) }
})

export const bookingConfirm = onCall(async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const { lists, bookings } = await loadSettings(db)
  const { ref, data: booking } = await loadBooking(db, bookingIdOf(((request.data ?? {}) as Row).bookingId))
  requireRole(actor, bookings, 'confirm')
  if (booking.status !== 'provisional') throw new HttpsError('failed-precondition', 'Only a provisional booking can be confirmed')
  // Warn only: missing KYC is reported and stored, never a reason to refuse.
  const warning = await syncKyc(db, String(booking.customerId), lists)
  await ref.update({ status: 'confirmed', confirmedBy: actor.email, confirmedAt: FieldValue.serverTimestamp(), kycComplete: warning.missing.length === 0 })
  return { ok: true, kycComplete: warning.missing.length === 0, missing: warning.missing, warning: warning.message }
})

export const bookingAgreementStep = onCall(async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const data = (request.data ?? {}) as Row
  const { lists, bookings } = await loadSettings(db)
  requireRole(actor, bookings, 'issueDocument')
  const track = data.track
  if (track !== 'ats' && track !== 'atb') throw new HttpsError('invalid-argument', 'Track must be ats or atb')
  const status = text(data.status, 'Status', 60)
  // Positions come from the full list so a booking parked on a status the admin later hid still has a place in the order.
  const order = lists.agreementStatuses.map(item => item.id)
  const target = order.indexOf(status)
  if (target < 0 || !lists.agreementStatuses[target].active) throw new HttpsError('invalid-argument', 'Unknown agreement status')
  const ref = db.doc(`crm_bookings/${bookingIdOf(data.bookingId)}`)
  return db.runTransaction(async tx => {
    const booking = (await tx.get(ref)).data()
    if (!booking || booking.archived === true) throw new HttpsError('not-found', 'Booking not found')
    if (booking.status === 'cancelled') throw new HttpsError('failed-precondition', 'This booking is cancelled')
    const current = (booking[track] ?? {}) as { status?: string; version?: number }
    const from = order.indexOf(current.status ?? '')
    // The first active step after the current one; the same step again is a re-issue. Never a step back.
    const next = lists.agreementStatuses.findIndex((item, position) => position > from && item.active)
    if (target !== next && target !== from) throw new HttpsError('failed-precondition', `Next step after ${current.status || 'the start'} is ${next < 0 ? 'none' : order[next]}`)
    const version = (current.version ?? 0) + (target === from ? 1 : 0)
    const result = { status, version }
    tx.update(ref, { [track]: result, updated: FieldValue.serverTimestamp() })
    tx.create(ref.collection('log').doc(), { track, from: current.status ?? '', to: status, version, reissue: target === from, by: actor.email, at: FieldValue.serverTimestamp() })
    return { ok: true, ...result }
  })
})

export const bookingArchive = onCall(async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const data = (request.data ?? {}) as Row
  const { bookings } = await loadSettings(db)
  requireRole(actor, bookings, 'confirm')
  const reason = text(data.reason, 'Reason', 300)
  const { ref } = await loadBooking(db, bookingIdOf(data.bookingId))
  // Cancel and archive only; the booking, its payments and receipts stay.
  await ref.update({ status: 'cancelled', cancelReason: reason, archived: true, archivedAt: FieldValue.serverTimestamp(), archivedBy: actor.email })
  return { ok: true }
})
