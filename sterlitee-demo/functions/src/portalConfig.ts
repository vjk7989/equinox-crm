import './options'
import { isDeepStrictEqual } from 'node:util'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { onDocumentWritten } from 'firebase-functions/v2/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { loadPhase4Settings } from './crmDocuments'
import { requireActor } from './hr/auth'

const REF = 'portal_config/public'

// What the portal may know of the admin lists: ids and labels of active service categories, never SLA hours or escalation targets.
// Writes only when the content changed, so the trigger and the callable can both run any number of times.
export async function writePortalConfig(db: Firestore): Promise<{ changed: boolean }> {
  const { lists } = await loadPhase4Settings(db)
  const serviceCategories = lists.serviceCategories.filter(item => item.active).map(item => ({ id: item.id, label: item.label }))
  const existing = (await db.doc(REF).get()).data()
  if (existing && isDeepStrictEqual(existing.serviceCategories, serviceCategories)) return { changed: false }
  await db.doc(REF).set({ serviceCategories, updatedAt: new Date().toISOString() })
  return { changed: true }
}

export const portalConfigSync = onDocumentWritten('shared_documents/crm_settings', async () => {
  await writePortalConfig(getFirestore())
})

export const portalConfigRefresh = onCall({ timeoutSeconds: 60 }, async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  if (!actor.isAdmin) throw new HttpsError('permission-denied', 'Admin only')
  return writePortalConfig(db)
})
