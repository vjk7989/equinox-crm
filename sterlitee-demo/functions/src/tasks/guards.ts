// Dependencies and approval-to-close. Both are set and enforced by the server: a task with either is closed by taskClose only.
import '../options'
import { getFirestore, FieldValue, type Firestore, type Transaction } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { registerApproval } from '../approvalRegistry'
import { submitServerApproval } from '../crmApprovals'
import { requireActor } from '../hr/auth'
import { crmSettingsDoc, mayManageTask } from './access'

type Row = Record<string, unknown>
export const TASK_CLOSE_APPROVAL = 'task-close'
const MAX_DEPENDENCIES = 20
const MAX_WALK = 200

const idOf = (value: unknown): string => {
  if (typeof value !== 'string' || !value || value.includes('/')) throw new HttpsError('invalid-argument', 'Task is not valid')
  return value
}
const dependenciesOf = (task: Row | undefined): string[] => (Array.isArray(task?.dependsOn) ? task.dependsOn as string[] : [])
export const closed = (task: Row) => task.status === 'Cancelled' || task.archived === true

// Only an unfinished task blocks: one that is Done, cancelled, archived or deleted does not, so nothing waits for ever.
export async function blockers(tx: Transaction, db: Firestore, task: Row): Promise<string[]> {
  const found = await Promise.all(dependenciesOf(task).map(async id => (await tx.get(db.doc(`crm_tasks/${id}`))).data()))
  return found.filter((other): other is Row => !!other && !closed(other) && other.status !== 'Done').map(other => String(other.title ?? 'a task'))
}

export const refuseBlocked = (waiting: string[]) => {
  if (waiting.length) throw new HttpsError('failed-precondition', `Finish these first: ${waiting.join(', ')}`)
}

registerApproval(TASK_CLOSE_APPROVAL, [{ upTo: null, steps: [{ kind: 'role', role: 'manager' }] }], {
  collection: 'crm_tasks', serverOnly: true, noReduce: true,
  // The task page shows it is waiting. taskHistory clears the mark when the task is closed or reopened some other way.
  submit: (tx, task) => { tx.update(task, { closePending: true }) },
  reject: async (tx, db, approval) => {
    const ref = db.doc(`crm_tasks/${approval.subjectId}`)
    if ((await tx.get(ref)).exists) tx.update(ref, { closePending: false })
  },
  approve: async (tx, db, approval, by, approvalId) => {
    const ref = db.doc(`crm_tasks/${approval.subjectId}`)
    const task = (await tx.get(ref)).data()
    if (!task || closed(task)) {
      if (task) tx.update(ref, { closePending: false })
      return 'The task was cancelled or removed, so nothing was closed'
    }
    if (task.status === 'Done') {
      tx.update(ref, { closePending: false })
      return
    }
    refuseBlocked(await blockers(tx, db, task))
    tx.update(ref, { status: 'Done', closePending: false, approvalId, closedBy: approval.requestedBy, updatedBy: by, updatedAt: FieldValue.serverTimestamp() })
  },
})

// Request: { id }. Closes the task, or asks for approval when it needs it. For its assignee, team, or a task manager.
export const taskClose = onCall(async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const id = idOf((request.data as Row | null)?.id)
  const doc = await crmSettingsDoc(db)
  const outcome = await db.runTransaction(async tx => {
    const ref = db.doc(`crm_tasks/${id}`)
    const task = (await tx.get(ref)).data()
    const mine = !!task && (task.execEmail === actor.email || ((task.teamEmails ?? []) as string[]).includes(actor.email))
    if (!task || (!mine && !mayManageTask(actor, doc, task))) throw new HttpsError('permission-denied', 'This task is not yours')
    if (task.status === 'Done') return { status: 'done' as const }
    if (closed(task)) throw new HttpsError('failed-precondition', 'This task is cancelled or archived')
    refuseBlocked(await blockers(tx, db, task))
    if (task.approvalRequired === true) return { status: 'pending-approval' as const, title: String(task.title ?? id) }
    tx.update(ref, { status: 'Done', closedBy: actor.email, updatedBy: actor.email, updatedAt: FieldValue.serverTimestamp() })
    return { status: 'done' as const }
  })
  if (outcome.status === 'done') return outcome
  // A second request while one is open returns the open one.
  const approval = await submitServerApproval(db, { type: TASK_CLOSE_APPROVAL, subjectId: id, amount: 0, requestedBy: actor.email, summary: `Close task: ${outcome.title}` })
  return { status: outcome.status, approvalId: approval.id }
})

// Request: { id, dependsOn?, approvalRequired? }. For admins and the task manager roles.
export const taskGuardsSave = onCall(async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const data = (request.data ?? {}) as Row
  const id = idOf(data.id)
  const dependsOn = data.dependsOn === undefined ? undefined : Array.isArray(data.dependsOn) ? [...new Set(data.dependsOn.map(idOf))] : null
  if (dependsOn === null || (dependsOn && dependsOn.length > MAX_DEPENDENCIES)) throw new HttpsError('invalid-argument', `Choose at most ${MAX_DEPENDENCIES} tasks to wait for`)
  const approvalRequired = data.approvalRequired
  if (approvalRequired !== undefined && typeof approvalRequired !== 'boolean') throw new HttpsError('invalid-argument', 'approvalRequired must be true or false')
  const doc = await crmSettingsDoc(db)
  await db.runTransaction(async tx => {
    const ref = db.doc(`crm_tasks/${id}`)
    const task = (await tx.get(ref)).data()
    if (!task || !mayManageTask(actor, doc, task)) throw new HttpsError('permission-denied', 'You cannot change this task')
    if (task.status === 'Done' || closed(task)) throw new HttpsError('failed-precondition', 'This task is already closed')
    // A workflow step has its own steps and approvals.
    if (task.workflowRunId) throw new HttpsError('failed-precondition', 'This task belongs to a workflow')
    // Walk what the new dependencies wait for; reaching this task would be a circle. Reading them in the transaction stops two saves making one.
    const queue = [...(dependsOn ?? [])]
    const seen = new Set<string>()
    for (let index = 0; index < queue.length; index += 1) {
      const next = queue[index]
      if (next === id) throw new HttpsError('failed-precondition', 'That would make the tasks wait on each other')
      if (seen.has(next)) continue
      if (seen.size >= MAX_WALK) throw new HttpsError('failed-precondition', 'That chain of tasks is too long')
      seen.add(next)
      const other = (await tx.get(db.doc(`crm_tasks/${next}`))).data()
      if (!other && index < dependsOn!.length) throw new HttpsError('not-found', 'A task to wait for was not found')
      queue.push(...dependenciesOf(other))
    }
    tx.update(ref, { ...(dependsOn ? { dependsOn } : {}), ...(approvalRequired === undefined ? {} : { approvalRequired }), updatedBy: actor.email, updatedAt: FieldValue.serverTimestamp() })
  })
  return { id }
})
