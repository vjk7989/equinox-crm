import './options'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { checklistProgress, dlpEndsOn, warrantyEnds } from './crm/checklistLib'
import { istDate } from './crm/moneyLib'
import { issueDocumentInternal, loadPhase4Settings, mayDo, requireId, text, type Phase4Settings } from './crmDocuments'
import { requireActor } from './hr/auth'

const validDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value

type Row = Record<string, unknown>
type Item = { done?: boolean; by?: string; at?: string }

// Admin list items that are switched on make up the checklist; ticks live on the booking, keyed by item id.
const checklistOf = (settings: Phase4Settings, stored: Record<string, Item>) =>
  settings.lists.handoverItems.filter(item => item.active).map(item => ({ id: item.id, label: item.label, done: stored[item.id]?.done === true }))

async function loadBooking(db: Firestore, bookingId: string) {
  const ref = db.doc(`crm_bookings/${bookingId}`)
  const booking = (await ref.get()).data()
  if (!booking || booking.archived === true || booking.status === 'cancelled') throw new HttpsError('not-found', 'Unknown booking')
  return { ref, booking }
}

const handoverOf = (booking: Row) => ((booking.handover ?? {}) as { items?: Record<string, Item>; possessionOn?: string } & Row)

// Tick or untick one checklist item. Closed once possession is recorded.
export const handoverSetItem = onCall({ timeoutSeconds: 60 }, async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const settings = await loadPhase4Settings(db)
  if (!mayDo(actor, settings, 'handover')) throw new HttpsError('permission-denied', 'Not permitted')
  const data = (request.data ?? {}) as Row
  const bookingId = requireId(data.bookingId, 'Booking')
  const itemId = text(data.itemId, 80)
  if (typeof data.done !== 'boolean') throw new HttpsError('invalid-argument', 'done must be true or false')
  if (!settings.lists.handoverItems.some(item => item.id === itemId && item.active)) throw new HttpsError('invalid-argument', 'Unknown checklist item')
  const { ref } = await loadBooking(db, bookingId)
  return db.runTransaction(async tx => {
    const booking = (await tx.get(ref)).data() ?? {}
    const handover = handoverOf(booking)
    if (handover.possessionOn) throw new HttpsError('failed-precondition', 'Possession is already recorded')
    const items = { ...(handover.items ?? {}), [itemId]: { done: data.done as boolean, by: actor.email, at: new Date().toISOString() } }
    tx.update(ref, { handover: { ...handover, items } })
    return { progress: checklistProgress(checklistOf(settings, items)) }
  })
})

// Possession: needs the whole checklist ticked, sets possessionOn and dlpEndsOn (admin dlpMonths), works out each warranty's end
// and issues the possession letter. The letter goes first, so a failed render changes nothing on the booking.
export const handoverPossess = onCall({ timeoutSeconds: 120 }, async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const settings = await loadPhase4Settings(db)
  if (!mayDo(actor, settings, 'handover')) throw new HttpsError('permission-denied', 'Not permitted')
  const data = (request.data ?? {}) as Row
  const bookingId = requireId(data.bookingId, 'Booking')
  const possessionOn = text(data.possessionOn, 10)
  if (!validDate(possessionOn)) throw new HttpsError('invalid-argument', 'Enter the possession date')
  if (possessionOn > istDate(new Date())) throw new HttpsError('invalid-argument', 'The possession date cannot be in the future')
  const { ref, booking } = await loadBooking(db, bookingId)
  const handover = handoverOf(booking)
  if (handover.possessionOn) throw new HttpsError('failed-precondition', 'Possession is already recorded')
  const checklist = checklistOf(settings, handover.items ?? {})
  const pending = checklist.filter(item => !item.done)
  if (pending.length && settings.bookings.handover.requireChecklist) throw new HttpsError('failed-precondition', `Checklist not complete: ${pending.map(item => item.label).join(', ')}`)
  const dlpEnds = dlpEndsOn(possessionOn, settings.bookings.dlpMonths)
  const warranties = warrantyEnds(settings.lists.warranties.filter(item => item.active).map(item => ({ id: item.id, warrantyMonths: item.months })), possessionOn)
  const letter = await issueDocumentInternal(db, { bookingId, templateId: 'possession', issuedBy: actor.email, booking: { possessionOn, dlpEndsOn: dlpEnds } })
  try {
    await db.runTransaction(async tx => {
      const fresh = handoverOf((await tx.get(ref)).data() ?? {})
      if (fresh.possessionOn) throw new HttpsError('failed-precondition', 'Possession is already recorded')
      tx.update(ref, {
        handover: { ...fresh, possessionOn, dlpEndsOn: dlpEnds, warrantyEnds: warranties, possessionDocumentId: letter.id, possessionBy: actor.email, ...(pending.length && { skippedItems: pending.map(item => item.id) }) },
      })
    })
  } catch (error) {
    // Lost the race or the write failed: the letter is archived (never deleted) so it cannot be read as the possession letter.
    await db.doc(`crm_documents/${letter.id}`).update({ archived: true, archivedAt: Date.now(), archivedBy: actor.email, archivedReason: 'possession race' }).catch(() => undefined)
    throw error
  }
  return { possessionOn, dlpEndsOn: dlpEnds, warrantyEnds: warranties, documentId: letter.id, url: letter.url, kycWarning: letter.kycWarning }
})

const TRACK_LISTS = { loan: 'loanSteps', registration: 'registrationSteps' } as const

// Tick or untick one loan or registration step. Steps come from the admin list of the track; each change is logged on the booking.
export const bookingChecklistStep = onCall({ timeoutSeconds: 60 }, async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const settings = await loadPhase4Settings(db)
  if (!mayDo(actor, settings, 'handover')) throw new HttpsError('permission-denied', 'Not permitted')
  const data = (request.data ?? {}) as Row
  const bookingId = requireId(data.bookingId, 'Booking')
  const track = data.track
  if (track !== 'loan' && track !== 'registration') throw new HttpsError('invalid-argument', 'Track must be loan or registration')
  const stepId = text(data.stepId, 80)
  if (typeof data.done !== 'boolean') throw new HttpsError('invalid-argument', 'done must be true or false')
  if (!settings.lists[TRACK_LISTS[track]].some(item => item.id === stepId && item.active)) throw new HttpsError('invalid-argument', 'Unknown step')
  const { ref } = await loadBooking(db, bookingId)
  const at = new Date().toISOString()
  return db.runTransaction(async tx => {
    const booking = (await tx.get(ref)).data()
    if (!booking || booking.archived === true || booking.status === 'cancelled') throw new HttpsError('not-found', 'Unknown booking')
    const current = (booking[track] ?? {}) as { items?: Record<string, Item> } & Row
    const items = { ...(current.items ?? {}), [stepId]: { done: data.done as boolean, by: actor.email, at } }
    tx.update(ref, { [track]: { ...current, items } })
    tx.create(db.collection(`crm_bookings/${bookingId}/log`).doc(), { at, by: actor.email, action: 'checklist-step', track, stepId, done: data.done })
    return { track, stepId, done: data.done as boolean }
  })
})
