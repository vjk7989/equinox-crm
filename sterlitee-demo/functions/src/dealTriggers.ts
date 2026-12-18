import './options'
import { FieldValue, getFirestore } from 'firebase-admin/firestore'
import { onDocumentWritten } from 'firebase-functions/v2/firestore'
import { sanitizeLists } from './crm/listsLib'
import { planPayments, sanitizeSchedule } from './crm/paymentLib'
import { priceVilla } from './crm/pricingLib'
import { sanitizeRates } from './crm/ratesLib'

const ALREADY_EXISTS = 6

export const dealBookingPayments = onDocumentWritten('crm_deals/{dealId}', async event => {
  const before = event.data?.before.data()
  const after = event.data?.after.data()
  // Historic deals added by the migration are verified by accounts, who add their payments by hand.
  if (!after || after.legacy === true) return
  const db = getFirestore()
  const lists = sanitizeLists(((await db.doc('shared_documents/crm_settings').get()).data() as { doc?: { lists?: unknown } } | undefined)?.doc?.lists)
  const booking = new Set(lists.dealStages.filter(stage => stage.countsAsBooking).map(stage => stage.id))
  if (!booking.has(String(after.stage)) || (before && booking.has(String(before.stage)))) return
  const rates = (await db.doc('shared_documents/rates').get()).data() as { doc?: { rates?: { schedule?: unknown } } } | undefined
  const bookedOn = new Date(event.time).toISOString().slice(0, 10)
  // Same figures as the cost sheet when the unit and the rate card are both available; otherwise the percent split.
  const priceable = sanitizeRates(rates?.doc?.rates)
  const unit = priceable && typeof after.unitId === 'string' && after.unitId ? (await db.doc(`crm_units/${after.unitId}`).get()).data() : undefined
  const sheet = priceable && unit ? priceVilla({ plotArea: Number(unit.plotArea), facing: String(unit.facing ?? ''), dimension: unit.dimension, buaOverride: unit.buaOverride, plc: unit.plc, plot1: unit.plot1 }, priceable) : null
  for (const payment of planPayments({ ...after, id: event.params.dealId }, sanitizeSchedule(rates?.doc?.rates?.schedule), bookedOn, sheet?.schedule)) {
    try {
      await db.doc(`crm_payments/${payment.id}`).create({ ...payment.data, created: FieldValue.serverTimestamp() })
    } catch (error) {
      if ((error as { code?: unknown }).code !== ALREADY_EXISTS) throw error
    }
  }
})
