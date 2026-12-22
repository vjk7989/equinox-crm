import { beforeEach, describe, expect, it, vi } from 'vitest'
import { authed, createFake } from '../phase4/testKit'
import type { StartValues } from './workflowLib'

const fake = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import('../phase4/testKit').createFake> }))
vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async original => ({ ...(await original<object>()), getFirestore: () => fake.current!.db }))
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (first: unknown, second?: unknown) => second ?? first }
})
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentUpdated: (_: unknown, handler: unknown) => handler }))

const { workflowSave, workflowArchive, workflowStart, workflowStepDone, workflowCancel, workflowList, workflowTaskDone, onStepTaskDone } = await import('./workflows')
const { crmApprovalDecide } = await import('../crmApprovals')
const { matches, MAX_STEPS, nextStep, parseDefinition } = await import('./workflowLib')

type Obj = Record<string, any>
const call = (fn: unknown, email: string, data: unknown, token: object = {}) => (fn as (request: unknown) => Promise<any>)({ auth: authed(email, token as never), data })
const doc = (path: string) => fake.current!.docs.get(path) as any
const paths = (prefix: string) => [...fake.current!.docs.keys()].filter(path => path.startsWith(prefix))
const state = () => JSON.stringify([...fake.current!.docs])
const task = (title: string, over: Obj = {}) => ({ title, kind: 'task', who: { kind: 'role', role: 'purchase' }, ...over })
const approval = (over: Obj = {}) => ({ title: 'Approve', kind: 'approval', who: { kind: 'role', role: 'manager' }, ...over })
const RUN = 'request-1'
const run = () => doc(`workflow_runs/${RUN}`)
const save = async (steps: Obj[], over: Obj = {}) => (await call(workflowSave, 'adm@x.com', { name: 'Purchase', steps, ...over })).id as string
const start = (workflowId: string, over: Obj = {}, email = 'exe@x.com') => call(workflowStart, email, { workflowId, requestId: RUN, title: 'Pumps', ...over })
const done = (step: number, email = 'p1@x.com') => call(workflowStepDone, email, { runId: RUN, step })
const decide = (step: number, decision: string, email = 'mgr@x.com') => call(crmApprovalDecide, email, { id: `wf-${RUN}-${step}`, decision, note: 'ok' })
const setUser = (name: string, change: Obj) => { const users = doc('shared_documents/access').doc.users; Object.assign(users.find((user: Obj) => user.name === name), change) }
const event = (id: string, before: Obj, after: Obj) => ({ params: { id }, time: new Date().toISOString(), data: { before: { data: () => before }, after: { data: () => after } } })

beforeEach(() => {
  fake.current = createFake()
  // The real database lets one transaction on a record finish before the next; the kit's does not.
  const inner = fake.current.db.runTransaction
  let last: Promise<unknown> = Promise.resolve()
  fake.current.db.runTransaction = work => { const own = last.then(() => inner(work)); last = own.catch(() => undefined); return own }
  const users = [['adm', 'admin'], ['exe', 'executive'], ['mgr', 'manager'], ['p1', 'purchase'], ['p2', 'purchase'], ['desk', 'gre-desk']]
  for (const [name, role] of users) fake.current.docs.set(`allowlist/${name}@x.com`, { role })
  fake.current.docs.set('shared_documents/access', { doc: { users: users.map(([name, roleId]) => ({ email: `${name}@x.com`, name, roleId, status: 'Active' })) } })
})

describe('definitions', () => {
  const parse = (steps: unknown, over: Obj = {}) => parseDefinition({ name: 'n', steps, ...over })
  it.each([[1, true], [MAX_STEPS, true], [0, false], [MAX_STEPS + 1, false]])('%i steps: %s', (count, ok) => { expect(parse(Array(count).fill(task('T'))).ok).toBe(ok) })
  it.each([[0, true], [365, true], [366, false], [-1, false], [1.5, false], ['2', false]])('due in %s days: %s', (dueDays, ok) => { expect(parse([task('T', { dueDays })]).ok).toBe(ok) })
  it.each([null, undefined, 5, 'x', [], {}])('junk %j is refused, not thrown on', raw => { expect(parseDefinition(raw).ok).toBe(false) })
  it.each([
    [{ field: 'colour', op: 'is', value: 'x' }], [{ field: 'priority', op: 'atLeast', value: 'high' }], [{ field: 'projectId', op: 'is', value: ' ' }],
    [{ field: 'amount', op: 'below', value: 1.5 }], [{ field: 'amount', op: 'below', value: '5' }], [{}], ['x'],
  ])('condition %j is refused', when => { expect(parse([task('T', { when })]).ok).toBe(false) })
  it('a who may start list with nothing usable in it is refused, not opened to everyone', () => {
    for (const startRoles of [[' '], [null], 'manager']) {
      const parsed = parse([task('T')], { startRoles })
      expect(parsed.ok && parsed.value.startRoles.length === 0, JSON.stringify(startRoles)).toBe(false)
    }
  })
})

describe('conditions', () => {
  const values: StartValues = { projectId: '', departmentId: '', priority: 'normal', amount: 1000 }
  it('amount limits: at the limit counts as at least, not as below', () => {
    const at = (op: 'atLeast' | 'below', amount: number) => matches({ field: 'amount', op, value: 1000 }, { ...values, amount })
    expect([999, 1000, 1001].map(amount => at('atLeast', amount))).toEqual([false, true, true])
    expect([999, 1000, 1001].map(amount => at('below', amount))).toEqual([true, false, false])
  })
  it('a field left empty never equals a value, and differs from every value', () => {
    expect(matches({ field: 'projectId', op: 'is', value: 'P' }, values)).toBe(false)
    expect(matches({ field: 'projectId', op: 'isNot', value: 'P' }, values)).toBe(true)
  })
  it('a run in which every step is skipped is done at once, with no work made', async () => {
    const id = await save([task('A', { when: { field: 'amount', op: 'atLeast', value: 1 } }), approval({ when: { field: 'projectId', op: 'is', value: 'P' } })])
    await start(id)
    expect(run()).toMatchObject({ status: 'done', index: 2, steps: [{ status: 'skipped' }, { status: 'skipped' }] })
    expect([...paths('crm_tasks/'), ...paths('approvals/')]).toEqual([])
    await expect(done(0, 'adm@x.com')).rejects.toMatchObject({ code: 'failed-precondition' })
  })
  it('nextStep from the end stays at the end', () => { expect(nextStep([], values, 0)).toBe(0) })
})

describe('a running item keeps its version', () => {
  it('through an edit, a new edit and an archive, to the end', async () => {
    const id = await save([task('A'), approval(), task('B')])
    await start(id)
    const copied = run().steps.map((step: Obj) => step.title)
    await save([task('Other')], { id, version: 1 })
    await done(0)
    await call(workflowArchive, 'adm@x.com', { id, version: 2 })
    await decide(1, 'approve')
    expect(doc(`crm_tasks/wf-${RUN}-2`).title).toBe('B: Pumps')
    await done(2)
    expect(run()).toMatchObject({ status: 'done', workflowVersion: 1 })
    expect(run().steps.map((step: Obj) => step.title)).toEqual(copied)
    expect(paths(`workflows/${id}/versions/`)).toHaveLength(2)
  })
  it('after the archive, the same start request is still answered but a new one is refused', async () => {
    const id = await save([task('A')])
    await start(id)
    await call(workflowArchive, 'adm@x.com', { id, version: 1 })
    expect(await start(id)).toEqual({ id: RUN })
    await expect(start(id, { requestId: 'request-2' })).rejects.toMatchObject({ code: 'failed-precondition' })
  })
})

describe('the same step twice', () => {
  it('two people at once: one goes through, and one next step opens', async () => {
    await start(await save([task('A'), task('B'), task('C')]))
    const results = await Promise.allSettled([done(0, 'p1@x.com'), done(0, 'p2@x.com')])
    expect(results.map(result => result.status)).toEqual(['fulfilled', 'rejected'])
    expect(run()).toMatchObject({ index: 1, steps: [{ status: 'done', doneBy: 'p1@x.com' }, { status: 'open' }, { status: 'waiting' }] })
  })
  it('the button and the task page together move the run once', async () => {
    await start(await save([task('A'), task('B'), task('C')]))
    const id = `wf-${RUN}-0`
    await done(0)
    await onStepTaskDone(fake.current!.db as never, id, doc(`crm_tasks/${id}`))
    expect(run().index).toBe(1)
  })
  it('two starts at once make one run, and another person cannot take its id', async () => {
    const id = await save([task('A')])
    await Promise.all([start(id), start(id)])
    expect(paths('crm_tasks/')).toHaveLength(1)
    await expect(start(id, {}, 'mgr@x.com')).rejects.toMatchObject({ code: 'already-exists' })
  })
  it('two decisions at once: one counts', async () => {
    await start(await save([approval(), task('B')]))
    const results = await Promise.allSettled([decide(0, 'approve'), decide(0, 'reject')])
    expect(results.map(result => result.status)).toEqual(['fulfilled', 'rejected'])
    expect(run()).toMatchObject({ status: 'running', index: 1 })
  })
  it('a repeated step number, a text one or none is refused', async () => {
    await start(await save([task('A'), task('B')]))
    for (const step of [1, -1, '0', undefined]) await expect(done(step as number)).rejects.toMatchObject({ code: 'failed-precondition' })
  })
})

describe('approvals', () => {
  it('a rejection ends the run: nothing opens and nothing can close or cancel it after', async () => {
    await start(await save([approval(), task('B')]))
    await decide(0, 'reject')
    expect(run()).toMatchObject({ status: 'rejected', steps: [{ status: 'rejected', doneBy: 'mgr@x.com' }, { status: 'waiting' }] })
    expect(paths('crm_tasks/')).toEqual([])
    await expect(decide(0, 'approve')).rejects.toMatchObject({ code: 'failed-precondition' })
    await expect(call(workflowCancel, 'exe@x.com', { runId: RUN, reason: 'r' })).rejects.toMatchObject({ code: 'failed-precondition' })
  })
  it('the starter cannot approve their own step, and done does not skip an approval', async () => {
    await start(await save([approval()]), {}, 'mgr@x.com')
    await expect(decide(0, 'approve')).rejects.toMatchObject({ code: 'failed-precondition' })
    await expect(done(0, 'adm@x.com')).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(run().status).toBe('running')
  })
  it('after a cancel, the approval is closed and cannot be decided', async () => {
    await start(await save([approval()]))
    await call(workflowCancel, 'exe@x.com', { runId: RUN, reason: 'r' })
    expect(doc(`approvals/wf-${RUN}-0`)).toMatchObject({ status: 'rejected', approverRoles: [] })
    await expect(decide(0, 'approve')).rejects.toMatchObject({ code: 'failed-precondition' })
  })
})

describe('someone who left', () => {
  it('before their step opens: the work goes to the admins', async () => {
    setUser('p1', { status: 'Deactivated' })
    await start(await save([task('A', { who: { kind: 'person', email: 'p1@x.com' } })]))
    expect(run().steps[0].people).toEqual(['adm@x.com'])
  })
  it('while they hold the step: an admin can close it', async () => {
    await start(await save([task('A', { who: { kind: 'person', email: 'p1@x.com' } }), task('B')]))
    setUser('p1', { status: 'Deactivated' })
    await done(0, 'adm@x.com')
    expect(run().index).toBe(1)
  })
  it.each([['a person who left', { kind: 'person', email: 'mgr@x.com' }], ['a role nobody holds', { kind: 'role', role: 'manager' }]])('an approval by %s tells the admins', async (_label, who) => {
    setUser('mgr', { status: 'Deactivated' })
    await start(await save([approval({ who })]))
    expect(paths('notifications/').map(path => doc(path).toEmail)).toContain('adm@x.com')
  })
})

describe('the task changed outside the workflow', () => {
  const taskPath = `crm_tasks/wf-${RUN}-0`
  beforeEach(async () => { await start(await save([task('A'), task('B')])) })
  const change = async (patch: Obj) => {
    const before = doc(taskPath)
    const after = { ...before, ...patch }
    fake.current!.docs.set(taskPath, after)
    await (workflowTaskDone as unknown as (event: unknown) => Promise<void>)(event(`wf-${RUN}-0`, before, after))
  }
  it('set to Done: the next step opens, credited to who did it', async () => {
    await change({ status: 'Done', updatedBy: 'p2@x.com' })
    expect(run()).toMatchObject({ index: 1, steps: [{ doneBy: 'p2@x.com' }, { status: 'open' }] })
  })
  it('set to Done and back to Open before the event is handled: nothing moves', async () => {
    const before = doc(taskPath)
    await (workflowTaskDone as unknown as (event: unknown) => Promise<void>)(event(`wf-${RUN}-0`, before, { ...before, status: 'Done' }))
    expect(run().index).toBe(0)
  })
  it('set to Cancelled: the run does not stay running with no open work', async () => {
    await change({ status: 'Cancelled' })
    const open = paths('crm_tasks/').some(path => doc(path).status === 'Open')
    expect(run().status === 'running' && !open).toBe(false)
  })
  it('a cancelled task is not turned into a done one by the step button', async () => {
    fake.current!.docs.set(taskPath, { ...doc(taskPath), status: 'Cancelled' })
    await done(0).catch(() => undefined)
    expect(doc(taskPath).status).toBe('Cancelled')
  })
  it('given to someone else: that person can close the step', async () => {
    await change({ execEmail: 'mgr@x.com', teamEmails: ['mgr@x.com'] })
    await done(0, 'mgr@x.com')
    expect(run().index).toBe(1)
  })
  it('a deleted task does not block the step or the cancel', async () => {
    fake.current!.docs.delete(taskPath)
    await done(0)
    fake.current!.docs.delete(`crm_tasks/wf-${RUN}-1`)
    await call(workflowCancel, 'exe@x.com', { runId: RUN, reason: 'r' })
    expect(run().status).toBe('cancelled')
  })
  it('cancelling the run leaves a finished task finished', async () => {
    fake.current!.docs.set(taskPath, { ...doc(taskPath), status: 'Done' })
    await call(workflowCancel, 'exe@x.com', { runId: RUN, reason: 'r' })
    expect(doc(taskPath).status).toBe('Done')
  })
  it('a task that only claims to belong to the run moves nothing', async () => {
    fake.current!.docs.set('crm_tasks/other', { status: 'Done', workflowRunId: RUN })
    await onStepTaskDone(fake.current!.db as never, 'other', doc('crm_tasks/other'))
    expect(run().index).toBe(0)
  })
})

describe('who may call', () => {
  const ALL = { workflowSave, workflowArchive, workflowStart, workflowStepDone, workflowCancel, workflowList }
  it.each(Object.entries(ALL))('%s refuses portal logins, the desk, strangers and unverified or missing sign-ins', async (_name, fn) => {
    const before = state()
    for (const token of [{ portalCustomerId: 'c' }, { portalPartnerId: 'p' }]) await expect(call(fn, 'adm@x.com', {}, token)).rejects.toMatchObject({ code: 'permission-denied' })
    for (const email of ['desk@x.com', 'stranger@x.com']) await expect(call(fn, email, {})).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(call(fn, 'adm@x.com', {}, { email_verified: false })).rejects.toMatchObject({ code: 'unauthenticated' })
    await expect((fn as any)({ data: {} })).rejects.toMatchObject({ code: 'unauthenticated' })
    expect(state()).toBe(before)
  })
  it('only an admin defines and archives; only the starter or an admin cancels, with a reason', async () => {
    const id = await save([task('A')])
    for (const fn of [workflowSave, workflowArchive]) await expect(call(fn, 'mgr@x.com', { id, version: 1, name: 'x', steps: [task('A')] })).rejects.toMatchObject({ code: 'permission-denied' })
    await start(id)
    await expect(call(workflowCancel, 'p1@x.com', { runId: RUN, reason: 'r' })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(call(workflowCancel, 'exe@x.com', { runId: RUN, reason: ' ' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it.each([[{ amount: 1.5 }], [{ amount: -1 }], [{ amount: '5' }], [{ priority: 'asap' }], [{ title: ' ' }], [{ requestId: 'short' }], [{ requestId: 'a/b/c/d/e' }]])('start refuses %j and writes nothing', async over => {
    const id = await save([task('A')])
    const before = state()
    await expect(start(id, over)).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(state()).toBe(before)
  })
})
