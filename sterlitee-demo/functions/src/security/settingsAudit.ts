import '../options'
import { getAuth } from 'firebase-admin/auth'
import { getFirestore } from 'firebase-admin/firestore'
import { onDocumentWrittenWithAuthContext } from 'firebase-functions/v2/firestore'
import { AUDITED_DOCS, MAX_ROWS, settingsChanges } from './settingsAuditLib'

// Who made the write, from the trigger's auth context only. Writes by server code are 'system'.
async function writer(authType: string, authId: string | undefined): Promise<string> {
  if (authType === 'service_account' || authType === 'system' || authId?.endsWith('.gserviceaccount.com')) return 'system'
  if (!authId) return authType
  if (authId.includes('@')) return authId.toLowerCase()
  try {
    return (await getAuth().getUser(authId)).email?.toLowerCase() ?? authId
  } catch {
    return authId
  }
}

// A write the database still refuses after this long is given up rather than retried.
export const MAX_RETRY_MS = 3_600_000

// Retried on failure; the row ids come from the event, so a redelivery overwrites its own rows.
export const settingsAudit = onDocumentWrittenWithAuthContext({ document: 'shared_documents/{id}', retry: true }, async event => {
  const id = event.params.id
  if (!AUDITED_DOCS.includes(id)) return
  let changes
  try {
    changes = settingsChanges(event.data?.before.data()?.doc, event.data?.after.data()?.doc)
  } catch (error) {
    // The same input would fail the same way every time.
    console.error('settings audit dropped', event.id, id, error)
    return
  }
  if (!changes.length) return
  const db = getFirestore()
  const by = await writer(event.authType, event.authId)
  const rows: Record<string, unknown>[] = changes.slice(0, MAX_ROWS)
  if (changes.length > MAX_ROWS) rows.push({ path: '(capped)', before: null, after: null, skipped: changes.length - MAX_ROWS })
  const batch = db.batch()
  rows.forEach((row, index) => batch.set(db.doc(`settings_audit/${event.id.replace(/\//g, '_')}-${index}`), { doc: id, ...row, by, at: event.time }))
  try {
    await batch.commit()
  } catch (error) {
    // Database errors carry a numeric status code.
    if (typeof (error as { code?: unknown }).code !== 'number' || !(Date.now() - Date.parse(event.time) > MAX_RETRY_MS)) throw error
    console.error('settings audit dropped', event.id, id, error)
  }
})
