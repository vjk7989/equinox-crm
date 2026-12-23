import './options'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https'
import { requireActor } from './hr/auth'
import { mayRunAdSync } from './metaAdsLib'
import { outboxId } from './waTriggerLib'

const COPIED = ['leadId', 'category', 'template', 'text', 'body', 'to', 'jobId', 'dues'] as const

// Re-queues a failed send as a new outbox doc. Held items are never retried: opt-out and consent holds are intentional.
// The new id comes from the dedupeKey, so a double click (or a race) lands on the same doc.
export async function retryOutbox(db: Firestore, request: CallableRequest<unknown>, now = Date.now()): Promise<{ outboxId: string }> {
  const actor = await requireActor(db, request)
  const settings = (await db.doc('shared_documents/crm_settings').get()).data()?.doc as { permissions?: unknown } | undefined
  if (!mayRunAdSync(actor.role, settings?.permissions)) throw new HttpsError('permission-denied', 'Not permitted')
  const data = (request.data ?? {}) as { outboxId?: unknown }
  const id = typeof data.outboxId === 'string' ? data.outboxId : ''
  if (!id || id === '.' || id === '..' || id.includes('/') || Buffer.byteLength(id) > 1500) throw new HttpsError('invalid-argument', 'outboxId is required')

  const ref = db.doc(`wa_outbox/${id}`)
  const original = await ref.get()
  if (!original.exists) throw new HttpsError('not-found', 'Send not found')
  const item = (original.data() ?? {}) as Record<string, unknown>
  const linked = typeof item.retriedAs === 'string' && item.retriedAs ? item.retriedAs : ''
  if (item.status !== 'failed') {
    // No longer failed: hand back the earlier retry only if that doc really exists.
    if (linked && (await db.doc(`wa_outbox/${linked}`).get()).exists) return { outboxId: linked }
    throw new HttpsError('failed-precondition', 'Only failed sends can be retried')
  }
  if (linked) return { outboxId: linked }

  const prior = typeof item.retryCount === 'number' && Number.isFinite(item.retryCount) && item.retryCount >= 0 ? Math.floor(item.retryCount) : 0
  const attempt = prior + 1
  const dedupeKey = `retry:${id}:${attempt}`
  const newId = outboxId(dedupeKey)
  const fresh: Record<string, unknown> = { status: 'queued', sendAfter: 0, createdAt: now, retryOf: id, retryCount: attempt, dedupeKey }
  for (const key of COPIED) if (item[key] !== undefined) fresh[key] = item[key]
  try {
    await db.doc(`wa_outbox/${newId}`).create(fresh)
  } catch (error) {
    if ((error as { code?: unknown }).code !== 6) throw error // 6 = ALREADY_EXISTS: an earlier click made it
  }
  await ref.update({ retriedAs: newId })
  return { outboxId: newId }
}

// Request: { outboxId }. Admin or marketingRoles only. Not exported from index.ts yet.
export const waRetry = onCall(async request => retryOutbox(getFirestore(), request))
