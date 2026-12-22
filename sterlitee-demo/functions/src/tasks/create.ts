// The one server function that makes a task. Write-only, so it joins the caller's transaction after its reads.
import { FieldValue, type Firestore, type Transaction } from 'firebase-admin/firestore'

const DURATION_MS = 30 * 60_000

export type NewTask = {
  title: string
  due: Date
  end?: Date
  // The first is who it is assigned to; all of them are kept as teamEmails.
  people: string[]
  // The assignee's display name.
  name: string
  kind?: string
  notes?: string
  leadId?: string
  lead?: string
  departmentId?: string
  projectId?: string
  priority?: string
  dependsOn?: string[]
  recurrenceId?: string
  approvalId?: string
  approvalRequired?: boolean
  workflowRunId?: string
  workflowStep?: number
}

// The id is the caller's: derive it from what caused the task, so a retry writes the same record.
export function createTask(tx: Transaction, db: Firestore, id: string, task: NewTask): void {
  const { due, end, people, name, kind, ...rest } = task
  const emails = [...new Set(people.map(email => email.trim().toLowerCase()).filter(Boolean))]
  if (!emails.length) throw new Error('A task needs someone to do it')
  tx.set(db.doc(`crm_tasks/${id}`), {
    ...Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined)),
    kind: kind ?? 'task', exec: name, execEmail: emails[0], teamEmails: emails, status: 'Open',
    start: due.toISOString(), end: (end ?? new Date(due.getTime() + DURATION_MS)).toISOString(), created: FieldValue.serverTimestamp(),
  })
}
