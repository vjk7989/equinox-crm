// R8.4 and R8.5 reminder edges: once per record, step and India date; no words from a hidden record; only people with access.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { docs, firestoreMock, hooks, reset } from '../partners/occFirestore.testutil'

vi.mock('firebase-admin/firestore', () => firestoreMock)
vi.mock('firebase-admin/storage', () => ({ getStorage: () => ({}) }))
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (handler: unknown) => handler }
})
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_options: unknown, handler: unknown) => handler }))
vi.mock('../options', () => ({}))

const { legalCaseSave, legalHearingSave, legalObligationSave } = await import('./registers')
const { daysBetween, runLegalReminders, stepOf } = await import('./reminders')
const { legalAccessSet, legalSettingsSave } = await import('./documents')
const { OWNER_EMAIL } = await import('../lib')
const db = firestoreMock.getFirestore()

const call = (fn: unknown, email: string, data: object = {}) =>
  (fn as (request: object) => Promise<any>)({ auth: { token: { email, email_verified: true } }, data })
const DUTY = { title: 'Secret renewal', dueDate: '2027-03-01', owners: ['mgr@x.com'] }
const duty = async (extra: object = {}) => (await call(legalObligationSave, 'adm@x.com', { ...DUTY, ...extra })).id as string
const edit = (id: string, rev: number, extra: object) => call(legalObligationSave, 'adm@x.com', { ...DUTY, id, rev, ...extra })
const hearingOf = async (date: string, extra: object = {}) => {
  const { id } = await call(legalCaseSave, 'adm@x.com', { title: 'Secret dispute', owners: ['mgr@x.com'], ...extra })
  await call(legalHearingSave, 'adm@x.com', { caseId: id, rev: 1, date, purpose: 'Secret witness' })
  return id as string
}
const rows = (prefix: string) => [...docs].filter(([path]) => path.startsWith(`${prefix}/`)).map(([, row]) => row)
const steps = () => rows('legal_reminders').map(row => row.step)
const told = () => rows('notifications').map(row => row.toEmail)
const run = (day: string) => runLegalReminders(db as never, new Date(`${day}T09:00:00+05:30`))
const restrict = (docId: string, allowed: string[] = [], kind = 'obligation') => call(legalAccessSet, 'adm@x.com', { docId, kind, restricted: true, allowed })
const settings = (extra: object) => docs.set('legal_settings/main', { manageRoles: ['manager'], version: 1, ...extra })

beforeEach(() => {
  reset()
  const users = [['adm', 'admin'], ['mgr', 'manager'], ['mgr2', 'manager'], ['exe', 'executive']]
  for (const [name, role] of users) docs.set(`allowlist/${name}@x.com`, { role })
  docs.set('shared_documents/access', { doc: { users: users.map(([name, roleId]) => ({ email: `${name}@x.com`, name, roleId, status: 'Active' })) } })
  settings({})
})

describe('which step', () => {
  it.each([[91, null], [90, 90], [89, 90], [31, 90], [30, 30], [8, 30], [7, 7], [1, 7], [0, 7], [-1, 'overdue'], [-400, 'overdue']])('%s days left gives %s', (left, step) => {
    const today = new Date(Date.UTC(2027, 5, 15) - Number(left) * 86_400_000).toISOString().slice(0, 10)
    expect(stepOf('2027-06-15', today, [90, 30, 7])).toBe(step)
  })

  it('counts days over month ends and 29 February', () => {
    expect(daysBetween('2028-02-28', '2028-03-01')).toBe(2)
    expect(daysBetween('2027-02-28', '2027-03-01')).toBe(1)
    expect(daysBetween('2027-12-31', '2028-01-01')).toBe(1)
  })

  it('is late only when 29 February is over in India', async () => {
    await duty({ dueDate: '2028-02-29' })
    await runLegalReminders(db as never, new Date('2028-02-29T18:29:59Z'))
    expect(steps()).toEqual([7])
    await runLegalReminders(db as never, new Date('2028-02-29T18:30:00Z'))
    expect(steps()).toEqual([7, 'overdue'])
    expect(rows('legal_reminders').map(row => row.sentOn)).toEqual(['2028-02-29', '2028-03-01'])
  })
})

describe('sent once', () => {
  it('when the job runs twice in parallel', async () => {
    await duty()
    await hearingOf('2027-03-01')
    await Promise.all([run('2027-02-28'), run('2027-02-28')])
    expect(rows('legal_reminders')).toHaveLength(2)
    expect(rows('crm_tasks')).toHaveLength(2)
    expect(rows('notifications')).toHaveLength(2)
  })

  it('does not reopen a finished task or an already read notice on the next runs', async () => {
    await duty()
    await run('2027-02-22')
    for (const [path, row] of [...docs]) if (/^(crm_tasks|notifications)\//.test(path)) docs.set(path, { ...row, status: 'Done', read: true })
    await run('2027-02-23')
    await run('2027-02-28')
    expect(rows('crm_tasks')).toMatchObject([{ status: 'Done' }])
    expect(rows('notifications')).toMatchObject([{ read: true }])
  })

  it('after days without a run, with the nearest step only', async () => {
    await duty()
    await run('2026-12-01')
    await run('2027-02-26')
    expect(steps()).toEqual([90, 7])
    await run('2027-05-01')
    await run('2027-05-02')
    expect(steps()).toEqual([90, 7, 'overdue'])
  })

  it('per hearing, when a case has two on one day', async () => {
    const caseId = await hearingOf('2027-01-10')
    await call(legalHearingSave, 'adm@x.com', { caseId, rev: 2, date: '2027-01-10' })
    expect(await run('2027-01-09')).toBe(2)
    expect(await run('2027-01-10')).toBe(0)
  })
})

describe('a moved date', () => {
  it('later: is quiet until its own first step, then reminds again', async () => {
    const id = await duty()
    await run('2027-02-25')
    await edit(id, 1, { dueDate: '2027-08-31' })
    expect(await run('2027-03-02')).toBe(0)
    expect(await run('2027-06-02')).toBe(1)
    expect(rows('legal_reminders').at(-1)).toMatchObject({ step: 90, date: '2027-08-31' })
  })

  it('earlier: gives the nearest step for the new date, or one overdue notice', async () => {
    const id = await duty()
    await run('2026-12-01')
    await edit(id, 1, { dueDate: '2026-12-08' })
    expect(await run('2026-12-02')).toBe(1)
    expect(steps()).toEqual([90, 7])
    await edit(id, 2, { dueDate: '2026-12-01' })
    expect(await run('2026-12-03')).toBe(1)
    expect(await run('2026-12-04')).toBe(0)
  })

  it('while the job is running: nothing goes out for the old date', async () => {
    const id = await duty()
    hooks.beforeCommit = () => docs.set(`legal_obligations/${id}`, { ...docs.get(`legal_obligations/${id}`)!, dueDate: '2027-12-31' })
    expect(await run('2027-02-28')).toBe(0)
    expect([...rows('crm_tasks'), ...rows('notifications')]).toEqual([])
  })
})

describe('finished records', () => {
  it('raise nothing: done, archived, closed, cancelled or with an outcome', async () => {
    await duty({ done: true })
    await duty({ archived: true })
    await hearingOf('2027-02-28', { status: 'closed' })
    await hearingOf('2027-02-28', { archived: true })
    for (const extra of [{ cancelled: true }, { outcome: 'Heard' }]) {
      const caseId = await hearingOf('2027-02-28')
      await call(legalHearingSave, 'adm@x.com', { caseId, rev: 2, hearingId: 'h1', date: '2027-02-28', ...extra })
    }
    expect(await run('2027-02-28')).toBe(0)
    expect(await run('2027-04-01')).toBe(0)
  })

  it('raises the step again with a new task when the obligation is reopened', async () => {
    const id = await duty()
    await run('2027-02-28')
    await edit(id, 1, { done: true })
    await edit(id, 2, { done: false })
    await run('2027-02-28')
    await run('2027-02-28')
    expect(steps()).toEqual([7, 7])
    expect(rows('crm_tasks').map(task => task.status)).toEqual(['Open', 'Open'])
  })

  it('remind again once reopened, without repeating a sent step', async () => {
    const id = await duty()
    await run('2027-01-30')
    await edit(id, 1, { done: true })
    await run('2027-02-25')
    await edit(id, 2, { done: false })
    await run('2027-02-26')
    expect(steps()).toEqual([30, 7])
  })
})

describe('restricted records', () => {
  it.each(['obligation', 'case'])('a %s gives a plain notice to named people and no task, late or not', async kind => {
    const id = kind === 'case' ? await hearingOf('2027-03-01', { restricted: true }) : await duty({ restricted: true })
    await restrict(id, ['mgr@x.com'], kind)
    await run('2027-02-28')
    await run('2027-03-02')
    expect(told()).toEqual(['mgr@x.com', 'mgr@x.com'])
    expect(rows('notifications').every(row => row.title === 'A legal reminder needs your attention')).toBe(true)
    expect(rows('crm_tasks')).toEqual([])
  })

  it('restricted while the job is running: no task and no words from it', async () => {
    const id = await duty()
    hooks.beforeCommit = () => docs.set(`legal_obligations/${id}`, { ...docs.get(`legal_obligations/${id}`)!, restricted: true, allowed: [] })
    await run('2027-02-28')
    expect(rows('crm_tasks')).toEqual([])
    expect(rows('notifications')).toMatchObject([{ toEmail: 'adm@x.com', title: 'A legal reminder needs your attention' }])
  })

  it('restricted between two steps: the later step no longer reaches the owner', async () => {
    const id = await duty()
    await run('2027-01-30')
    await restrict(id)
    await run('2027-02-28')
    expect(rows('crm_tasks')).toHaveLength(1)
    expect(rows('notifications').at(-1)).toMatchObject({ toEmail: 'adm@x.com', title: 'A legal reminder needs your attention' })
  })

  it('restricted after a reminder: the notice already sent no longer names it to people without access', async () => {
    const id = await duty()
    await run('2027-02-28')
    await restrict(id)
    expect(JSON.stringify(rows('notifications').filter(row => row.toEmail === 'mgr@x.com'))).not.toContain('Secret')
  })

  it('restricted after a reminder: no open task about it is left for other staff', async () => {
    const id = await duty()
    await run('2027-02-28')
    await restrict(id)
    expect(rows('crm_tasks').filter(row => row.status === 'Open' && row.archived !== true)).toEqual([])
  })
})

describe('task text', () => {
  it('never carries the title, court, number, purpose or record owner notes', async () => {
    await duty({ outcome: 'Secret outcome' })
    await hearingOf('2027-03-01', { court: 'Secret court', caseNumber: 'Secret 12' })
    await run('2027-02-28')
    await run('2027-03-02')
    expect(rows('crm_tasks')).toHaveLength(4)
    expect(JSON.stringify(rows('crm_tasks'))).not.toContain('Secret')
  })
})

describe('who is told', () => {
  it('each owner with access once, leaving out those without', async () => {
    await duty({ owners: ['mgr@x.com', ' MGR@x.com ', 'exe@x.com', 'who@x.com', 'mgr2@x.com'] })
    await run('2027-02-28')
    expect(told()).toEqual(['mgr@x.com', 'mgr2@x.com'])
    expect(rows('crm_tasks')).toMatchObject([{ execEmail: 'mgr@x.com', teamEmails: ['mgr@x.com', 'mgr2@x.com'] }])
  })

  it('admins, when the owners lost access, left or were never set', async () => {
    await duty({ owners: [] })
    await duty({ owners: ['mgr2@x.com'] })
    await duty()
    docs.set('hr_employees/e1', { email: 'MGR2@x.com', status: 'exited' })
    settings({ manageRoles: [] })
    await run('2027-02-28')
    expect(told()).toEqual(['adm@x.com', 'adm@x.com', 'adm@x.com'])
  })

  it('never an exited or deactivated admin; with nobody left it is sent once someone is there', async () => {
    await duty({ owners: [] })
    const access = docs.get('shared_documents/access')!
    docs.set('shared_documents/access', { doc: { ...access.doc, overrides: { 'adm@x.com': { status: 'Inactive' } } } })
    expect(await run('2027-02-27')).toBe(0)
    docs.set('shared_documents/access', access)
    expect(await run('2027-02-28')).toBe(1)
  })

  it('the business owner, who is always an admin even without an invite entry', async () => {
    await duty({ owners: [OWNER_EMAIL] })
    await run('2027-02-28')
    expect(told()).toEqual([OWNER_EMAIL])
  })

  it('still someone, when an owner address has a slash in it', async () => {
    // The real SDK throws on a path with an odd number of parts; the mock does not.
    const strict = { ...db, doc: (path: string) => { if (path.split('/').length % 2) throw new Error('not a document path'); return db.doc(path) } }
    const saved = await duty({ owners: ['a/b@x.com', 'mgr@x.com'] }).then(() => true, error => { expect(error.code).toBe('invalid-argument'); return false })
    if (!saved) return
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await runLegalReminders(strict as never, new Date('2027-02-28T09:00:00+05:30'))
    quiet.mockRestore()
    expect(told()).toEqual(['mgr@x.com'])
  })
})

describe('one bad record', () => {
  it('does not stop the others', async () => {
    docs.set('legal_obligations/bad', { status: 'open', dueDate: '2027-03-01' })
    await duty()
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(await run('2027-02-28')).toBe(1)
    quiet.mockRestore()
  })
})

describe('reminder settings', () => {
  const save = (reminderDays: unknown) => call(legalSettingsSave, 'adm@x.com', { version: 1, reminderDays, hearingDays: reminderDays })

  it('send one reminder per step when a step is given twice or out of order', async () => {
    await save([7, 30, 7, 30])
    await duty()
    await run('2027-01-30')
    await run('2027-02-28')
    expect(steps()).toEqual([30, 7])
  })

  it('take 0 and 365 and drop what is out of range', async () => {
    await save([0, 365, 366, -1, 1.5, '30', null])
    expect(docs.get('legal_settings/main')).toMatchObject({ reminderDays: [365, 0], hearingDays: [365, 0] })
    await duty()
    await run('2027-02-28')
    await run('2027-03-01')
    expect(steps()).toEqual([365, 0])
  })

  it('switch reminders off when empty', async () => {
    await save([])
    await duty()
    await hearingOf('2027-03-01')
    expect(await run('2027-02-28')).toBe(0)
    expect(await run('2027-03-05')).toBe(0)
  })

  it('refuses a list that is too long instead of dropping steps', async () => {
    const before = structuredClone(docs.get('legal_settings/main'))
    await expect(save([180, 120, 90, 60, 30, 7, 1])).rejects.toThrow()
    expect(docs.get('legal_settings/main')).toEqual(before)
  })
})
