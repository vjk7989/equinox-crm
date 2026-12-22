import './options'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { isArchivedLead } from './archived'
import { CLOSED_TASK_STATUSES, emailsWithRole, inactiveEmails, planEscalations, sanitizeEscalation, teamLeadEmail } from './crm/notifyLib'
import { runLadder } from './tasks/ladder'

const ALREADY_EXISTS = 6
const AUTHOR = 'system:escalation'

const isExists = (error: unknown) => (error as { code?: unknown }).code === ALREADY_EXISTS

// A follow-up overdue past the admin's limit tells the owner's team lead once (else the fallback role) and leaves a history entry.
async function escalateFollowUps(db: Firestore, now: Date): Promise<void> {
  const settingsDoc = (await db.doc('shared_documents/crm_settings').get()).data() as { doc?: { escalation?: unknown } } | undefined
  const settings = sanitizeEscalation(settingsDoc?.doc?.escalation)
  if (!settings.enabled) return
  const open = await db.collection('crm_tasks').where('status', 'not-in', CLOSED_TASK_STATUSES).get()
  const [access, employees] = await Promise.all([db.doc('shared_documents/access').get(), db.collection('hr_employees').get()])
  const staff = employees.docs.map(item => ({ id: item.id, ...item.data() }))
  const inactive = inactiveEmails(access.data())
  const fallback = emailsWithRole(access.data(), settings.fallbackRole)
  const late = planEscalations(open.docs.map(row => ({ id: row.id, data: row.data() })), now, settings, owner => {
    const lead = owner ? teamLeadEmail(owner, staff, inactive) : ''
    return lead ? [lead] : fallback
  })
  if (!late.length) return
  // A lead id with a slash is not a document path, and would fail the read for every task.
  const leadIds = [...new Set(late.map(item => item.leadId))].filter(id => !id.includes('/'))
  const [leads, gates, ladder] = await Promise.all([
    leadIds.length ? db.getAll(...leadIds.map(id => db.doc(`crm_leads/${id}`))) : [],
    db.getAll(...late.map(item => db.doc(`lead_activities/${item.gateId}`))),
    db.getAll(...late.map(item => db.doc(`task_escalations/${item.taskId}`))),
  ])
  const archived = new Set(leadIds.filter((_, index) => !leads[index].exists || isArchivedLead(leads[index].data())))
  for (const [index, item] of late.entries()) {
    if (gates[index].exists || archived.has(item.leadId)) continue
    if (item.leadId.includes('/')) {
      console.error('follow-up escalation skipped a task with a bad lead id', item.taskId)
      continue
    }
    // Those the task's escalation steps have already told are not told again.
    const told = new Set((ladder[index].data()?.to ?? []) as string[])
    const recipients = item.recipients.filter(email => !told.has(email))
    if (!recipients.length) continue
    try {
      await db.doc(`lead_activities/${item.gateId}`).create({
        lead_id: item.leadId, at: now.toISOString(), kind: 'system', author_email: AUTHOR, author_name: 'System',
        body: `Follow-up overdue by ${item.hoursLate}h; escalated to ${recipients.join(', ')}`, meta: { escalation: true, taskId: item.taskId, to: recipients }, edited_at: null,
      })
    } catch (error) {
      if (isExists(error)) continue
      throw error
    }
    for (const note of item.notes.filter(entry => !told.has(entry.data.toEmail))) {
      try {
        await db.doc(`notifications/${note.id}`).create(note.data)
      } catch (error) {
        if (!isExists(error)) throw error
      }
    }
  }
}

export const escalateOverdueFollowUps = onSchedule({ schedule: 'every 15 minutes', timeZone: 'Asia/Kolkata', retryCount: 0 }, async () => {
  const db = getFirestore()
  const now = new Date()
  await escalateFollowUps(db, now)
  // After the follow-ups, so the steps can see who those already told.
  await runLadder(db, now)
})
