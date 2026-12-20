import './options'
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore'
import { onDocumentWritten } from 'firebase-functions/v2/firestore'
import { sanitizeBookings } from './crm/bookingSettingsLib'
import { entityOfProject, sanitizeEntities, sanitizeProjectMeta } from './crm/entityLib'
import { missingKyc } from './crm/kycLib'
import { sanitizeLists } from './crm/listsLib'
import { istDate, rupeesToPaise } from './crm/moneyLib'
import { nextNumber } from './numbering'
import { planPayments, sanitizeSchedule } from './crm/paymentLib'
import { priceVilla } from './crm/pricingLib'
import { sanitizeRates } from './crm/ratesLib'
import { unitPricingInput, unitPricingSourceOf } from './crm/unitPricingInput'
import { sanitizeVillaTypes, villaTypeDefaults } from './crm/villaTypesLib'

const ALREADY_EXISTS = 6
const RECORD_BASE = { archived: false, archivedAt: null, archivedBy: null }
const digits = (value: unknown) => (typeof value === 'string' ? value.replace(/\D/g, '').slice(-10) : '')
// Only a well-formed PAN identifies a buyer; placeholders such as 'NA' must never merge two people.
const PAN = /^[A-Z]{5}[0-9]{4}[A-Z]$/
const panOf = (value: unknown) => {
  const pan = typeof value === 'string' ? value.toUpperCase().replace(/[^A-Z0-9]/g, '') : ''
  return PAN.test(pan) ? pan : ''
}

// One customer per buyer across villas (matched by phone or PAN); otherwise a new one keyed by the deal, so a retry never makes a second.
async function customerFor(db: Firestore, dealId: string, deal: Record<string, unknown>, extra: Record<string, unknown>): Promise<string> {
  const phone = digits(deal.phone)
  const pan = panOf(deal.pan)
  const find = async (field: string, value: string) => (value ? (await db.collection('crm_customers').where(field, 'array-contains', value).limit(1).get()).docs[0] : undefined)
  const byPan = await find('pans', pan)
  const byPhone = await find('phones', phone.length === 10 ? phone : '')
  // A valid PAN is the stronger identity, so it wins when the phone points at someone else.
  const hit = byPan ?? byPhone
  if (byPan && byPhone && byPan.id !== byPhone.id) console.warn('crm customer match conflict: phone and PAN belong to different customers', { dealId })
  if (hit) {
    await hit.ref.update({ dealIds: FieldValue.arrayUnion(dealId), ...(phone.length === 10 ? { phones: FieldValue.arrayUnion(phone) } : {}), ...(pan ? { pans: FieldValue.arrayUnion(pan) } : {}) })
    return hit.id
  }
  const id = `C-${dealId}`
  try {
    await db.doc(`crm_customers/${id}`).create({
      applicants: [{ role: 'primary', name: typeof deal.customer === 'string' ? deal.customer : '', phone, email: typeof deal.email === 'string' ? deal.email : '', pan, address: '', buyerType: '' }],
      phones: phone ? [phone] : [], pans: pan ? [pan] : [], kyc: {}, leadId: typeof deal.leadId === 'string' ? deal.leadId : '', dealIds: [dealId],
      execEmail: typeof deal.execEmail === 'string' ? deal.execEmail.trim().toLowerCase() : '', ...extra, ...RECORD_BASE, created: FieldValue.serverTimestamp(),
    })
  } catch (error) {
    if ((error as { code?: unknown }).code !== ALREADY_EXISTS) throw error
  }
  return id
}

// A booking follows its deal's villa until it is confirmed; after that a change is only logged as a warning.
async function syncVilla(db: Firestore, dealId: string, before: Record<string, unknown>, after: Record<string, unknown>, time: string) {
  if (before.unitId === after.unitId || typeof after.unitId !== 'string') return
  const ref = db.doc(`crm_bookings/B-${dealId}`)
  const booking = (await ref.get()).data()
  if (!booking || booking.archived === true) return
  if (booking.status !== 'provisional') {
    console.warn('crm booking villa not changed: booking is no longer provisional', { dealId, status: booking.status })
    return
  }
  await ref.update({ unitId: after.unitId })
  await db.doc(`crm_bookings/B-${dealId}/log/unit-${time}`).create({ kind: 'unit-change', from: booking.unitId ?? '', to: after.unitId, at: FieldValue.serverTimestamp() })
}

export const dealBookingPayments = onDocumentWritten('crm_deals/{dealId}', async event => {
  const before = event.data?.before.data()
  const after = event.data?.after.data()
  // Historic deals added by the migration are verified by accounts, who add their payments by hand.
  if (!after || after.legacy === true) return
  const db = getFirestore()
  const settings = ((await db.doc('shared_documents/crm_settings').get()).data() as { doc?: { lists?: unknown; villaTypes?: unknown; entities?: unknown; projectMeta?: unknown; bookings?: unknown } } | undefined)?.doc
  const lists = sanitizeLists(settings?.lists)
  const booking = new Set(lists.dealStages.filter(stage => stage.countsAsBooking).map(stage => stage.id))
  if (!booking.has(String(after.stage))) return
  if (before && booking.has(String(before.stage))) return syncVilla(db, event.params.dealId, before, after, event.time)
  const rates = (await db.doc('shared_documents/rates').get()).data() as { doc?: { rates?: { schedule?: unknown } } } | undefined
  const bookedOn = istDate(event.time)
  // Same figures as the cost sheet when the unit and the rate card are both available; otherwise the percent split.
  const priceable = sanitizeRates(rates?.doc?.rates)
  const unit = priceable && typeof after.unitId === 'string' && after.unitId ? (await db.doc(`crm_units/${after.unitId}`).get()).data() : undefined
  const type = unit ? sanitizeVillaTypes(settings?.villaTypes).find(item => item.id === unit.villaTypeId) : undefined
  const sheet = priceable && unit ? priceVilla(unitPricingInput(unitPricingSourceOf(unit), type ? villaTypeDefaults(type) : undefined), priceable) : null
  const dealId = event.params.dealId
  const projectId = typeof after.project === 'string' ? after.project : ''
  const entities = sanitizeEntities(settings?.entities)
  const entity = entityOfProject({ entities, projectMeta: sanitizeProjectMeta(settings?.projectMeta, entities) }, projectId)
  const bookings = sanitizeBookings(settings?.bookings)
  const scope = { entityId: entity.id, projectId }
  const customerId = await customerFor(db, dealId, after, scope)
  const bookingId = `B-${dealId}`
  await db.runTransaction(async tx => {
    const ref = db.doc(`crm_bookings/${bookingId}`)
    if ((await tx.get(ref)).exists) return
    // Warn only: missing KYC never blocks a booking, it is just recorded. Reads first, then the counter write.
    const kycComplete = missingKyc((await tx.get(db.doc(`crm_customers/${customerId}`))).data() as never, lists.kycDocs.filter(item => item.active)).length === 0
    const number = await nextNumber(tx, entity, 'booking', bookedOn, projectId)
    const status = lists.agreementStatuses.find(item => item.active)?.id ?? ''
    tx.create(ref, {
      number, dealId, unitId: typeof after.unitId === 'string' ? after.unitId : '', customerId, bookedOn, agreedValuePaise: rupeesToPaise(typeof after.value === 'number' && after.value > 0 ? Math.round(after.value) : 0),
      status: 'provisional', kycComplete, ats: { status, version: 0 }, atb: { status, version: 0 }, loan: { step: '' }, registration: { step: '' },
      handover: { items: {}, possessionOn: '', dlpEndsOn: '' }, esign: { status: 'not-configured' },
      execEmail: typeof after.execEmail === 'string' ? after.execEmail.trim().toLowerCase() : '', ...scope, ...RECORD_BASE, created: FieldValue.serverTimestamp(),
    })
  })
  const link = { bookingId, customerId, ...scope, rowTrack: bookings.rowTrack, rowNeedsCertification: bookings.rowNeedsCertification }
  for (const payment of planPayments({ ...after, id: dealId }, sanitizeSchedule(rates?.doc?.rates?.schedule), bookedOn, sheet?.schedule, link)) {
    try {
      await db.doc(`crm_payments/${payment.id}`).create({ ...payment.data, created: FieldValue.serverTimestamp() })
    } catch (error) {
      if ((error as { code?: unknown }).code !== ALREADY_EXISTS) throw error
    }
  }
})
