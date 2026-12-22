// Recurring tasks. Each date's instance has the id rec-{definition}-{date}, so running twice adds nothing.
// Editing a definition never rewrites tasks already made.
import '../options'
import { getFirestore, FieldValue, type Firestore } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { isArchivedLead } from '../archived'
import { sanitizeLists } from '../crm/listsLib'
import { emailsWithRole } from '../crm/notifyLib'
import { istToday } from '../crm/receiptLib'
import { requireActor } from '../hr/auth'
import { crmSettingsDoc, goneEmails, mayManageTasks, teamOnly } from './access'
import { createTask } from './create'
import { addDays, occurrences, parseRecurrence, type Recurrence } from './recurrenceLib'

type Row = Record<string, unknown>
type Stored = Recurrence & { lastDate: string; version: number; createdBy: string }

const nameOf = (access: unknown, email: string): string => {
  const users = (access as { doc?: { users?: Row[] } } | undefined)?.doc?.users ?? []
  return String(users.find(user => String(user.email ?? '').toLowerCase() === email)?.name ?? '') || email
}

async function requireManager(db: Firestore, request: Parameters<typeof requireActor>[1]) {
  const actor = await requireActor(db, request)
  const doc = await crmSettingsDoc(db)
  if (!mayManageTasks(actor, doc)) throw new HttpsError('permission-denied', 'Your role cannot manage recurring tasks')
  // A team-only manager sees and edits their own definitions.
  return { actor, doc, ownOnly: teamOnly(actor, doc) }
}

// Request: the definition, with { id, version } to change one. paused stops and resumes it.
export const taskRecurrenceSave = onCall(async request => {
  const db = getFirestore()
  const { actor, doc, ownOnly } = await requireManager(db, request)
  const data = (request.data ?? {}) as Row
  const parsed = parseRecurrence(data)
  if (!parsed.ok) throw new HttpsError('invalid-argument', parsed.error)
  const value = parsed.value
  const lists = sanitizeLists(doc.lists)
  for (const [id, list, label] of [[value.kind, lists.taskKinds, 'Task type'], [value.priority, lists.taskPriorities, 'Priority']] as const) {
    if (!list.some(item => item.id === id)) throw new HttpsError('invalid-argument', `${label} is not on the list`)
  }
  if (value.leadId && !(await db.doc(`crm_leads/${value.leadId}`).get()).exists) throw new HttpsError('not-found', 'Lead not found')
  const id = data.id === undefined ? '' : String(data.id)
  if (id.includes('/')) throw new HttpsError('invalid-argument', 'Recurring task is not valid')
  const ref = id ? db.doc(`task_recurrences/${id}`) : db.collection('task_recurrences').doc()
  const yesterday = addDays(istToday(), -1)
  await db.runTransaction(async tx => {
    const before = (await tx.get(ref)).data() as Stored | undefined
    if (id && (!before || (ownOnly && before.createdBy !== actor.email))) throw new HttpsError('not-found', 'Recurring task not found')
    if (before && before.version !== data.version) throw new HttpsError('aborted', 'Someone else changed this. Reload and try again.')
    // Nothing is made for dates before it was created, or for the days it was paused.
    const lastDate = !before ? yesterday : before.paused && !value.paused && before.lastDate < yesterday ? yesterday : before.lastDate
    tx.set(ref, { ...value, lastDate, version: (before?.version ?? 0) + 1, createdBy: before?.createdBy ?? actor.email, updatedBy: actor.email, updated: FieldValue.serverTimestamp() })
  })
  return { id: ref.id }
})

export const taskRecurrenceList = onCall(async request => {
  const db = getFirestore()
  const { actor, ownOnly } = await requireManager(db, request)
  const found = await db.collection('task_recurrences').get()
  return { recurrences: found.docs.map(doc => ({ ...(doc.data() as Stored), id: doc.id, updated: undefined })).filter(row => !ownOnly || row.createdBy === actor.email) }
})

// Makes what is due for one definition, in one transaction so a pause or an edit cannot slip between.
async function generate(db: Firestore, id: string, today: string, access: unknown, gone: Set<string>): Promise<number> {
  return db.runTransaction(async tx => {
    const ref = db.doc(`task_recurrences/${id}`)
    const definition = (await tx.get(ref)).data() as Stored | undefined
    if (!definition || definition.paused || definition.lastDate >= today) return 0
    const lead = definition.leadId ? (await tx.get(db.doc(`crm_leads/${definition.leadId}`))).data() : undefined
    const dates = definition.leadId && (!lead || isArchivedLead(lead)) ? [] : occurrences(definition, definition.lastDate, today)
    const taken = await Promise.all(dates.map(async date => (await tx.get(db.doc(`crm_tasks/rec-${id}-${date}`))).exists))
    // Someone who has left is skipped; when nobody is left the admins get it, so it is not lost.
    const staying = definition.people.filter(email => !gone.has(email))
    const people = staying.length ? staying : emailsWithRole(access, 'admin').filter(email => !gone.has(email))
    let made = 0
    if (people.length) {
      dates.forEach((date, index) => {
        if (taken[index]) return
        made += 1
        createTask(tx, db, `rec-${id}-${date}`, {
          title: definition.title, notes: definition.notes, kind: definition.kind, priority: definition.priority, departmentId: definition.departmentId, projectId: definition.projectId,
          due: new Date(`${date}T${definition.time}:00+05:30`), people, name: nameOf(access, people[0]), recurrenceId: id,
          ...(definition.leadId ? { leadId: definition.leadId, lead: String(lead?.name ?? '') } : {}), ...(definition.approvalRequired ? { approvalRequired: true } : {}),
        })
      })
      tx.update(ref, { lastDate: today })
    }
    return made
  })
}

export async function runRecurrences(db: Firestore, now = new Date()): Promise<number> {
  const today = istToday(now.getTime())
  const [definitions, access, gone] = await Promise.all([db.collection('task_recurrences').get(), db.doc('shared_documents/access').get(), goneEmails(db)])
  let made = 0
  for (const definition of definitions.docs) {
    // One broken definition must not stop the others.
    try {
      made += await generate(db, definition.id, today, access.data(), gone)
    } catch (error) {
      console.error('recurring task failed', definition.id, error)
    }
  }
  return made
}

export const taskRecurrenceRun = onSchedule({ schedule: 'every 60 minutes', timeZone: 'Asia/Kolkata', retryCount: 0 }, async () => {
  await runRecurrences(getFirestore())
})
