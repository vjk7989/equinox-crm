import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from '../partners/occFirestore.testutil'

vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('../partners/occFirestore.testutil')).firestoreMock)
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => (b ?? a) as object }
})
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_options: unknown, handler: unknown) => handler }))

const { occurrences } = await import('./recurrenceLib')
const { taskRecurrenceSave, runRecurrences } = await import('./recurrence')
const { taskClose, taskGuardsSave } = await import('./guards')
const { registeredApproval } = await import('../approvalRegistry')
const { runLadder } = await import('./ladder')
const { clearClosePending } = await import('./history')

type Fn = (request: unknown) => Promise<any>
const run = (fn: unknown, email: string, data: unknown) => (fn as Fn)({ auth: { token: { email, email_verified: true } }, data })
const set = (path: string, value: object) => fake.docs.set(path, value)
const row = (path: string) => fake.docs.get(path) as Record<string, any>
const paths = (prefix: string) => [...fake.docs.keys()].filter(path => path.startsWith(prefix)).sort()
const NOW = new Date('2026-12-22T06:00:00Z')

beforeEach(() => {
  fake.reset()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  for (const [email, role] of [['adm@x.com', 'admin'], ['mgr@x.com', 'manager'], ['exe@x.com', 'executive']]) set(`allowlist/${email}`, { role })
  set('shared_documents/access', { doc: { users: [{ email: 'adm@x.com', roleId: 'admin', status: 'Active', name: 'Admin' }, { email: 'mgr@x.com', roleId: 'manager', status: 'Active', name: 'Meena' }, { email: 'exe@x.com', roleId: 'executive', status: 'Active', name: 'Ravi' }] } })
  set('hr_employees/1', { email: 'exe@x.com', managerEmail: 'mgr@x.com' })
})

describe('dates', () => {
  const schedule = (patch: object) => ({ frequency: 'monthly' as const, interval: 1, startDate: '2024-01-31', endDate: '', time: '10:00', ...patch })

  it('falls on the last day of a short month and returns to the 31st', () => {
    expect(occurrences(schedule({}), '2024-01-30', '2024-04-30')).toEqual(['2024-01-31', '2024-02-29', '2024-03-31', '2024-04-30'])
  })

  it('keeps 29 February yearly', () => {
    expect(occurrences(schedule({ frequency: 'yearly', startDate: '2024-02-29' }), '2024-12-31', '2028-03-01')).toEqual(['2025-02-28', '2026-02-28', '2027-02-28', '2028-02-29'])
  })

  it('counts days and weeks from the start, up to the end date', () => {
    expect(occurrences(schedule({ frequency: 'weekly', interval: 2, startDate: '2026-12-01', endDate: '2026-12-29' }), '2026-12-01', '2027-02-01')).toEqual(['2026-12-15', '2026-12-29'])
    expect(occurrences(schedule({ frequency: 'daily', startDate: '2020-01-01' }), '2019-01-01', '2026-12-22')).toHaveLength(31)
  })
})

describe('recurring tasks', () => {
  const definition = { title: 'Site check', frequency: 'daily', startDate: '2026-12-01', people: ['exe@x.com'] }
  const save = (patch: object = {}) => run(taskRecurrenceSave, 'mgr@x.com', { ...definition, ...patch }) as Promise<{ id: string }>

  it('makes one instance per India date, however often it runs, and catches up a missed day', async () => {
    const { id } = await save()
    await runRecurrences(fake.db, NOW)
    await runRecurrences(fake.db, NOW)
    expect(paths('crm_tasks/')).toEqual([`crm_tasks/rec-${id}-2026-12-22`])
    expect(row(`crm_tasks/rec-${id}-2026-12-22`)).toMatchObject({ execEmail: 'exe@x.com', exec: 'Ravi', start: '2026-12-22T04:30:00.000Z', recurrenceId: id, status: 'Open', priority: 'normal' })
    // 20:00 UTC on the 23rd is already the 24th in India.
    await runRecurrences(fake.db, new Date('2026-12-23T20:00:00Z'))
    expect(paths('crm_tasks/').map(path => path.slice(-10))).toEqual(['2026-12-22', '2026-12-23', '2026-12-24'])
  })

  it('leaves made tasks alone when edited, and makes nothing for paused days', async () => {
    const { id } = await save()
    await runRecurrences(fake.db, NOW)
    await save({ id, version: 1, title: 'New title', paused: true })
    await runRecurrences(fake.db, new Date('2026-12-25T06:00:00Z'))
    expect(paths('crm_tasks/')).toHaveLength(1)
    vi.setSystemTime(new Date('2026-12-28T06:00:00Z'))
    await save({ id, version: 2, title: 'New title' })
    await runRecurrences(fake.db, new Date())
    expect(paths('crm_tasks/').map(path => row(path).title)).toEqual(['Site check', 'New title'])
  })

  it('gives the task to the admins when the person has left', async () => {
    const { id } = await save()
    set('hr_employees/1', { email: 'exe@x.com', status: 'exited' })
    await runRecurrences(fake.db, NOW)
    expect(row(`crm_tasks/rec-${id}-2026-12-22`)).toMatchObject({ execEmail: 'adm@x.com' })
  })

  it('is for task managers, and checks the lists', async () => {
    await expect(run(taskRecurrenceSave, 'exe@x.com', definition)).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(save({ priority: 'someday' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})

describe('closing', () => {
  const task = (id: string, patch: object = {}) => set(`crm_tasks/${id}`, { title: `Task ${id}`, status: 'Open', execEmail: 'exe@x.com', ...patch })

  it('waits for open predecessors only', async () => {
    task('a')
    task('b', { status: 'Cancelled' })
    task('c', { archived: true })
    task('d')
    await run(taskGuardsSave, 'mgr@x.com', { id: 'd', dependsOn: ['a', 'b', 'c'] })
    await expect(run(taskClose, 'exe@x.com', { id: 'd' })).rejects.toThrow('Finish these first: Task a')
    await run(taskClose, 'exe@x.com', { id: 'a' })
    await expect(run(taskClose, 'exe@x.com', { id: 'd' })).resolves.toEqual({ status: 'done' })
  })

  it('refuses a circle, and guards from anyone but a task manager', async () => {
    task('a')
    task('b')
    task('c')
    await run(taskGuardsSave, 'mgr@x.com', { id: 'b', dependsOn: ['a'] })
    await run(taskGuardsSave, 'mgr@x.com', { id: 'c', dependsOn: ['b'] })
    await expect(run(taskGuardsSave, 'mgr@x.com', { id: 'a', dependsOn: ['c'] })).rejects.toThrow('wait on each other')
    await expect(run(taskGuardsSave, 'mgr@x.com', { id: 'a', dependsOn: ['a'] })).rejects.toThrow('wait on each other')
    await expect(run(taskGuardsSave, 'exe@x.com', { id: 'b', dependsOn: [] })).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it('asks for approval instead of closing, and closes when approved', async () => {
    task('a', { approvalRequired: true })
    await expect(run(taskClose, 'exe@x.com', { id: 'a' })).resolves.toMatchObject({ status: 'pending-approval' })
    expect(row('crm_tasks/a').status).toBe('Open')
    await run(taskClose, 'exe@x.com', { id: 'a' })
    expect(paths('approvals/')).toHaveLength(1)
    const approval = row(paths('approvals/')[0])
    await fake.db.runTransaction((tx: never) => registeredApproval('task-close')!.approve(tx, fake.db, approval as never, 'mgr@x.com', 'ap1'))
    expect(row('crm_tasks/a')).toMatchObject({ status: 'Done', approvalId: 'ap1', closedBy: 'exe@x.com', closePending: false })
  })

  it('marks the task as waiting until the request is answered', async () => {
    task('a', { approvalRequired: true })
    await run(taskClose, 'exe@x.com', { id: 'a' })
    expect(row('crm_tasks/a').closePending).toBe(true)
    // Asking again while the request is open sets the mark back, after a cancel and reopen cleared it.
    set('crm_tasks/a', { ...row('crm_tasks/a'), closePending: false })
    await run(taskClose, 'exe@x.com', { id: 'a' })
    expect(row('crm_tasks/a').closePending).toBe(true)
    const approval = row(paths('approvals/')[0])
    await fake.db.runTransaction((tx: never) => registeredApproval('task-close')!.reject!(tx, fake.db, approval as never, 'mgr@x.com', 'ap1'))
    expect(row('crm_tasks/a')).toMatchObject({ status: 'Open', closePending: false })
  })

  it.each([{ status: 'Cancelled' }, { archived: true }])('clears the mark on approving a task since %j', async patch => {
    task('a', { approvalRequired: true, closePending: true, ...patch })
    await fake.db.runTransaction((tx: never) => registeredApproval('task-close')!.approve(tx, fake.db, { subjectId: 'a' } as never, 'mgr@x.com', 'ap1'))
    expect(row('crm_tasks/a').closePending).toBe(false)
  })

  it('clears the mark when the task is closed, cancelled, archived or reopened some other way', async () => {
    const open = { status: 'Open', closePending: true }
    const cases: [Record<string, unknown>, Record<string, unknown>, boolean][] = [
      [open, { ...open, status: 'Cancelled' }, false],
      [open, { ...open, status: 'Done' }, false],
      [open, { ...open, archived: true }, false],
      [{ ...open, status: 'Cancelled' }, open, false],
      [{ ...open, archived: true }, open, false],
      [open, { ...open, title: 'New' }, true],
    ]
    for (const [before, after, kept] of cases) {
      set('crm_tasks/a', after)
      await clearClosePending(fake.db as never, 'a', before, after)
      expect(row('crm_tasks/a').closePending, JSON.stringify([before, after])).toBe(kept)
    }
  })
})

describe('escalation steps', () => {
  const steps = [{ afterHours: 2, level: 1 }, { afterHours: 24, role: 'admin' }]
  const notices = () => paths('notifications/')

  beforeEach(() => {
    set('shared_documents/crm_settings', { doc: { tasks: { escalationSteps: steps } } })
    set('crm_tasks/t1', { title: 'Call', status: 'Open', execEmail: 'exe@x.com', start: '2026-12-22T01:00:00.000Z' })
  })

  it('tells each step once, even after the notice is deleted', async () => {
    await runLadder(fake.db, NOW)
    expect(notices()).toEqual(['notifications/t1-esc-mgr@x.com'])
    fake.docs.delete('notifications/t1-esc-mgr@x.com')
    await runLadder(fake.db, NOW)
    expect(notices()).toEqual([])
    await runLadder(fake.db, new Date('2026-12-23T06:00:00Z'))
    expect(notices()).toEqual(['notifications/t1-esc-adm@x.com'])
  })

  it('skips whoever the follow-up escalation told, and a manager who has left', async () => {
    set('lead_activities/esc-t1', { meta: { to: ['mgr@x.com'] } })
    await runLadder(fake.db, NOW)
    expect(notices()).toEqual([])
    fake.docs.delete('lead_activities/esc-t1')
    fake.docs.delete('task_escalations/t1')
    set('hr_employees/2', { email: 'mgr@x.com', status: 'exited' })
    await runLadder(fake.db, NOW)
    expect(notices()).toEqual(['notifications/t1-esc-adm@x.com'])
  })

  it('does nothing without steps', async () => {
    set('shared_documents/crm_settings', { doc: {} })
    await runLadder(fake.db, NOW)
    expect(notices()).toEqual([])
  })
})
