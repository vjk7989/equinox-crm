// The admin's escalation steps for overdue tasks, run by the escalation job after the follow-up escalation.
// Nobody is told about one task twice: task_escalations/{taskId} keeps the steps taken and who was told.
import type { Firestore } from 'firebase-admin/firestore'
import { isArchivedLead } from '../archived'
import { CLOSED_TASK_STATUSES, emailsWithRole, sanitizeEscalation, startMs, teamLeadEmail, type Employee } from '../crm/notifyLib'
import { crmSettingsDoc, goneEmails } from './access'
import { sanitizeTaskSettings, type EscalationStep } from './taskSettingsLib'

type Row = Record<string, unknown>
const HOUR_MS = 3_600_000
// Tasks older than the last step by more than this are left alone, so switching steps on does not flood.
const WINDOW_MS = 14 * 24 * HOUR_MS
const stepKey = (step: EscalationStep) => `${step.afterHours}:${step.role || step.level}`

// Who a step tells. A manager who has left, or is missing, is replaced by the fallback role, then the admins.
export function stepRecipients(step: EscalationStep, owner: string, employees: Employee[], access: unknown, gone: ReadonlySet<string>, fallbackRole: string): string[] {
  const holders = (role: string) => emailsWithRole(access, role).filter(email => !gone.has(email) && email !== owner)
  let found: string[] = []
  if (step.role) found = holders(step.role)
  else {
    let person = owner
    for (let level = 0; level < step.level && person; level += 1) person = teamLeadEmail(person, employees, gone)
    if (person && person !== owner) found = [person]
  }
  if (!found.length) found = holders(fallbackRole)
  return found.length ? found : holders('admin')
}

export async function runLadder(db: Firestore, now = new Date()): Promise<void> {
  const doc = await crmSettingsDoc(db)
  const { escalationSteps: steps } = sanitizeTaskSettings(doc.tasks)
  if (!steps.length) return
  const { fallbackRole } = sanitizeEscalation(doc.escalation)
  const oldest = now.getTime() - steps[steps.length - 1].afterHours * HOUR_MS - WINDOW_MS
  const open = await db.collection('crm_tasks').where('status', 'not-in', CLOSED_TASK_STATUSES).get()
  const late = open.docs.map(row => ({ id: row.id, data: row.data() as Row })).filter(({ data }) => {
    const start = startMs(data.start)
    return data.archived !== true && start >= oldest && start < now.getTime() - steps[0].afterHours * HOUR_MS
  })
  if (!late.length) return
  const [access, people, gone] = await Promise.all([db.doc('shared_documents/access').get(), db.collection('hr_employees').get(), goneEmails(db)])
  const employees = people.docs.map(item => ({ id: item.id, ...item.data() })) as unknown as Employee[]
  for (const { id, data } of late) {
    // One bad record must not stop the tasks after it.
    try {
      const leadId = String(data.leadId ?? '')
      if (leadId) {
        const lead = (await db.doc(`crm_leads/${leadId}`).get()).data()
        if (!lead || isArchivedLead(lead)) continue
      }
      const owner = String(data.execEmail ?? '').toLowerCase()
      const hoursLate = Math.floor((now.getTime() - startMs(data.start)) / HOUR_MS)
      await db.runTransaction(async tx => {
        const gate = db.doc(`task_escalations/${id}`)
        const stored = (await tx.get(gate)).data()
        const done = (stored?.done ?? []) as string[]
        const due = steps.filter(step => startMs(data.start) < now.getTime() - step.afterHours * HOUR_MS && !done.includes(stepKey(step)))
        if (!due.length) return
        // Those the follow-up escalation has already told.
        const followUp = (await tx.get(db.doc(`lead_activities/esc-${id}`))).data()
        const told = new Set([...((stored?.to ?? []) as string[]), ...(((followUp?.meta as Row | undefined)?.to ?? []) as string[])])
        const to = [...new Set(due.flatMap(step => stepRecipients(step, owner, employees, access.data(), gone, fallbackRole)))].filter(email => !told.has(email))
        const title = `Overdue ${hoursLate}h: ${String(data.title ?? '') || 'Task'}${data.exec ? ` (${String(data.exec)})` : ''}`
        for (const toEmail of to) tx.set(db.doc(`notifications/${id}-esc-${toEmail}`), { toEmail, kind: 'followup_escalated', leadId, title, at: now.toISOString(), read: false })
        tx.set(gate, { done: [...done, ...due.map(stepKey)], to: [...((stored?.to ?? []) as string[]), ...to], at: now.toISOString() })
      })
    } catch (error) {
      console.error('task escalation failed', id, error)
    }
  }
}
