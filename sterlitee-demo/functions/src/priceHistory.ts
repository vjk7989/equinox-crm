import './options'
import { FieldValue, getFirestore } from 'firebase-admin/firestore'
import { onDocumentWritten } from 'firebase-functions/v2/firestore'
import { RATES_SUBJECT, diffRates, diffUnit, historyActor, historyReason, toEntries, type PriceChange, type PriceScope } from './crm/priceHistoryLib'
import { sanitizeRates } from './crm/ratesLib'

const ALREADY_EXISTS = 6

const BATCH = 400

// Create-only with a per-event id, so a retried trigger never records a change twice.
async function createOne(ref: FirebaseFirestore.DocumentReference, data: Record<string, unknown>) {
  try {
    await ref.create(data)
  } catch (error) {
    if ((error as { code?: unknown }).code !== ALREADY_EXISTS) throw error
  }
}

// Up to 400 entries per commit. Ids that already exist (a retry) are left out first; if another delivery wins the race for one,
// the chunk falls back to one create at a time, which skips what is already there.
async function record(eventId: string, changes: PriceChange[], meta: { scope: PriceScope; subjectId: string; by: string; reason: string; at: number; effectiveFrom?: number }) {
  const db = getFirestore()
  const items = toEntries(changes, meta).map((entry, index) => ({ ref: db.doc(`price_history/${eventId}-${index}`), data: { ...entry, recordedAt: FieldValue.serverTimestamp() } as Record<string, unknown> }))
  const canBatch = typeof db.batch === 'function' && typeof db.getAll === 'function'
  for (let start = 0; start < items.length; start += BATCH) {
    const chunk = items.slice(start, start + BATCH)
    if (!canBatch) {
      for (const item of chunk) await createOne(item.ref, item.data)
      continue
    }
    const existing = await db.getAll(...chunk.map(item => item.ref))
    const missing = chunk.filter((_, index) => !existing[index].exists)
    if (!missing.length) continue
    const batch = db.batch()
    for (const item of missing) batch.create(item.ref, item.data)
    try {
      await batch.commit()
    } catch (error) {
      if ((error as { code?: unknown }).code !== ALREADY_EXISTS) throw error
      for (const item of missing) await createOne(item.ref, item.data)
    }
  }
}

const ratesOf = (data: FirebaseFirestore.DocumentData | undefined) => sanitizeRates((data as { doc?: { rates?: unknown } } | undefined)?.doc?.rates)

// The rates document is { doc: { rates } }. The page stamps rates.lastChange (who, why, from when); a save that did not (another settings page) is recorded without a reason.
export const priceHistoryRates = onDocumentWritten('shared_documents/rates', async event => {
  const before = ratesOf(event.data?.before.data())
  const after = ratesOf(event.data?.after.data())
  const changes = diffRates(before, after)
  if (!changes.length || !after) return
  const stamped = after.lastChange && after.lastChange.at !== before?.lastChange?.at ? after.lastChange : undefined
  const at = new Date(event.time).getTime()
  await record(event.id, changes, { scope: 'project', subjectId: RATES_SUBJECT, by: historyActor(stamped?.by), reason: stamped?.reason ?? '', at, effectiveFrom: stamped?.effectiveFrom ?? at })
})

// Villa pricing fields. The editor sends pricingReason with the change; who comes from updatedBy, which the client stamps and the rules pin to the signed-in user.
export const priceHistoryUnits = onDocumentWritten('crm_units/{unitId}', async event => {
  const before = event.data?.before.data()
  const after = event.data?.after.data()
  const changes = diffUnit(before, after)
  if (!changes.length || !after) return
  const reason = historyReason(after.pricingReason)
  const at = new Date(event.time).getTime()
  await record(event.id, changes, { scope: 'villa', subjectId: event.params.unitId, by: historyActor(after.updatedBy), reason, at })
})
