import '../options'
import { createHash } from 'node:crypto'
import { FieldValue, getFirestore, type Firestore, type Transaction } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { onDocumentUpdated } from 'firebase-functions/v2/firestore'
import { requireActor, type Actor } from '../hr/auth'
import { registerApproval } from '../approvalRegistry'
import { emailsWithRole, inactiveEmails } from '../crm/notifyLib'
import { createTask } from './create'
import { blockers, closed, refuseBlocked } from './guards'
import { sanitizeLists } from '../crm/listsLib'
import { crmSettingsDoc } from './access'
import { nextStep, parseDefinition, type Definition, type StartValues, type Step } from './workflowLib'

export const WORKFLOW_APPROVAL = 'workflow-step'
const DAY_MS = 86_400_000
const MAX_RETRY_MS = 3_600_000
const MAX_LISTED = 200

type Row = Record<string, unknown>
type RunStep = Step & { status: 'waiting' | 'open' | 'done' | 'skipped' | 'rejected'; people?: string[]; taskId?: string; approvalId?: string; doneBy?: string; doneAt?: string; note?: string }
// steps are copied from the definition at start, so a later edit never changes a running item.
type Run = { workflowId: string; workflowVersion: number; name: string; title: string; values: StartValues; steps: RunStep[]; index: number; status: 'running' | 'attention' | 'done' | 'cancelled' | 'rejected'; startedBy: string; people: string[] }

const sha = (value: string) => createHash('sha1').update(value).digest('hex').slice(0, 12)
const text = (value: unknown, max = 200) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const idOf = (value: unknown, label: string): string => {
  const id = text(value)
  if (!id || id.includes('/')) throw new HttpsError('invalid-argument', `${label} is not valid`)
  return id
}
const requireAdmin = (actor: Actor) => { if (!actor.isAdmin) throw new HttpsError('permission-denied', 'Admins only') }
const versionCheck = (stored: Row, version: unknown) => {
  if (stored.version !== version) throw new HttpsError('aborted', 'Someone else changed this workflow. Reload and try again.')
}
const accessDoc = async (tx: Transaction, db: Firestore): Promise<unknown> => (await tx.get(db.doc('shared_documents/access'))).data()

// The people a task goes to: the person, or everyone holding the role; admins when that leaves nobody.
function peopleFor(step: Step, access: unknown, startedBy: string): string[] {
  const inactive = inactiveEmails(access)
  const named = step.who.kind === 'person' ? [step.who.email].filter(email => !inactive.has(email)) : emailsWithRole(access, step.who.role)
  const found = named.length ? named : emailsWithRole(access, 'admin')
  return found.length ? [...found].sort() : [startedBy]
}

const nameOf = (access: unknown, email: string): string => {
  const users = (access as { doc?: { users?: Row[] } } | undefined)?.doc?.users ?? []
  return text(users.find(user => text(user.email).toLowerCase() === email)?.name) || email
}

const notify = (tx: Transaction, db: Firestore, key: string, people: string[], data: Row) => {
  for (const toEmail of people) tx.set(db.doc(`notifications/${key}-${sha(toEmail)}`), { leadId: '', ...data, toEmail, at: new Date().toISOString(), read: false })
}

// Opens the first step from `from` whose condition holds, or finishes the run. Writes only: the caller has read everything.
function open(tx: Transaction, db: Firestore, runId: string, run: Run, from: number, access: unknown): void {
  const index = nextStep(run.steps, run.values, from)
  for (let skipped = from; skipped < index; skipped += 1) run.steps[skipped].status = 'skipped'
  run.index = index
  if (index === run.steps.length) {
    run.status = 'done'
    return
  }
  const step = run.steps[index]
  // One id per run and step, so a repeat writes the same records.
  const id = `wf-${runId}-${index}`
  const title = `${step.title}: ${run.title}`
  step.status = 'open'
  if (step.kind === 'task') {
    step.people = peopleFor(step, access, run.startedBy)
    step.taskId = id
    createTask(tx, db, id, {
      title, departmentId: run.values.departmentId, projectId: run.values.projectId, priority: run.values.priority, people: step.people, name: nameOf(access, step.people[0]),
      due: new Date(Date.now() + step.dueDays * DAY_MS), notes: `Workflow: ${run.name}`, workflowRunId: runId, workflowStep: index,
    })
    notify(tx, db, id, step.people, { kind: 'workflow_step', title })
  } else {
    // The role or person may decide it on the Approvals page, like any other approval; admins when that leaves nobody.
    const inactive = inactiveEmails(access)
    const named = step.who.kind === 'person' ? [step.who.email].filter(email => !inactive.has(email)) : emailsWithRole(access, step.who.role)
    const approver: Step['who'] = named.length ? step.who : { kind: 'role', role: 'admin' }
    step.people = named.length ? named : peopleFor(step, access, run.startedBy)
    step.approvalId = id
    const by = run.startedBy
    tx.set(db.doc(`approvals/${id}`), {
      type: WORKFLOW_APPROVAL, subjectId: runId, amount: 0, requestedAmount: 0, steps: [{ approver, status: 'pending' }],
      approverEmails: approver.kind === 'person' ? [approver.email] : [], approverRoles: approver.kind === 'role' ? [approver.role] : [],
      requestedBy: by, status: 'pending', log: [{ at: Date.now(), by, action: 'submit', note: title }], created: FieldValue.serverTimestamp(),
    })
    notify(tx, db, id, step.people, { kind: 'approval_pending', approvalId: id, title: `Approval needed: ${title}` })
  }
  run.people = [...new Set([...run.people, ...step.people])]
}

// Closes the current step and opens the next. Reads the access document, then only writes.
async function completeStep(tx: Transaction, db: Firestore, runId: string, run: Run, by: string, note = ''): Promise<void> {
  const access = await accessDoc(tx, db)
  Object.assign(run.steps[run.index], { status: 'done', doneBy: by, doneAt: new Date().toISOString(), ...(note ? { note } : {}) })
  open(tx, db, runId, run, run.index + 1, access)
  tx.set(db.doc(`workflow_runs/${runId}`), { ...run })
}

async function runOf(tx: Transaction, db: Firestore, runId: string, allowed: Run['status'][] = ['running']): Promise<Run> {
  const run = (await tx.get(db.doc(`workflow_runs/${runId}`))).data() as Run | undefined
  if (!run) throw new HttpsError('not-found', 'Workflow item not found')
  if (run.status === 'attention' && !allowed.includes('attention')) throw new HttpsError('failed-precondition', 'The task of this step was cancelled or archived')
  if (!allowed.includes(run.status)) throw new HttpsError('failed-precondition', 'This workflow item is already closed')
  return run
}

// Request: { id?, version?, name, description?, startRoles?, steps: [{ title, kind, who, dueDays?, when? }] }. Admin only.
export const workflowSave = onCall(async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  requireAdmin(actor)
  const data = (request.data ?? {}) as Row
  const parsed = parseDefinition(data)
  if (!parsed.ok) throw new HttpsError('invalid-argument', parsed.error)
  const id = data.id ? idOf(data.id, 'Workflow') : ''
  const ref = id ? db.doc(`workflows/${id}`) : db.collection('workflows').doc()
  const version = await db.runTransaction(async tx => {
    const before = id ? (await tx.get(ref)).data() : undefined
    if (id && !before) throw new HttpsError('not-found', 'Workflow not found')
    if (before) versionCheck(before, data.version)
    const next = before ? Number(before.version) + 1 : 1
    const stamp = { updatedBy: actor.email, updatedAt: new Date().toISOString() }
    if (before) tx.update(ref, { ...parsed.value, version: next, ...stamp })
    else tx.set(ref, { ...parsed.value, version: next, archived: false, createdBy: actor.email, ...stamp })
    // Every version is kept.
    tx.set(db.doc(`workflows/${ref.id}/versions/${next}`), { ...parsed.value, version: next, ...stamp })
    return next
  })
  return { id: ref.id, version }
})

// Request: { id, version, archived }. Workflows are archived, never deleted; running items carry on.
export const workflowArchive = onCall(async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  requireAdmin(actor)
  const data = (request.data ?? {}) as Row
  const ref = db.doc(`workflows/${idOf(data.id, 'Workflow')}`)
  await db.runTransaction(async tx => {
    const before = (await tx.get(ref)).data()
    if (!before) throw new HttpsError('not-found', 'Workflow not found')
    versionCheck(before, data.version)
    tx.update(ref, { archived: data.archived !== false, updatedBy: actor.email, updatedAt: new Date().toISOString() })
  })
  return { id: ref.id }
})

// Request: { workflowId, requestId, title, projectId?, departmentId?, priority?, amount? }.
// requestId names the run, so sending the same request again starts nothing new.
export const workflowStart = onCall(async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const data = (request.data ?? {}) as Row
  const workflowId = idOf(data.workflowId, 'Workflow')
  const runId = text(data.requestId, 80)
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(runId)) throw new HttpsError('invalid-argument', 'Request id is not valid')
  const title = text(data.title, 160)
  if (!title) throw new HttpsError('invalid-argument', 'Give it a title')
  const priority = text(data.priority, 20) || 'normal'
  if (!sanitizeLists((await crmSettingsDoc(db)).lists).taskPriorities.some(item => item.id === priority)) throw new HttpsError('invalid-argument', 'Priority is not valid')
  const amount = data.amount ?? 0
  if (!Number.isSafeInteger(amount) || (amount as number) < 0) throw new HttpsError('invalid-argument', 'Amount must be whole paise, zero or more')
  const values: StartValues = { projectId: text(data.projectId), departmentId: text(data.departmentId, 80), priority, amount: amount as number }
  await db.runTransaction(async tx => {
    const existing = (await tx.get(db.doc(`workflow_runs/${runId}`))).data()
    if (existing) {
      if (existing.startedBy !== actor.email || existing.workflowId !== workflowId) throw new HttpsError('already-exists', 'Request id is already used')
      return
    }
    const found = (await tx.get(db.doc(`workflows/${workflowId}`))).data() as (Definition & { version: number; archived: boolean }) | undefined
    if (!found) throw new HttpsError('not-found', 'Workflow not found')
    if (found.archived) throw new HttpsError('failed-precondition', 'This workflow is archived')
    if (!actor.isAdmin && found.startRoles.length && !found.startRoles.includes(actor.role)) throw new HttpsError('permission-denied', 'Your role cannot start this workflow')
    const access = await accessDoc(tx, db)
    const run: Run = { workflowId, workflowVersion: found.version, name: found.name, title, values, steps: found.steps.map(step => ({ ...step, status: 'waiting' })), index: 0, status: 'running', startedBy: actor.email, people: [actor.email] }
    open(tx, db, runId, run, 0, access)
    tx.set(db.doc(`workflow_runs/${runId}`), { ...run, startedAt: new Date().toISOString() })
  })
  return { id: runId }
})

// Request: { runId, step, note? }. For the current task step, by someone it was given to or an admin; marks its task Done.
export const workflowStepDone = onCall(async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const data = (request.data ?? {}) as Row
  const runId = idOf(data.runId, 'Workflow item')
  await db.runTransaction(async tx => {
    const run = await runOf(tx, db, runId)
    const step = run.steps[run.index]
    // The step the caller saw: a second click cannot close the next one.
    if (data.step !== run.index) throw new HttpsError('failed-precondition', 'This step is already closed')
    if (step.kind !== 'task') throw new HttpsError('failed-precondition', 'This step is waiting for an approval')
    const taskRef = db.doc(`crm_tasks/${step.taskId}`)
    const task = (await tx.get(taskRef)).data()
    // Whoever holds the task now; the people it was first given to when the task is gone.
    const holders = task ? [task.execEmail, ...((task.teamEmails ?? []) as string[])] : step.people ?? []
    if (!actor.isAdmin && !holders.includes(actor.email)) throw new HttpsError('permission-denied', 'This step belongs to someone else')
    const toClose = task && task.status !== 'Done'
    if (toClose) {
      // The same guards as closing it on the task page.
      if (closed(task)) throw new HttpsError('failed-precondition', 'This task is cancelled or archived')
      refuseBlocked(await blockers(tx, db, task))
      if (task.approvalRequired === true) throw new HttpsError('failed-precondition', 'This task needs approval. Close it from the task page.')
    }
    await completeStep(tx, db, runId, run, actor.email, text(data.note, 500))
    if (toClose) tx.update(taskRef, { status: 'Done', closedBy: actor.email, updatedBy: actor.email, updatedAt: FieldValue.serverTimestamp() })
  })
  return { id: runId }
})

// Request: { runId, reason }. By the starter or an admin. The open task or approval is closed, not deleted.
export const workflowCancel = onCall(async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const data = (request.data ?? {}) as Row
  const runId = idOf(data.runId, 'Workflow item')
  const reason = text(data.reason, 500)
  if (!reason) throw new HttpsError('invalid-argument', 'Give a reason')
  await db.runTransaction(async tx => {
    const run = await runOf(tx, db, runId, ['running', 'attention'])
    if (!actor.isAdmin && run.startedBy !== actor.email) throw new HttpsError('permission-denied', 'Only the starter or an admin can cancel')
    const step = run.steps[run.index]
    const ref = db.doc(step.kind === 'task' ? `crm_tasks/${step.taskId}` : `approvals/${step.approvalId}`)
    const current = (await tx.get(ref)).data()
    tx.set(db.doc(`workflow_runs/${runId}`), { ...run, status: 'cancelled', cancelledBy: actor.email, cancelReason: reason, cancelledAt: new Date().toISOString() })
    if (step.kind === 'task' && current && current.status !== 'Done') tx.update(ref, { status: 'Cancelled' })
    if (step.kind === 'approval' && current?.status === 'pending') {
      tx.update(ref, { status: 'rejected', approverEmails: [], approverRoles: [], log: [...(current.log as unknown[]), { at: Date.now(), by: actor.email, action: 'reject', note: `Workflow cancelled: ${reason}` }] })
    }
  })
  return { id: runId }
})

// Request: { status? } (default running). The collections are closed to clients, so screens read them here.
// Admins see everything; others the workflows they may start and the items they started or have a step in.
export const workflowList = onCall(async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const status = text(((request.data ?? {}) as Row).status, 20) || 'running'
  if (!['running', 'attention', 'done', 'cancelled', 'rejected'].includes(status)) throw new HttpsError('invalid-argument', 'Status is not valid')
  const [defined, found] = await Promise.all([db.collection('workflows').get(), db.collection('workflow_runs').where('status', 'in', status === 'running' ? ['running', 'attention'] : [status]).get()])
  const workflows = defined.docs
    .map(doc => ({ id: doc.id, ...(doc.data() as Definition & { version: number; archived: boolean }) }))
    .filter(item => actor.isAdmin || (!item.archived && (!item.startRoles.length || item.startRoles.includes(actor.role))))
  const runs = found.docs
    .map(doc => ({ id: doc.id, ...(doc.data() as Run & { startedAt: string }) }))
    .filter(run => actor.isAdmin || run.people.includes(actor.email))
    .sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)))
  return { workflows, runs: runs.slice(0, MAX_LISTED), more: runs.length > MAX_LISTED }
})

// The run follows its step's task, however that task was changed: Done moves it on; cancelled or archived flags the
// run and tells the starter and admins; open again puts it back. The task is read again, so a late event does no harm.
export async function onStepTaskDone(db: Firestore, taskId: string, after: Row): Promise<void> {
  const runId = String(after.workflowRunId)
  await db.runTransaction(async tx => {
    const ref = db.doc(`workflow_runs/${runId}`)
    const run = (await tx.get(ref)).data() as Run | undefined
    if (!run || (run.status !== 'running' && run.status !== 'attention') || run.steps[run.index]?.taskId !== taskId) return
    const task = (await tx.get(db.doc(`crm_tasks/${taskId}`))).data()
    if (!task) return
    if (task.status === 'Done') {
      run.status = 'running'
      await completeStep(tx, db, runId, run, String(task.updatedBy || task.execEmail || ''))
      return
    }
    const status = closed(task) ? 'attention' : 'running'
    if (status === run.status) return
    if (status === 'attention') {
      const access = await accessDoc(tx, db)
      const inactive = inactiveEmails(access)
      const people = [...new Set([run.startedBy, ...emailsWithRole(access, 'admin')])].filter(email => !inactive.has(email))
      notify(tx, db, `${taskId}-attention`, people, { kind: 'workflow_attention', title: `Workflow stopped, its task was cancelled or archived: ${run.title}` })
    }
    tx.update(ref, { status })
  })
}

export const workflowTaskDone = onDocumentUpdated({ document: 'crm_tasks/{id}', retry: true }, async event => {
  const before = event.data?.before.data()
  const after = event.data?.after.data()
  if (!before || !after?.workflowRunId) return
  if (!(after.status === 'Done' && before.status !== 'Done') && closed(after) === closed(before)) return
  try {
    await onStepTaskDone(getFirestore(), event.params.id, after)
  } catch (error) {
    // Retried until it goes through, but not for ever.
    if (Date.now() - Date.parse(event.time) < MAX_RETRY_MS) throw error
    console.error('workflow step dropped', event.params.id, error)
  }
})

async function decided(tx: Transaction, db: Firestore, runId: string, approvalId: string): Promise<Run> {
  const run = await runOf(tx, db, runId)
  if (run.steps[run.index]?.approvalId !== approvalId) throw new HttpsError('failed-precondition', 'This request has already been settled')
  return run
}

registerApproval(WORKFLOW_APPROVAL, [{ upTo: null, steps: [{ kind: 'role', role: 'admin' }] }], {
  collection: 'workflow_runs',
  serverOnly: true,
  noReduce: true,
  approve: async (tx, db, approval, by, id) => completeStep(tx, db, approval.subjectId, await decided(tx, db, approval.subjectId, id), by),
  reject: async (tx, db, approval, by, id) => {
    const run = await decided(tx, db, approval.subjectId, id)
    Object.assign(run.steps[run.index], { status: 'rejected', doneBy: by, doneAt: new Date().toISOString() })
    tx.set(db.doc(`workflow_runs/${approval.subjectId}`), { ...run, status: 'rejected' })
  },
})
