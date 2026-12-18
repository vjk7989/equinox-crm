import './options'
import { getFirestore } from 'firebase-admin/firestore'
import { onDocumentWritten } from 'firebase-functions/v2/firestore'
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { DUE_WINDOW_MS, planAssignment, planDueTasks } from './crm/notifyLib'

const ALREADY_EXISTS = 6

export const notifyLeadAssigned = onDocumentWritten('crm_leads/{leadId}', async event => {
  const plan = planAssignment((event.data?.before.data() as Record<string, unknown> | undefined) ?? null, (event.data?.after.data() as Record<string, unknown> | undefined) ?? null, event.params.leadId, new Date(event.time))
  if (plan) await getFirestore().doc(`notifications/${plan.id}`).set(plan.data)
})

export const notifyTasksDue = onSchedule({ schedule: 'every 15 minutes', timeZone: 'Asia/Kolkata', retryCount: 0 }, async () => {
  const db = getFirestore()
  const now = new Date()
  // Stored starts may be local or UTC strings, so the day-wide prefilter is done in code; open tasks are few.
  const open = await db.collection('crm_tasks').where('status', '==', 'Open').get()
  const horizon = now.getTime() + DUE_WINDOW_MS
  const candidates = open.docs.map(row => ({ id: row.id, data: row.data() })).filter(row => Date.parse(String(row.data.start)) < horizon + 24 * 3_600_000)
  for (const note of planDueTasks(candidates, now)) {
    try {
      await db.doc(`notifications/${note.id}`).create(note.data)
    } catch (error) {
      if ((error as { code?: unknown }).code !== ALREADY_EXISTS) throw error
    }
  }
})
