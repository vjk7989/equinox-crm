import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from '../partners/occFirestore.testutil'

vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('../partners/occFirestore.testutil')).firestoreMock)
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => (b ?? a) as object }
})
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_options: unknown, handler: unknown) => handler }))

type Fn = (request: unknown) => Promise<any>
const set = (path: string, value: object) => fake.docs.set(path, value)
const row = (path: string) => fake.docs.get(path) as Record<string, any>
const paths = (prefix: string) => [...fake.docs.keys()].filter(path => path.startsWith(prefix)).sort()
const NOW = new Date('2026-12-22T06:00:00Z')
const user = (email: string, roleId: string, status = 'Active') => ({ email, roleId, status, name: email.split('@')[0] })
const people = (...users: object[]) => set('shared_documents/access', { doc: { users } })
const STAFF = [user('adm@x.com', 'admin'), user('mgr@x.com', 'manager'), user('exe@x.com', 'executive'), user('two@x.com', 'executive')]
const run = (fn: unknown, email: string, data: unknown) => (fn as Fn)({ auth: { token: { email, email_verified: true } }, data })
// Everyone here must be refused before anything is read or written.
const REFUSED: [string, unknown, string][] = [
  ['signed out', undefined, 'unauthenticated'],
  ['unverified', { token: { email: 'mgr@x.com', email_verified: false } }, 'unauthenticated'],
  ['partner portal', { token: { email: 'mgr@x.com', email_verified: true, portalPartnerId: 'ag-1' } }, 'permission-denied'],
  ['customer portal', { token: { email: 'mgr@x.com', email_verified: true, portalCustomerId: 'C1' } }, 'permission-denied'],
  ['off the invite list', { token: { email: 'left@x.com', email_verified: true } }, 'permission-denied'],
]

const { taskClose, taskGuardsSave } = await import('./guards')
const { crmApprovalDecide, crmApprovalSubmit } = await import('../crmApprovals')

beforeEach(() => {
  fake.reset()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  for (const [email, role] of [['adm@x.com', 'admin'], ['mgr@x.com', 'manager'], ['mg2@x.com', 'manager'], ['exe@x.com', 'executive'], ['two@x.com', 'executive']]) set(`allowlist/${email}`, { role })
  people(...STAFF)
  set('hr_employees/1', { email: 'exe@x.com', managerEmail: 'mgr@x.com' })
})

const task = (id: string, patch: object = {}) => set(`crm_tasks/${id}`, { title: `Task ${id}`, status: 'Open', execEmail: 'exe@x.com', ...patch })
const guard = (data: unknown, email = 'mgr@x.com') => run(taskGuardsSave, email, data)
const close = (id: string, email = 'exe@x.com') => run(taskClose, email, { id })
const ask = async (id = 'a') => {
  task(id, { approvalRequired: true })
  return (await close(id)).approvalId as string
}
const decide = (id: string, decision: string, email = 'mgr@x.com') => run(crmApprovalDecide, email, { id, decision })

describe('who may call', () => {
  it.each(REFUSED)('refuses a caller who is %s', async (_name, auth, code) => {
    task('a', { execEmail: 'mgr@x.com' })
    for (const fn of [taskClose, taskGuardsSave]) await expect((fn as unknown as Fn)({ auth, data: { id: 'a' } })).rejects.toMatchObject({ code })
    expect(row('crm_tasks/a').status).toBe('Open')
  })

  it('refuses a colleague, lets the team close, and says nothing about a task that does not exist', async () => {
    task('a')
    task('b', { teamEmails: ['exe@x.com', 'two@x.com'] })
    await expect(close('a', 'two@x.com')).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(close('nope', 'two@x.com')).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(close('b', 'two@x.com')).resolves.toEqual({ status: 'done' })
  })

  it('keeps a team-only manager to the tasks their team scope shows', async () => {
    set('shared_documents/crm_settings', { doc: { security: { teamOnlyRoles: ['manager'] } } })
    task('a', { visibleTo: ['mgr@x.com'] })
    await expect(guard({ id: 'a', dependsOn: [] })).resolves.toEqual({ id: 'a' })
    await expect(guard({ id: 'a', dependsOn: [] }, 'mg2@x.com')).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(close('a', 'mg2@x.com')).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it.each([null, undefined, {}, { id: null }, { id: '' }, { id: 5 }, { id: ['a'] }, { id: 'a/b' }])('refuses the malformed request %j', async data => {
    for (const fn of [taskClose, taskGuardsSave]) await expect(run(fn, 'adm@x.com', data)).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})

describe('dependencies', () => {
  it('takes 20, refuses 21, and counts a repeat once', async () => {
    const ids = Array.from({ length: 21 }, (_, index) => `d${index}`)
    ids.forEach(id => task(id))
    task('a')
    await expect(guard({ id: 'a', dependsOn: ids })).rejects.toMatchObject({ code: 'invalid-argument' })
    await guard({ id: 'a', dependsOn: [...ids.slice(0, 20), 'd0'] })
    expect(row('crm_tasks/a').dependsOn).toHaveLength(20)
  })

  it('refuses one that is not a list, not a task id, or not found', async () => {
    task('a')
    for (const dependsOn of [null, 'b', {}, [null], ['x/y'], [1]]) await expect(guard({ id: 'a', dependsOn })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(guard({ id: 'a', dependsOn: ['nope'] })).rejects.toMatchObject({ code: 'not-found' })
    expect(row('crm_tasks/a').dependsOn).toBeUndefined()
  })

  it('lets only one of two parallel edits through when together they make a circle', async () => {
    task('a')
    task('b')
    const results = await Promise.allSettled([guard({ id: 'a', dependsOn: ['b'] }), guard({ id: 'b', dependsOn: ['a'] }, 'adm@x.com')])
    expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
  })

  it('sees a far link of the circle saved while it was checking', async () => {
    task('a')
    task('b')
    task('c', { dependsOn: ['b'] })
    fake.hooks.beforeCommit = () => task('b', { dependsOn: ['a'] })
    await expect(guard({ id: 'a', dependsOn: ['c'] })).rejects.toThrow('wait on each other')
  })

  it('allows a shared predecessor, and ends on a circle already stored elsewhere', async () => {
    task('a')
    task('b', { dependsOn: ['d'] })
    task('c', { dependsOn: ['d'] })
    task('d')
    await expect(guard({ id: 'a', dependsOn: ['b', 'c'] })).resolves.toEqual({ id: 'a' })
    task('d', { dependsOn: ['b'] })
    await expect(guard({ id: 'a', dependsOn: ['b'] })).resolves.toEqual({ id: 'a' })
  })

  it('refuses a chain past 200 tasks and allows 200', async () => {
    task('a')
    for (let index = 0; index < 201; index += 1) task(`n${index}`, index < 200 ? { dependsOn: [`n${index + 1}`] } : {})
    await expect(guard({ id: 'a', dependsOn: ['n0'] })).rejects.toThrow('too long')
    await expect(guard({ id: 'a', dependsOn: ['n1'] })).resolves.toEqual({ id: 'a' })
  })

  it('does not wait for a predecessor deleted later, nor for a Done one', async () => {
    task('a')
    task('b')
    task('c', { status: 'Done' })
    await guard({ id: 'a', dependsOn: ['b', 'c'] })
    fake.docs.delete('crm_tasks/b')
    await expect(close('a')).resolves.toEqual({ status: 'done' })
  })

  it('waits for a predecessor with a status the admin added', async () => {
    task('b', { status: 'c-review1' })
    task('a', { dependsOn: ['b'] })
    await expect(close('a')).rejects.toMatchObject({ code: 'failed-precondition' })
  })

  it.each([['a workflow task', { workflowRunId: 'R1' }], ['a Done task', { status: 'Done' }], ['a cancelled task', { status: 'Cancelled' }], ['an archived task', { archived: true }]])('refuses both guards on %s', async (_name, patch) => {
    task('a', patch)
    task('b')
    await expect(guard({ id: 'a', dependsOn: ['b'] })).rejects.toMatchObject({ code: 'failed-precondition' })
    await expect(guard({ id: 'a', approvalRequired: true })).rejects.toMatchObject({ code: 'failed-precondition' })
  })

  it('changes only the guard that was sent', async () => {
    task('a', { approvalRequired: true, dependsOn: ['b'] })
    task('b')
    await guard({ id: 'a', dependsOn: [] })
    expect(row('crm_tasks/a')).toMatchObject({ approvalRequired: true, dependsOn: [], updatedBy: 'mgr@x.com' })
    await guard({ id: 'a', approvalRequired: false })
    expect(row('crm_tasks/a')).toMatchObject({ approvalRequired: false, dependsOn: [] })
  })

  it('does not switch approval off on a malformed value', async () => {
    task('a', { approvalRequired: true })
    await guard({ id: 'a', approvalRequired: 'true' }).catch(() => undefined)
    expect(row('crm_tasks/a').approvalRequired).toBe(true)
  })
})

describe('closing', () => {
  it('records the first of two people closing at once', async () => {
    task('a', { teamEmails: ['exe@x.com', 'two@x.com'] })
    await expect(Promise.all([close('a'), close('a', 'two@x.com')])).resolves.toEqual([{ status: 'done' }, { status: 'done' }])
    const { closedBy } = row('crm_tasks/a')
    await close('a', closedBy === 'exe@x.com' ? 'two@x.com' : 'exe@x.com')
    expect(row('crm_tasks/a').closedBy).toBe(closedBy)
  })

  it.each([['archived', { archived: true }], ['cancelled', { status: 'Cancelled' }]])('refuses when the task is %s while closing', async (_name, patch) => {
    task('a')
    fake.hooks.beforeCommit = () => task('a', patch)
    await expect(close('a')).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(row('crm_tasks/a').closedBy).toBeUndefined()
  })

  it('refuses when a predecessor is added while closing', async () => {
    task('a')
    task('b')
    fake.hooks.beforeCommit = () => task('a', { dependsOn: ['b'] })
    await expect(close('a')).rejects.toThrow('Finish these first')
  })
})

describe('approval to close', () => {
  it('raises one request for two people asking at once', async () => {
    task('a', { approvalRequired: true, teamEmails: ['exe@x.com', 'two@x.com'] })
    const [first, second] = await Promise.all([close('a'), close('a', 'two@x.com')])
    expect(first.approvalId).toBe(second.approvalId)
    expect(paths('approvals/')).toHaveLength(1)
  })

  it('needs it even from an admin, and cannot be raised by the browser', async () => {
    task('a', { approvalRequired: true })
    await expect(run(crmApprovalSubmit, 'exe@x.com', { type: 'task-close', subjectId: 'a', amount: 0 })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(close('a', 'adm@x.com')).resolves.toMatchObject({ status: 'pending-approval' })
    expect(row('crm_tasks/a').status).toBe('Open')
  })

  it('leaves the task open when rejected, and can be asked again', async () => {
    const id = await ask()
    await expect(decide(id, 'reject')).resolves.toMatchObject({ status: 'rejected' })
    expect(row('crm_tasks/a').status).toBe('Open')
    expect((await close('a')).approvalId).not.toBe(id)
  })

  it('is decided once, by someone other than the requester, without a reduce', async () => {
    const id = await ask()
    await expect(decide(id, 'approve', 'exe@x.com')).rejects.toMatchObject({ code: 'failed-precondition' })
    await expect(decide(id, 'reduce')).rejects.toThrow()
    const results = await Promise.allSettled([decide(id, 'approve'), decide(id, 'reject', 'mg2@x.com')])
    expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(row('crm_tasks/a').status).toBe(row(`approvals/${id}`).status === 'approved' ? 'Done' : 'Open')
  })

  it.each([['archived', { archived: true }], ['cancelled', { status: 'Cancelled' }], ['deleted', undefined]])('does not close a task %s meanwhile, and tells the approver', async (_name, patch) => {
    const id = await ask()
    if (patch) Object.assign(row('crm_tasks/a'), patch)
    else fake.docs.delete('crm_tasks/a')
    expect((await decide(id, 'approve')).note).toContain('nothing was closed')
    expect(row('crm_tasks/a')?.status).not.toBe('Done')
  })

  it('keeps who closed it when the approval comes after', async () => {
    const id = await ask()
    await guard({ id: 'a', approvalRequired: false })
    await close('a', 'adm@x.com')
    await decide(id, 'approve')
    expect(row('crm_tasks/a')).toMatchObject({ status: 'Done', closedBy: 'adm@x.com' })
  })

  it('keeps the request pending when a predecessor was added meanwhile', async () => {
    const id = await ask()
    task('b')
    await guard({ id: 'a', dependsOn: ['b'] })
    await expect(decide(id, 'approve')).rejects.toThrow('Finish these first')
    expect(row(`approvals/${id}`).status).toBe('pending')
    expect(row('crm_tasks/a').status).toBe('Open')
  })
})
