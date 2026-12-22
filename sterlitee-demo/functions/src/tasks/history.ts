// Server-written history of every task change, in crm_tasks/{id}/history. It outlives the task, so a delete loses nothing.
import '../options'
import { isDeepStrictEqual } from 'node:util'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { onDocumentWritten } from 'firebase-functions/v2/firestore'

type Row = Record<string, unknown>

// Stamps and sync bookkeeping, not changes anyone made to the task.
const NOISE = new Set(['created', 'updatedAt', 'updatedBy', 'visibleTo', 'calSync', 'closePending'])

export function planTaskHistory(before: Row | undefined, after: Row | undefined, at: string): Row | null {
  const changes = Object.fromEntries([...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])]
    .filter(field => !NOISE.has(field) && !isDeepStrictEqual(before?.[field], after?.[field]))
    .map(field => [field, { from: before?.[field] ?? null, to: after?.[field] ?? null }]))
  if (before && after && !Object.keys(changes).length) return null
  const kind = !before ? 'created' : !after ? 'deleted'
    : (before.archived === true) === (after.archived === true) ? 'updated' : after.archived === true ? 'archived' : 'restored'
  // updatedBy names the writer only when this write stamped it; an older stamp would blame the wrong person.
  const stamped = after && (after.updatedBy !== before?.updatedBy || !isDeepStrictEqual(after.updatedAt, before?.updatedAt))
  return { at, by: stamped ? String(after.updatedBy ?? '') : '', kind, changes }
}

// The event id makes a redelivered event overwrite its own entry.
export async function recordTaskHistory(db: Firestore, taskId: string, eventId: string, before: Row | undefined, after: Row | undefined, at: string): Promise<void> {
  const entry = planTaskHistory(before, after, at)
  if (entry) await db.doc(`crm_tasks/${taskId}/history/${eventId}`).set(entry)
}

const over = (task: Row | undefined) => task?.status === 'Done' || task?.status === 'Cancelled' || task?.archived === true

// The server marks a task waiting for close approval. A browser cannot write the mark, so it is dropped here when the task
// is closed, cancelled or archived by other means, or reopened. The task is read again, because events can arrive late.
export async function clearClosePending(db: Firestore, taskId: string, before: Row | undefined, after: Row | undefined): Promise<void> {
  if (after?.closePending !== true || !(over(after) || over(before))) return
  const ref = db.doc(`crm_tasks/${taskId}`)
  await db.runTransaction(async tx => {
    const current = (await tx.get(ref)).data()
    if (current?.closePending === true && (over(current) || (over(before) && !over(after)))) tx.update(ref, { closePending: false })
  })
}

export const taskHistory = onDocumentWritten({ document: 'crm_tasks/{taskId}', retry: true }, async event => {
  const [before, after] = [event.data?.before.data(), event.data?.after.data()]
  await recordTaskHistory(getFirestore(), event.params.taskId, event.id, before, after, event.time)
  await clearClosePending(getFirestore(), event.params.taskId, before, after)
})
