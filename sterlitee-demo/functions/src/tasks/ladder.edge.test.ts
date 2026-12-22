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

const { runLadder, stepRecipients } = await import('./ladder')
const { sanitizeTaskSettings } = await import('./taskSettingsLib')
const { createTask } = await import('./create')
const { escalateOverdueFollowUps } = await import('../escalation')
const { planDueTasks, planEscalations, DEFAULT_ESCALATION } = await import('../crm/notifyLib')
const { sanitizeLists } = await import('../crm/listsLib')
const { normaliseItems } = await import('../calendarLib')

beforeEach(() => {
  fake.reset()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  for (const [email, role] of [['adm@x.com', 'admin'], ['mgr@x.com', 'manager'], ['mg2@x.com', 'manager'], ['exe@x.com', 'executive'], ['two@x.com', 'executive']]) set(`allowlist/${email}`, { role })
  people(...STAFF)
  set('hr_employees/1', { email: 'exe@x.com', managerEmail: 'mgr@x.com' })
})

const HOUR = 3_600_000
const late = (ms: number) => new Date(NOW.getTime() - ms).toISOString()
const steps = (...escalationSteps: object[]) => set('shared_documents/crm_settings', { doc: { tasks: { escalationSteps } } })
const task = (id: string, patch: object = {}) => set(`crm_tasks/${id}`, { title: 'Call', status: 'Open', execEmail: 'exe@x.com', start: late(5 * HOUR), ...patch })
const notices = () => paths('notifications/').map(path => path.slice('notifications/'.length))

describe('escalation steps', () => {
  it('waits until the task is later than the limit', async () => {
    steps({ afterHours: 2, level: 1 })
    task('t1', { start: late(2 * HOUR) })
    await runLadder(fake.db, NOW)
    expect(notices()).toEqual([])
    task('t1', { start: late(2 * HOUR + 1) })
    await runLadder(fake.db, NOW)
    expect(notices()).toEqual(['t1-esc-mgr@x.com'])
  })

  it('ignores tasks more than 14 days past the last step, and no sooner', async () => {
    steps({ afterHours: 2, level: 1 }, { afterHours: 24, role: 'admin' })
    const limit = 15 * 24 * HOUR
    task('edge', { start: late(limit) })
    task('old', { start: late(limit + 1) })
    await runLadder(fake.db, NOW)
    expect(notices()).toEqual(['edge-esc-adm@x.com', 'edge-esc-mgr@x.com'])
  })

  it('tells each person once when two runs overlap, or two steps name them', async () => {
    steps({ afterHours: 1, level: 1 }, { afterHours: 2, role: 'manager' })
    task('t1')
    await Promise.all([runLadder(fake.db, NOW), runLadder(fake.db, NOW)])
    expect(notices()).toEqual(['t1-esc-mgr@x.com'])
    expect(row('task_escalations/t1')).toMatchObject({ done: ['1:1', '2:manager'], to: ['mgr@x.com'] })
  })

  it('does not tell someone again when the admin changes the hours', async () => {
    steps({ afterHours: 1, level: 1 })
    task('t1')
    await runLadder(fake.db, NOW)
    fake.docs.delete('notifications/t1-esc-mgr@x.com')
    steps({ afterHours: 3, level: 1 })
    await runLadder(fake.db, NOW)
    expect(notices()).toEqual([])
  })

  it('skips closed and archived tasks, archived or deleted leads and unusable dates', async () => {
    steps({ afterHours: 2, level: 1 })
    set('crm_leads/L1', { archived: true })
    task('done', { status: 'Done' })
    task('cancelled', { status: 'Cancelled' })
    task('archived', { archived: true })
    task('lead', { leadId: 'L1' })
    task('gone', { leadId: 'L2' })
    task('nodate', { start: undefined })
    task('baddate', { start: 'soon' })
    await runLadder(fake.db, NOW)
    expect(notices()).toEqual([])
  })

  it('still escalates the other tasks when one holds a lead id Firestore refuses', async () => {
    steps({ afterHours: 2, level: 1 })
    task('a-bad', { leadId: 'L1/x' })
    task('good')
    // The real SDK throws on a document path with an odd number of parts.
    const strict = { ...fake.db, doc: (path: string) => { if (path.split('/').length % 2) throw new Error('not a document path'); return fake.db.doc(path) } }
    await runLadder(strict, NOW).catch(() => undefined)
    expect(notices()).toEqual(['good-esc-mgr@x.com'])
  })

  it('works without any settings document', async () => {
    task('t1')
    await expect(runLadder(fake.db, NOW)).resolves.toBeUndefined()
    expect(notices()).toEqual([])
  })
})

describe('who a step tells', () => {
  const staff = [{ id: '1', email: 'exe@x.com', managerEmail: 'mgr@x.com' }, { id: '2', email: 'mgr@x.com', managerEmail: 'head@x.com' }]
  const access = { doc: { users: [...STAFF, user('hr@x.com', 'hr')] } }
  const level = (value: number) => ({ afterHours: 1, level: value, role: '' })
  const to = (step: object, employees: object[] = staff, gone: string[] = [], fallback = 'hr') => stepRecipients(step as never, 'exe@x.com', employees as never, access, new Set(gone), fallback)

  it('goes up the line, then to the fallback role, then the admins', () => {
    expect(to(level(1))).toEqual(['mgr@x.com'])
    expect(to(level(2))).toEqual(['head@x.com'])
    expect(to(level(3))).toEqual(['hr@x.com'])
    expect(to(level(1), staff, ['mgr@x.com'])).toEqual(['hr@x.com'])
    expect(to(level(1), staff, ['mgr@x.com', 'hr@x.com'])).toEqual(['adm@x.com'])
    expect(to(level(1), [])).toEqual(['hr@x.com'])
  })

  it('never tells the owner, even in a circular reporting line', () => {
    expect(to(level(2), [{ email: 'exe@x.com', managerEmail: 'mgr@x.com' }, { email: 'mgr@x.com', managerEmail: 'exe@x.com' }])).toEqual(['hr@x.com'])
    expect(to({ afterHours: 1, level: 0, role: 'executive' })).toEqual(['two@x.com'])
  })
})

describe('with the follow-up escalation', () => {
  const job = escalateOverdueFollowUps as unknown as () => Promise<void>
  beforeEach(() => {
    fake.db.getAll = async (...refs: { get: () => Promise<unknown> }[]) => Promise.all(refs.map(ref => ref.get()))
    steps({ afterHours: 2, level: 1 })
    set('crm_leads/L1', { name: 'Test Lead' })
  })

  it('tells the manager once when both are due', async () => {
    task('t1', { leadId: 'L1' })
    await job()
    expect(notices()).toEqual(['t1-esc-mgr@x.com'])
    expect(row('task_escalations/t1').to).toEqual([])
  })

  it('does not tell again someone an earlier step told', async () => {
    task('t1', { leadId: 'L1', start: late(3 * HOUR) })
    await job()
    expect(notices()).toEqual(['t1-esc-mgr@x.com'])
    fake.docs.delete('notifications/t1-esc-mgr@x.com')
    vi.setSystemTime(new Date(NOW.getTime() + 2 * HOUR))
    await job()
    expect(notices()).toEqual([])
  })
})

describe('task settings', () => {
  it.each([undefined, null, 'x', 5, []])('falls back to the defaults for %j', raw => {
    expect(sanitizeTaskSettings(raw)).toEqual({ reportDaysBack: 1, manageRoles: ['manager'], escalationSteps: [] })
  })

  it('drops unusable steps, sorts, and keeps five', () => {
    const { escalationSteps } = sanitizeTaskSettings({ escalationSteps: [null, {}, { afterHours: 0 }, { afterHours: 2161 }, { afterHours: '4' }, ...[6, 5, 4, 3, 2160, 1].map(afterHours => ({ afterHours, level: 9 }))] })
    expect(escalationSteps).toEqual([1, 3, 4, 5, 6].map(afterHours => ({ afterHours, level: 1, role: '' })))
  })

  it('lets the admin give the right to no role', () => {
    expect(sanitizeTaskSettings({ manageRoles: [] }).manageRoles).toEqual([])
  })
})

describe('createTask', () => {
  const made = (patch: object) => {
    const tx = { set: vi.fn() }
    createTask(tx as never, fake.db, 'x', { title: 'T', due: NOW, people: ['exe@x.com'], name: 'Exe', ...patch } as never)
    return tx.set.mock.calls[0][1]
  }

  it('cleans the emails and leaves out what is undefined', () => {
    const data = made({ people: [' Exe@X.com', 'exe@x.com', '', 'two@x.com'], leadId: undefined })
    expect(data).toMatchObject({ kind: 'task', status: 'Open', execEmail: 'exe@x.com', teamEmails: ['exe@x.com', 'two@x.com'], end: '2026-12-22T06:30:00.000Z' })
    expect('leadId' in data).toBe(false)
  })

  it('refuses a task for nobody', () => {
    expect(() => made({ people: [' '] })).toThrow()
  })
})

describe('archived tasks and admin lists', () => {
  it('sends no due notice or follow-up escalation for an archived task', () => {
    const tasks = (archived: boolean, start: string) => [{ id: 't', data: { status: 'Open', execEmail: 'exe@x.com', leadId: 'L1', start, archived } }]
    expect([false, true].map(archived => planDueTasks(tasks(archived, NOW.toISOString()), NOW).length)).toEqual([1, 0])
    expect([false, true].map(archived => planEscalations(tasks(archived, late(5 * HOUR)), NOW, DEFAULT_ESCALATION, () => ['mgr@x.com']).length)).toEqual([1, 0])
  })

  it('syncs an admin-added type as a task, and neither archived nor unknown types', () => {
    const added = [['a', 'c-legal1', false], ['b', 'call', false], ['c', 'call', true], ['d', 'party', false]].map(([id, kind, archived]) => ({ id, kind, archived, title: 'T', start: NOW.toISOString(), status: 'Open' }))
    expect(normaliseItems({ tasks: { doc: { added } } }).map(item => [item.rowId, item.kind])).toEqual([['a', 'task'], ['b', 'call']])
  })

  it('keeps Open, Done and Cancelled, active, whatever is stored', () => {
    for (const raw of [undefined, 'x', [], [{ id: 'Open', label: 'To do', active: false }, { id: 'c-review1', label: 'In review' }]]) {
      const { taskStatuses } = sanitizeLists({ taskStatuses: raw })
      for (const id of ['Open', 'Done', 'Cancelled']) expect(taskStatuses.find(item => item.id === id)).toMatchObject({ active: true, system: true })
    }
    expect(sanitizeLists({ taskStatuses: [{ id: 'c-review1', label: 'In review' }] }).taskStatuses.map(item => item.id)).toContain('c-review1')
  })

  it('keeps the built-in types and priorities, and refuses made-up ids', () => {
    const lists = sanitizeLists({ taskKinds: [{ id: 'party', label: 'Party' }], taskPriorities: [{ id: 'c-soon1', label: 'Soon' }] })
    expect(lists.taskKinds.map(item => item.id)).toEqual(['call', 'meeting', 'task'])
    expect(lists.taskPriorities.map(item => item.id).sort()).toEqual(['c-soon1', 'high', 'low', 'normal', 'urgent'])
  })
})
