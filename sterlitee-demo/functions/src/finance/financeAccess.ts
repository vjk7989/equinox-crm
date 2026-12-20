import type { Firestore } from 'firebase-admin/firestore'
import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https'
import { sanitizeEntities, sanitizeProjectMeta, type Entity, type ProjectMeta } from '../crm/entityLib'
import { mayFinance, sanitizeFinance, type FinanceRoleKey, type FinanceSettings } from '../crm/financeSettingsLib'
import { sanitizeLists, type Lists } from '../crm/listsLib'
import { requireActor, type Actor } from '../hr/auth'

export type FinanceContext = { finance: FinanceSettings; entities: Entity[]; projectMeta: Record<string, ProjectMeta>; lists: Lists }

const settingsDoc = async (db: Firestore): Promise<Record<string, unknown> | undefined> => (await db.doc('shared_documents/crm_settings').get()).data()?.doc as Record<string, unknown> | undefined

// Finance settings (taxes, roles, budget policy) from the one admin-editable settings document.
export async function loadFinance(db: Firestore): Promise<FinanceSettings> {
  return sanitizeFinance((await settingsDoc(db))?.finance)
}

// Finance plus what a finance record needs to be tagged: companies, projects and the admin lists.
export async function loadFinanceContext(db: Firestore): Promise<FinanceContext> {
  const doc = await settingsDoc(db)
  const entities = sanitizeEntities(doc?.entities)
  return { finance: sanitizeFinance(doc?.finance), entities, projectMeta: sanitizeProjectMeta(doc?.projectMeta, entities), lists: sanitizeLists(doc?.lists) }
}

// permissions.financeRoles is the outer gate (the security rules use it too); admin is always in it.
export async function loadFinanceRoles(db: Firestore): Promise<string[]> {
  const stored = ((await settingsDoc(db))?.permissions as Record<string, unknown> | undefined)?.financeRoles
  const roles = Array.isArray(stored) ? stored.filter((role): role is string => typeof role === 'string') : ['accounts']
  return ['admin', ...roles]
}

// Signed-in staff whose role is a finance role and may do `key` (admin always may).
export async function requireFinance(db: Firestore, request: CallableRequest<unknown>, key: FinanceRoleKey, finance?: FinanceSettings): Promise<{ actor: Actor; finance: FinanceSettings }> {
  const actor = await requireActor(db, request)
  if (actor.role !== 'admin' && !(await loadFinanceRoles(db)).includes(actor.role)) throw new HttpsError('permission-denied', 'Not permitted')
  const settings = finance ?? (await loadFinance(db))
  if (!mayFinance(actor.role, key, settings)) throw new HttpsError('permission-denied', 'Not permitted')
  return { actor, finance: settings }
}
