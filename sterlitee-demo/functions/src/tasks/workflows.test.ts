import { beforeEach, describe, expect, it, vi } from 'vitest'
import { authed, createFake } from '../phase4/testKit'

const fake = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import('../phase4/testKit').createFake> }))
vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async original => ({ ...(await original<object>()), getFirestore: () => fake.current!.db }))
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (first: unknown, second?: unknown) => second ?? first }
})
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentUpdated: (_: unknown, handler: unknown) => handler }))

const { workflowSave, workflowArchive, workflowStart, workflowStepDone, workflowCancel, workflowList, onStepTaskDone } = await import('./workflows')
const { crmApprovalDecide } = await import('../crmApprovals')
const { nextStep, parseDefinition } = await import('./workflowLib')

const call = (fn: unknown, email: string, data: unknown) => (fn as { run?: unknown } & ((request: unknown) => Promise<any>))({ auth: authed(email), data })
const doc = (path: string) => fake.current!.docs.get(path) as any
const paths = (prefix: string) => [...fake.current!.docs.keys()].filter(path => path.startsWith(prefix))
const STEPS = [
  { title: 'Collect quotes', kind: 'task', who: { kind: 'role', role: 'purchase' }, dueDays: 2 },
  { title: 'Approve spend', kind: 'approval', who: { kind: 'role', role: 'manager' }, when: { field: 'amount', op: 'atLeast', value: 1000 } },
  { title: 'Place order', kind: 'task', who: { kind: 'person', email: 'Buyer@x.com' } },
]
const save = (data: object = {}, email = 'adm@x.com') => call(workflowSave, email, { name: 'Purchase', steps: STEPS, ...data })
const start = (workflowId: string, data: object = {}, email = 'exe@x.com') => call(workflowStart, email, { workflowId, requestId: 'request-1', title: 'Pumps', amount: 5000, ...data })
const run = () => doc('workflow_runs/request-1')
const done = (step: number, email: string) => call(workflowStepDone, email, { runId: 'request-1', step })
const decide = (decision: string, email = 'mgr@x.com') => call(crmApprovalDecide, email, { id: 'wf-request-1-1', decision, note: 'ok' })

beforeEach(() => {
  fake.current = createFake()
  const users = [['adm', 'admin'], ['exe', 'executive'], ['mgr', 'manager'], ['p1', 'purchase'], ['p2', 'purchase'], ['buyer', 'purchase']]
  for (const [name, role] of users) fake.current.docs.set(`allowlist/${name}@x.com`, { role })
  fake.current.docs.set('shared_documents/access', { doc: { users: users.map(([name, roleId]) => ({ email: `${name}@x.com`, name, roleId, status: 'Active' })) } })
})

describe('definitions', () => {
  it('refuses bad steps and more than 20', () => {
    for (const steps of [[], Array(21).fill(STEPS[0]), [{ ...STEPS[0], who: {} }], [{ ...STEPS[0], dueDays: -1 }], [{ ...STEPS[0], when: { field: 'amount', op: 'is', value: 'x' } }]]) {
      expect(parseDefinition({ name: 'n', steps }).ok).toBe(false)
    }
  })
  it('skips a step whose condition fails', () => {
    const parsed = parseDefinition({ name: 'n', steps: STEPS })
    expect(parsed.ok && nextStep(parsed.value.steps, { projectId: '', departmentId: '', priority: 'normal', amount: 1 }, 1)).toBe(2)
  })
  it('is for admins, and keeps every version', async () => {
    await expect(save({}, 'exe@x.com')).rejects.toMatchObject({ code: 'permission-denied' })
    const { id } = await save()
    await expect(save({ id, version: 9 })).rejects.toMatchObject({ code: 'aborted' })
    await save({ id, version: 1, name: 'Purchase 2' })
    expect(paths(`workflows/${id}/versions/`)).toHaveLength(2)
  })
})

describe('a run', () => {
  let id = ''
  beforeEach(async () => { id = (await save()).id })

  it('goes task, approval, task, and keeps the version it started with', async () => {
    await start(id)
    await start(id)
    expect(paths('crm_tasks/')).toEqual(['crm_tasks/wf-request-1-0'])
    expect(doc('crm_tasks/wf-request-1-0')).toMatchObject({ title: 'Collect quotes: Pumps', execEmail: 'buyer@x.com', teamEmails: ['buyer@x.com', 'p1@x.com', 'p2@x.com'], status: 'Open', priority: 'normal', workflowRunId: 'request-1' })
    await save({ id, version: 1, steps: [STEPS[0]] })
    await expect(done(0, 'exe@x.com')).rejects.toMatchObject({ code: 'permission-denied' })
    await done(0, 'p1@x.com')
    await expect(done(0, 'p1@x.com')).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(doc('crm_tasks/wf-request-1-0').status).toBe('Done')
    expect(doc('approvals/wf-request-1-1')).toMatchObject({ status: 'pending', approverRoles: ['manager'], requestedBy: 'exe@x.com' })
    await expect(decide('approve', 'p1@x.com')).rejects.toBeDefined()
    await decide('approve')
    expect(run()).toMatchObject({ index: 2, status: 'running', workflowVersion: 1 })
    await done(2, 'buyer@x.com')
    expect(run().status).toBe('done')
  })

  it('moves once when its task is marked Done on the task page, however often the event arrives', async () => {
    await start(id, { amount: 0 })
    doc('crm_tasks/wf-request-1-0').status = 'Done'
    await onStepTaskDone(fake.current!.db as never, 'wf-request-1-0', doc('crm_tasks/wf-request-1-0'))
    await onStepTaskDone(fake.current!.db as never, 'wf-request-1-0', doc('crm_tasks/wf-request-1-0'))
    expect(run()).toMatchObject({ index: 2, steps: [{ status: 'done' }, { status: 'skipped' }, { status: 'open' }] })
    expect(paths('approvals/')).toHaveLength(0)
  })

  it('stops at a rejected approval, and cancelling closes the open work without deleting it', async () => {
    await start(id)
    await done(0, 'adm@x.com')
    await decide('reject')
    expect(run().status).toBe('rejected')
    await start(id, { requestId: 'request-2' })
    await expect(call(workflowCancel, 'mgr@x.com', { runId: 'request-2', reason: 'r' })).rejects.toMatchObject({ code: 'permission-denied' })
    await call(workflowCancel, 'exe@x.com', { runId: 'request-2', reason: 'Not needed' })
    expect(doc('workflow_runs/request-2').status).toBe('cancelled')
    expect(doc('crm_tasks/wf-request-2-0').status).toBe('Cancelled')
  })

  it('lists what the caller may see', async () => {
    await start(id)
    const list = (email: string) => call(workflowList, email, {})
    expect((await list('adm@x.com')).runs).toHaveLength(1)
    expect((await list('p1@x.com')).runs).toMatchObject([{ id: 'request-1' }])
    expect((await list('mgr@x.com')).runs).toHaveLength(0)
    await call(workflowArchive, 'adm@x.com', { id, version: 1 })
    expect((await list('mgr@x.com')).workflows).toHaveLength(0)
    expect((await list('adm@x.com')).workflows).toHaveLength(1)
  })

  it('cannot be started when archived or by a role left out', async () => {
    await save({ id, version: 1, startRoles: ['manager'] })
    await expect(start(id)).rejects.toMatchObject({ code: 'permission-denied' })
    await call(workflowArchive, 'adm@x.com', { id, version: 2, archived: true })
    await expect(start(id, {}, 'mgr@x.com')).rejects.toMatchObject({ code: 'failed-precondition' })
  })
})
