import './options'
import { getFirestore } from 'firebase-admin/firestore'
import { onDocumentWritten } from 'firebase-functions/v2/firestore'
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { isArchivedLead } from './archived'
import { CLOSED_TASK_STATUSES, DUE_WINDOW_MS, planAssignment, planDueTasks } from './crm/notifyLib'

const ALREADY_EXISTS = 6

export const notifyLeadAssigned = onDocumentWritten('crm_leads/{leadId}', async event => {
  const after = (event.data?.after.data() as Record<string, unknown> | undefined) ?? null
  const plan = planAssignment((event.data?.before.data() as Record<string, unknown> | undefined) ?? null, after, event.params.leadId, new Date(event.time))
  // The event carries the name as it was. An erase since then means it is not to be written again.
  if (plan && (await getFirestore().doc(`crm_leads/${event.params.leadId}`).get()).data()?.eraseMark === after?.eraseMark) await getFirestore().doc(`notifications/${plan.id}`).set(plan.data)
})

export const notifyTasksDue = onSchedule({ schedule: 'every 15 minutes', timeZone: 'Asia/Kolkata', retryCount: 0 }, async () => {
  const db = getFirestore()
  const now = new Date()
  // Stored starts may be local or UTC strings, so the day-wide prefilter is done in code; open tasks are few.
  const open = await db.collection('crm_tasks').where('status', 'not-in', CLOSED_TASK_STATUSES).get()
  const horizon = now.getTime() + DUE_WINDOW_MS
  const due = open.docs.map(row => ({ id: row.id, data: row.data() })).filter(row => Date.parse(String(row.data.start)) < horizon + 24 * 3_600_000)
  // Tasks of archived leads stay open (a restored lead gets them back) but raise no reminder.
  const leadIds = [...new Set(due.map(row => row.data.leadId).filter((id): id is string => typeof id === 'string' && id !== ''))]
  const leads = leadIds.length ? await db.getAll(...leadIds.map(id => db.doc(`crm_leads/${id}`))) : []
  const archived = new Set(leadIds.filter((_, index) => isArchivedLead(leads[index].data())))
  const candidates = due.filter(row => !archived.has(String(row.data.leadId)))
  for (const note of planDueTasks(candidates, now)) {
    try {
      await db.doc(`notifications/${note.id}`).create(note.data)
    } catch (error) {
      if ((error as { code?: unknown }).code !== ALREADY_EXISTS) throw error
    }
  }
})
