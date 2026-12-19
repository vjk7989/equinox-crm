import './options'
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore'
import { onDocumentUpdated } from 'firebase-functions/v2/firestore'
import { defineSecret } from 'firebase-functions/params'
import { GraphError, graph } from './graphClient'
import { auditEntry, fromMinor, toMinor, writeAudit } from './metaChangeLib'
import { scrubToken } from './metaLib'

const META_PAGE_TOKEN = defineSecret('META_PAGE_TOKEN')

export type MetaChange = {
  id: string
  kind: 'budget' | 'status' | 'publish'
  level: string
  objectId: string
  objectName?: string
  field: 'status' | 'daily_budget' | 'lifetime_budget'
  // Budgets are rupees in the field's own unit; status is a Meta status string.
  before: number | string
  after: number | string
  money?: { dailyDelta: number; currency: string; text: string }
  requestedBy: string
  approvedBy?: string
  approvalId?: string
  currencyOffset?: number
  source?: 'approval' | 'auto-pause'
}

type Finish = { status: 'applied' | 'stale' | 'failed'; result: 'ok' | 'stale' | 'error'; error?: string; title: string }

function notify(db: Firestore, change: MetaChange, finish: Finish) {
  return db.doc(`notifications/meta-change-${change.id}-${finish.status}`).set({
    toEmail: change.requestedBy, kind: 'meta_change_applied', leadId: '', changeId: change.id, title: finish.title, at: new Date().toISOString(), read: false,
  })
}

const label = (change: MetaChange) => (change.objectName || change.objectId).slice(0, 200)

const FIELDS = ['status', 'daily_budget', 'lifetime_budget']
const LEVELS = ['campaign', 'adset', 'ad']
const positive = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0

// Returns the reason the change must not be sent to Meta, or '' when it is fine.
function validate(change: MetaChange): string {
  if (!FIELDS.includes(change.field)) return 'Invalid change: unknown field'
  if (!LEVELS.includes(change.level)) return 'Invalid change: unknown level'
  if (typeof change.objectId !== 'string' || !/^\d+$/.test(change.objectId)) return 'Invalid change: bad object id'
  if (change.currencyOffset !== undefined && !positive(change.currencyOffset)) return 'Invalid change: bad currency offset'
  if (change.field === 'status') return change.after === 'ACTIVE' || change.after === 'PAUSED' ? '' : 'Invalid change: status must be ACTIVE or PAUSED'
  const after = typeof change.after === 'string' && change.after.trim() !== '' ? Number(change.after) : change.after
  return positive(after) ? '' : 'Invalid change: budget must be a number above 0'
}

// Runs once per approved change: the claim transaction is the lock. One POST, never retried.
export async function applyMetaChange(db: Firestore, change: MetaChange, token: string, base?: string): Promise<'applied' | 'stale' | 'failed' | 'skipped'> {
  const ref = db.doc(`meta_changes/${change.id}`)
  const claimed = await db.runTransaction(async tx => {
    const snap = await tx.get(ref)
    if (!snap.exists || snap.data()?.status !== 'approved') return false
    tx.update(ref, { status: 'applying', updated: FieldValue.serverTimestamp() })
    return true
  })
  if (!claimed) return 'skipped'

  const finish = async (done: Finish): Promise<'applied' | 'stale' | 'failed'> => {
    await ref.update({ status: done.status, ...(done.error ? { error: done.error } : {}), updated: FieldValue.serverTimestamp() })
    // The status is already final: a failing audit or notification write must not change it.
    try {
      await writeAudit(db, auditEntry({
        by: change.approvedBy ?? change.requestedBy, role: 'approver', source: change.source ?? 'approval', action: `${change.kind}:${change.field}`, level: change.level,
        objectId: change.objectId, objectName: change.objectName, before: change.before, after: change.after, money: change.money,
        result: done.result, error: done.error, approvalId: change.approvalId, changeId: change.id,
      }))
    } catch (error) {
      console.error('metaChangeApply: audit write failed', change.id, scrubToken(error instanceof Error ? error.message : String(error), token))
    }
    try {
      // System requesters (auto-pause) are not real inboxes.
      if (!change.requestedBy.startsWith('system:')) await notify(db, change, done)
    } catch (error) {
      console.error('metaChangeApply: notification write failed', change.id, scrubToken(error instanceof Error ? error.message : String(error), token))
    }
    return done.status
  }
  const failed = (error: string): Finish => ({ status: 'failed', result: 'error', error, title: `Meta change for ${label(change)} failed: ${error}` })

  const invalid = validate(change)
  if (invalid) return finish(failed(invalid))

  const offset = change.currencyOffset ?? 100
  const isBudget = change.field !== 'status'
  let outcome: Finish
  let posted = false
  try {
    const live = await graph<Record<string, unknown>>(change.objectId, { token, base, query: { fields: change.field } })
    const liveValue = live[change.field]
    const missing = liveValue === null || liveValue === undefined || liveValue === ''
    const same = !missing && (isBudget
      ? Number(liveValue) === toMinor(Number(change.before), offset)
      : String(liveValue).toUpperCase() === String(change.before).toUpperCase())
    if (!same) {
      const shown = missing ? 'not set' : isBudget && Number.isFinite(Number(liveValue)) ? fromMinor(Number(liveValue), offset) : liveValue
      outcome = { status: 'stale', result: 'stale', error: `Changed on Meta since the request (now ${String(shown)})`, title: `Meta change for ${label(change)} not applied: it changed on Meta meanwhile` }
    } else {
      posted = true
      await graph(change.objectId, { method: 'POST', token, base, body: { [change.field]: isBudget ? String(toMinor(Number(change.after), offset)) : change.after } })
      outcome = { status: 'applied', result: 'ok', title: `Meta change applied to ${label(change)}` }
    }
  } catch (error) {
    const message = scrubToken(error instanceof Error ? error.message : 'Unknown error', token).slice(0, 300)
    // A POST that timed out or never got an HTTP answer may still have landed on Meta.
    const unknown = posted && error instanceof Error && (!(error instanceof GraphError) || error.status === 0)
    outcome = failed((unknown ? `Unknown result: check Ads Manager. ${message}` : message).slice(0, 300))
  }
  return finish(outcome)
}

export const metaChangeApply = onDocumentUpdated({ document: 'meta_changes/{id}', secrets: [META_PAGE_TOKEN], retry: false }, async event => {
  const before = event.data?.before.data()
  const after = event.data?.after.data()
  if (!before || !after || after.status !== 'approved' || before.status === 'approved') return
  await applyMetaChange(getFirestore(), { ...(after as Omit<MetaChange, 'id'>), id: event.params.id }, META_PAGE_TOKEN.value())
})
