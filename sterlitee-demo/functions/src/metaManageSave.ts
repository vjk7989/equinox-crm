import './options'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { requireActor, type Actor } from './hr/auth'
import { mayRunAdSync } from './metaAdsLib'
import { auditEntry, writeAudit } from './metaChangeLib'
import { sanitizeMetaManage } from './metaManageDefaults'

const SETTINGS_DOC = 'shared_documents/crm_settings'
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

// The settings doc is admin-write in the rules, so marketing users save forms and campaign defaults here.
// Guardrails and alerts only come from an admin; for anyone else the stored values stay.
export async function runMetaManageSave(db: Firestore, actor: Actor, data: Record<string, unknown>) {
  const doc = (await db.doc(SETTINGS_DOC).get()).data()?.doc as { metaManage?: unknown } | undefined
  const stored = isRecord(doc?.metaManage) ? doc.metaManage : {}
  const sections = actor.isAdmin ? (['forms', 'campaign', 'guardrails', 'alerts'] as const) : (['forms', 'campaign'] as const)
  const sent = sections.filter(section => isRecord(data[section]))
  if (!sent.length) throw new HttpsError('invalid-argument', 'Nothing to save')
  const merged: Record<string, unknown> = { ...stored }
  for (const section of sent) merged[section] = data[section]

  const before = sanitizeMetaManage(stored) as Record<string, unknown>
  const after = sanitizeMetaManage(merged) as Record<string, unknown>
  const changed = Object.keys(after).filter(key => JSON.stringify(after[key]) !== JSON.stringify(before[key]))
  if (!changed.length) return { saved: true, changed }

  // Only the changed sections are written, so two saves of different sections cannot undo each other. A first save writes everything.
  const written = Object.keys(stored).length ? changed : Object.keys(after)
  await db.doc(SETTINGS_DOC).set({ doc: { metaManage: Object.fromEntries(written.map(key => [key, after[key]])) } }, { merge: true })
  await writeAudit(db, auditEntry({
    by: actor.email, role: actor.role, source: 'user', action: 'settings', level: 'settings', objectName: 'metaManage',
    before: Object.fromEntries(changed.map(key => [key, before[key]])), after: Object.fromEntries(changed.map(key => [key, after[key]])), result: 'ok',
  }))
  return { saved: true, changed }
}

// Request: { forms?, campaign?, guardrails?, alerts? } (the last two are honoured for admins only).
export const metaManageSave = onCall({ timeoutSeconds: 60 }, async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const permissions = ((await db.doc(SETTINGS_DOC).get()).data()?.doc as { permissions?: unknown } | undefined)?.permissions
  if (!mayRunAdSync(actor.role, permissions)) throw new HttpsError('permission-denied', 'Not permitted')
  return runMetaManageSave(db, actor, isRecord(request.data) ? request.data : {})
})
