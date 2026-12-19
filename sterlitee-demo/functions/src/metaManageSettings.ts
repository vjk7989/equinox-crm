import type { Firestore } from 'firebase-admin/firestore'
import { sanitizeMetaManage, type MetaManageSettings } from './metaManageDefaults'

// The browser imports metaManageDefaults; this file is the server side (it reads Firestore).
export * from './metaManageDefaults'

export async function loadMetaManage(db: Firestore): Promise<MetaManageSettings> {
  try {
    const doc = (await db.doc('shared_documents/crm_settings').get()).data()?.doc as { metaManage?: unknown } | undefined
    return sanitizeMetaManage(doc?.metaManage)
  } catch (error) {
    console.warn('metaManage: could not read CRM settings, using defaults', error)
    return sanitizeMetaManage(undefined)
  }
}
