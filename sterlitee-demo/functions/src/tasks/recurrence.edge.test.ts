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

const { occurrences, parseRecurrence } = await import('./recurrenceLib')
const { taskRecurrenceSave, taskRecurrenceList, runRecurrences } = await import('./recurrence')

beforeEach(() => {
  fake.reset()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  for (const [email, role] of [['adm@x.com', 'admin'], ['mgr@x.com', 'manager'], ['mg2@x.com', 'manager'], ['exe@x.com', 'executive'], ['two@x.com', 'executive']]) set(`allowlist/${email}`, { role })
  people(...STAFF)
  set('hr_employees/1', { email: 'exe@x.com', managerEmail: 'mgr@x.com' })
})

const definition = { title: 'Site check', frequency: 'daily', startDate: '2026-12-01', people: ['exe@x.com'] }
const save = (patch: object = {}, email = 'mgr@x.com') => run(taskRecurrenceSave, email, { ...definition, ...patch }) as Promise<{ id: string }>
const dates = () => paths('crm_tasks/').map(path => path.slice(-10))
const at = (iso: string) => runRecurrences(fake.db, new Date(iso))

describe('occurrences', () => {
  const schedule = (patch: object) => ({ frequency: 'daily' as const, interval: 1, startDate: '2026-01-01', endDate: '', time: '10:00', ...patch })

  it('keeps the newest 31 of 32 missed dates, and all of 31', () => {
    expect(occurrences(schedule({}), '2026-11-21', '2026-12-22')).toHaveLength(31)
    const capped = occurrences(schedule({}), '2026-11-20', '2026-12-22')
    expect([capped.length, capped[0], capped.at(-1)]).toEqual([31, '2026-11-22', '2026-12-22'])
  })

  it('makes nothing before the start or after the end, and includes both', () => {
    expect(occurrences(schedule({ startDate: '2026-12-23' }), '2026-12-01', '2026-12-22')).toEqual([])
    expect(occurrences(schedule({ startDate: '2026-12-20', endDate: '2026-12-20' }), '2026-12-01', '2026-12-22')).toEqual(['2026-12-20'])
    expect(occurrences(schedule({ endDate: '2026-12-20' }), '2026-12-20', '2026-12-22')).toEqual([])
  })

  it('uses 28 February outside a leap year, across a year end, every second month', () => {
    expect(occurrences(schedule({ frequency: 'monthly', interval: 2, startDate: '2026-12-31' }), '2026-12-01', '2027-06-30')).toEqual(['2026-12-31', '2027-02-28', '2027-04-30', '2027-06-30'])
    expect(occurrences(schedule({ frequency: 'yearly', startDate: '2096-02-29' }), '2096-03-01', '2104-02-29')).toContain('2100-02-28')
  })
})

describe('parseRecurrence', () => {
  it.each([
    ['no title', { title: '  ' }], ['unknown frequency', { frequency: 'hourly' }], ['interval 0', { interval: 0 }], ['interval 366', { interval: 366 }],
    ['half an interval', { interval: 1.5 }], ['text interval', { interval: '2' }], ['impossible date', { startDate: '2026-02-30' }], ['no date', { startDate: null }],
    ['end before start', { endDate: '2026-11-30' }], ['bad end', { endDate: 7 }], ['24:00', { time: '24:00' }], ['short time', { time: '9:00' }],
    ['nobody', { people: [] }], ['blank people', { people: [' ', null] }], ['people as text', { people: 'exe@x.com' }],
    ['21 people', { people: Array.from({ length: 21 }, (_, index) => `p${index}@x.com`) }], ['lead path', { leadId: 'a/b' }],
  ])('refuses %s', (_name, patch) => {
    expect(parseRecurrence({ ...definition, ...patch }).ok).toBe(false)
  })

  it('accepts each limit, and folds repeated people', () => {
    expect(parseRecurrence({ ...definition, interval: 365, time: '23:59', endDate: '2026-12-01', people: Array.from({ length: 20 }, (_, index) => `p${index}@x.com`) }).ok).toBe(true)
    expect(parseRecurrence({ ...definition, people: ['Exe@X.com ', 'exe@x.com'] })).toMatchObject({ value: { people: ['exe@x.com'] } })
  })
})

describe('the hourly job', () => {
  it('makes one task when two runs overlap', async () => {
    await save()
    const made = await Promise.all([at('2026-12-22T06:00:00Z'), at('2026-12-22T06:00:00Z')])
    expect(made.sort()).toEqual([0, 1])
    expect(dates()).toEqual(['2026-12-22'])
  })

  it('changes date at India midnight, not UTC midnight', async () => {
    await save()
    await at('2026-12-22T18:29:59Z')
    expect(dates()).toEqual(['2026-12-22'])
    await at('2026-12-22T18:30:00Z')
    expect(dates()).toEqual(['2026-12-22', '2026-12-23'])
    await at('2026-12-23T00:00:00Z')
    expect(dates()).toHaveLength(2)
  })

  it('starts on the India date of creation just after India midnight', async () => {
    vi.setSystemTime(new Date('2026-12-22T19:00:00Z'))
    await save()
    await at('2026-12-22T19:00:00Z')
    expect(dates()).toEqual(['2026-12-23'])
  })

  it('stores an early India time on the day before in UTC', async () => {
    const { id } = await save({ time: '00:15' })
    await at('2026-12-22T06:00:00Z')
    expect(row(`crm_tasks/rec-${id}-2026-12-22`)).toMatchObject({ start: '2026-12-21T18:45:00.000Z', end: '2026-12-21T19:15:00.000Z' })
  })

  it('does not remake a task that was closed or archived', async () => {
    const { id } = await save()
    await at('2026-12-22T06:00:00Z')
    Object.assign(row(`crm_tasks/rec-${id}-2026-12-22`), { status: 'Done', archived: true })
    row(`task_recurrences/${id}`).lastDate = '2026-12-21'
    await at('2026-12-22T07:00:00Z')
    expect(row(`crm_tasks/rec-${id}-2026-12-22`)).toMatchObject({ status: 'Done', archived: true })
  })

  it('sees a pause saved while it was running', async () => {
    const { id } = await save()
    fake.hooks.beforeCommit = () => set(`task_recurrences/${id}`, { ...row(`task_recurrences/${id}`), paused: true })
    await at('2026-12-22T06:00:00Z')
    expect(dates()).toEqual([])
  })

  it('carries on past a broken definition', async () => {
    set('task_recurrences/0broken', { title: 'x', lastDate: '2026-12-01', paused: false })
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await save()
    await at('2026-12-22T06:00:00Z')
    quiet.mockRestore()
    expect(dates()).toEqual(['2026-12-22'])
  })

  it.each([['archived', { archived: true }], ['archived as 1', { archived: 1 }], ['deleted', undefined]])('stops for a lead that is %s, and does not backfill once it is back', async (_name, gone) => {
    set('crm_leads/L1', { name: 'Test Lead' })
    await save({ leadId: 'L1' })
    if (gone) set('crm_leads/L1', { name: 'Test Lead', ...gone })
    else fake.docs.delete('crm_leads/L1')
    await at('2026-12-24T06:00:00Z')
    expect(dates()).toEqual([])
    set('crm_leads/L1', { name: 'Test Lead' })
    await at('2026-12-25T06:00:00Z')
    expect(dates()).toEqual(['2026-12-25'])
  })
})

describe('people who left', () => {
  it('skips only them', async () => {
    const { id } = await save({ people: ['exe@x.com', 'two@x.com'] })
    set('hr_employees/1', { email: 'Exe@X.com', status: 'exited' })
    await at('2026-12-22T06:00:00Z')
    expect(row(`crm_tasks/rec-${id}-2026-12-22`)).toMatchObject({ execEmail: 'two@x.com', exec: 'two', teamEmails: ['two@x.com'] })
  })

  it('counts a deactivated sign-in as left', async () => {
    const { id } = await save()
    people(...STAFF.slice(0, 2), user('exe@x.com', 'executive', 'Inactive'))
    await at('2026-12-22T06:00:00Z')
    expect(row(`crm_tasks/rec-${id}-2026-12-22`).teamEmails).toEqual(['adm@x.com'])
  })

  it('does not fall back to an admin HR records as exited', async () => {
    const { id } = await save()
    people(user('old@x.com', 'admin'), ...STAFF)
    set('hr_employees/1', { email: 'exe@x.com', status: 'exited' })
    set('hr_employees/2', { email: 'old@x.com', status: 'exited' })
    await at('2026-12-22T06:00:00Z')
    expect(row(`crm_tasks/rec-${id}-2026-12-22`).teamEmails).toEqual(['adm@x.com'])
  })

  it('keeps the dates due while there is no admin to give them to', async () => {
    await save()
    people(user('exe@x.com', 'executive', 'Inactive'))
    await at('2026-12-22T06:00:00Z')
    expect(dates()).toEqual([])
    people(...STAFF)
    await at('2026-12-23T06:00:00Z')
    expect(dates()).toEqual(['2026-12-22', '2026-12-23'])
  })
})

describe('saving a definition', () => {
  it.each(REFUSED)('refuses a caller who is %s', async (_name, auth, code) => {
    await expect((taskRecurrenceSave as unknown as Fn)({ auth, data: definition })).rejects.toMatchObject({ code })
    await expect((taskRecurrenceList as unknown as Fn)({ auth })).rejects.toMatchObject({ code })
    expect(paths('task_recurrences/')).toEqual([])
  })

  it('refuses an old, missing or text version, and lets one of two parallel edits win', async () => {
    const { id } = await save()
    for (const version of [0, undefined, '1', 2]) await expect(save({ id, version })).rejects.toMatchObject({ code: 'aborted' })
    const results = await Promise.allSettled([save({ id, version: 1, title: 'A' }), save({ id, version: 1, title: 'B' }, 'adm@x.com')])
    expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(row(`task_recurrences/${id}`)).toMatchObject({ version: 2, createdBy: 'mgr@x.com' })
  })

  it('refuses an unknown id, a path, an empty request, an unknown lead and an unknown type', async () => {
    await expect(save({ id: 'nope', version: 1 })).rejects.toMatchObject({ code: 'not-found' })
    await expect(save({ id: 'a/b' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(run(taskRecurrenceSave, 'mgr@x.com', null)).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(save({ leadId: 'nope' })).rejects.toMatchObject({ code: 'not-found' })
    await expect(save({ kind: 'party' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })

  it('does not let the browser set the server fields', async () => {
    const { id } = await save({ lastDate: '2020-01-01', createdBy: 'two@x.com', version: 9 })
    expect(row(`task_recurrences/${id}`)).toMatchObject({ lastDate: '2026-12-21', createdBy: 'mgr@x.com', version: 1 })
  })

  it('does not backfill when an edit moves the start back', async () => {
    const { id } = await save({ startDate: '2026-12-30' })
    await at('2026-12-22T06:00:00Z')
    await save({ id, version: 1, startDate: '2026-12-01' })
    await at('2026-12-23T06:00:00Z')
    expect(dates()).toEqual(['2026-12-23'])
  })

  it('makes no second task when paused and resumed on one day', async () => {
    const { id } = await save()
    await at('2026-12-22T06:00:00Z')
    await save({ id, version: 1, paused: true })
    await save({ id, version: 2 })
    expect(await at('2026-12-22T08:00:00Z')).toBe(0)
  })

  it('shows a team-only manager their own definitions, and an admin all', async () => {
    set('shared_documents/crm_settings', { doc: { security: { teamOnlyRoles: ['manager'] } } })
    const { id } = await save()
    await expect(run(taskRecurrenceList, 'mg2@x.com', {})).resolves.toEqual({ recurrences: [] })
    await expect(save({ id, version: 1 }, 'mg2@x.com')).rejects.toMatchObject({ code: 'not-found' })
    expect((await run(taskRecurrenceList, 'adm@x.com', {})).recurrences).toHaveLength(1)
  })
})
