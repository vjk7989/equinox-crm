// Who may do what to a task, and who must no longer be given one.
import type { Firestore } from 'firebase-admin/firestore'
import { inactiveEmails } from '../crm/notifyLib'
import type { Actor } from '../hr/auth'
import { securitySettings } from '../security/securitySettingsLib'
import { sanitizeTaskSettings } from './taskSettingsLib'

type Row = Record<string, unknown>

export const crmSettingsDoc = async (db: Firestore): Promise<Row> => ((await db.doc('shared_documents/crm_settings').get()).data()?.doc ?? {}) as Row

export const mayManageTasks = (actor: Actor, doc: Row): boolean => actor.isAdmin || sanitizeTaskSettings(doc.tasks).manageRoles.includes(actor.role)

export const teamOnly = (actor: Actor, doc: Row): boolean => !actor.isAdmin && securitySettings(doc.security).teamOnlyRoles.includes(actor.role)

// A team-only manager manages only the rows their team scope shows them.
export const mayManageTask = (actor: Actor, doc: Row, task: Row): boolean =>
  mayManageTasks(actor, doc) && (!teamOnly(actor, doc) || ((task.visibleTo ?? []) as string[]).includes(actor.email))

// Closed or deactivated sign-ins, and people HR records as exited.
export async function goneEmails(db: Firestore): Promise<Set<string>> {
  const [access, employees] = await Promise.all([db.doc('shared_documents/access').get(), db.collection('hr_employees').get()])
  const gone = inactiveEmails(access.data())
  for (const person of employees.docs) if (person.data().status === 'exited') gone.add(String(person.data().email ?? '').toLowerCase())
  return gone
}
