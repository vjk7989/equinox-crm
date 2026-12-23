// Browsers cannot read a module's own settings, so the roles it lets in are copied to the CRM settings, where the menu reads
// them (src/auth/roles.ts, ROLE_LIST_PAGES). updatedAt moves so a tab holding the old settings cannot save over the list.
import type { Firestore, Transaction } from 'firebase-admin/firestore'

export const publishPageRoles = (tx: Transaction, db: Firestore, field: 'privacyRoles' | 'legalRoles' | 'purchaseRoles' | 'constructionRoles', roles: string[]) =>
  tx.set(db.doc('shared_documents/crm_settings'), { doc: { permissions: { [field]: roles } }, updatedAt: new Date().toISOString() }, { merge: true })
