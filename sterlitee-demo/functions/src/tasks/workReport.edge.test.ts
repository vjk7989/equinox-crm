import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from '../marketing/mktFirestore.testutil'

vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('../marketing/mktFirestore.testutil')).firestoreMock)
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (first: unknown, second?: unknown) => second ?? first }
})

const { workReportSave, workReportList } = await import('./workReport')

type Data = Record<string, unknown>
const set = (path: string, data: Data) => void fake.docs.set(path, data)
const save = (email: string, data: unknown = { done: 'Work' }, token: object = {}) => fake.call(workReportSave, email, data, token)
const list = (email: string, data: Data = {}, token: object = {}) => fake.call(workReportList, email, { from: '2026-12-01', to: '2026-12-31', ...data }, token)
const who = async (email: string, data: Data = {}): Promise<string[]> => (await list(email, data)).reports.map((report: { email: string }) => report.email)
const employee = (id: string, email: unknown, managerEmail: unknown, status = 'confirmed') => set(`hr_employees/${id}`, { email, managerEmail, status })
const report = (email: string, date: string) => set(`work_reports/${email}_${date}`, { email, date, done: 'd', pending: '', version: 1, submittedAt: '', updatedAt: '', revisions: [] })
const code = (value: string) => expect.objectContaining({ code: value })

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-21T06:00:00Z') })
  fake.docs.clear()
  fake.hooks.beforeCommit = undefined
  fake.hooks.retries = 0
  set('allowlist/adm@x.com', { role: 'admin' })
  set('allowlist/hr@x.com', { role: 'hr' })
  set('allowlist/desk@x.com', { role: 'gre-desk' })
  for (const email of ['boss@x.com', 'lead@x.com', 'exe@x.com', 'other@x.com']) set(`allowlist/${email}`, { role: 'executive' })
})
afterEach(() => void vi.useRealTimers())

describe('saving', () => {
  it('ignores an email, id or author in the request', async () => {
    const { id } = await save('Exe@X.com', { done: 'Mine', email: 'other@x.com', id: 'other@x.com_2026-12-21', version: 9, revisions: ['x'] })
    expect(id).toBe('exe@x.com_2026-12-21')
    expect(fake.rowsOf('work_reports')).toHaveLength(1)
    expect(fake.docs.get(`work_reports/${id}`)).toMatchObject({ email: 'exe@x.com', version: 1, revisions: [] })
  })
  it('keeps one report from two first saves at once, and refuses the loser', async () => {
    const results = await Promise.allSettled([save('exe@x.com', { done: 'A' }), save('exe@x.com', { done: 'B' })])
    expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(results.find(result => result.status === 'rejected')).toMatchObject({ reason: code('aborted') })
    expect(fake.rowsOf('work_reports')).toHaveLength(1)
  })
  it('refuses the loser of two edits at once and loses no text', async () => {
    await save('exe@x.com', { done: 'First' })
    const results = await Promise.allSettled([save('exe@x.com', { done: 'A', version: 1 }), save('exe@x.com', { done: 'B', version: 1 })])
    expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(fake.rowsOf('work_reports')[0]).toMatchObject({ version: 2, revisions: [{ done: 'First' }] })
  })
  it('retries when a rival edit lands before the commit', async () => {
    await save('exe@x.com', { done: 'First' })
    const path = 'work_reports/exe@x.com_2026-12-21'
    fake.hooks.beforeCommit = () => set(path, { ...fake.docs.get(path), done: 'Rival', version: 2 })
    await expect(save('exe@x.com', { done: 'Mine', version: 1 })).rejects.toMatchObject({ code: 'aborted' })
    expect(fake.hooks.retries).toBe(1)
    expect(fake.docs.get(path)).toMatchObject({ done: 'Rival', version: 2 })
  })
  it.each([[undefined], [null], [0], [2], ['1'], [NaN]])('refuses version %j against 1', async version => {
    await save('exe@x.com')
    await expect(save('exe@x.com', { done: 'x', version })).rejects.toMatchObject({ code: 'aborted' })
  })
  it('keeps every earlier text in order', async () => {
    for (const [index, done] of ['One', 'Two', 'Three'].entries()) await save('exe@x.com', { done, pending: `p${index}`, version: index })
    expect(fake.rowsOf('work_reports')[0]).toMatchObject({ done: 'Three', version: 3, revisions: [{ done: 'One', pending: 'p0' }, { done: 'Two', pending: 'p1' }] })
    expect((await list('exe@x.com')).reports[0]).toMatchObject({ version: 3, edits: 2 })
  })
  it.each([[{ done: 'x'.repeat(4000), pending: 'y'.repeat(4000) }, true], [{ done: ` ${'x'.repeat(4000)} ` }, true], [{ done: 'x'.repeat(4001) }, false], [{ done: 'x', pending: 'y'.repeat(4001) }, false]])('limits text (case %#)', async (data, ok) => {
    if (ok) await expect(save('exe@x.com', data)).resolves.toHaveProperty('id')
    else await expect(save('exe@x.com', data)).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it.each([[null], [{}], ['text'], [{ done: '' }], [{ done: ' \n' }], [{ done: 5 }], [{ done: ['x'] }]])('refuses %j', async data => {
    await expect(save('exe@x.com', data)).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(fake.rowsOf('work_reports')).toEqual([])
  })
})

// Only today, yesterday and the future are pinned; how far back is about to be a setting.
describe('dates', () => {
  it('turns over at midnight IST', async () => {
    vi.setSystemTime(new Date('2026-12-31T18:29:59Z'))
    expect((await save('exe@x.com')).id).toBe('exe@x.com_2026-12-31')
    await expect(save('exe@x.com', { done: 'x', date: '2027-01-01' })).rejects.toMatchObject({ code: 'invalid-argument' })
    vi.setSystemTime(new Date('2026-12-31T18:30:00Z'))
    expect((await save('exe@x.com')).id).toBe('exe@x.com_2027-01-01')
    expect((await save('exe@x.com', { done: 'late', date: '2026-12-31', version: 1 })).id).toBe('exe@x.com_2026-12-31')
  })
  it.each([['2028-03-01T06:00:00Z', '2028-02-29'], ['2027-03-01T06:00:00Z', '2027-02-28']])('yesterday of %s is %s', async (now, date) => {
    vi.setSystemTime(new Date(now))
    expect((await save('exe@x.com', { done: 'x', date })).id).toBe(`exe@x.com_${date}`)
  })
  it.each(['2026-12-22', '2027-12-21', '2026-02-30', '21-12-2026', '2026-12-21T00:00:00Z', '2026-12-21/x', 20261221, null])('refuses %j', async date => {
    await expect(save('exe@x.com', { done: 'x', date })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})

describe('who can read', () => {
  beforeEach(() => {
    for (const email of ['boss@x.com', 'lead@x.com', 'exe@x.com', 'other@x.com']) report(email, '2026-12-20')
    employee('1', 'lead@x.com', 'boss@x.com')
    employee('2', ' Exe@X.com ', 'LEAD@x.com')
    employee('3', 'other@x.com', '')
  })
  it('a manager reads direct reports, not reports of reports', async () => {
    expect(await who('boss@x.com')).toEqual(['boss@x.com', 'lead@x.com'])
    expect(await who('lead@x.com')).toEqual(['exe@x.com', 'lead@x.com'])
    expect(await who('exe@x.com')).toEqual(['exe@x.com'])
    await expect(list('boss@x.com', { email: 'exe@x.com' })).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it('follows a manager change at once, for old reports too', async () => {
    employee('2', 'exe@x.com', 'other@x.com')
    expect(await who('lead@x.com')).toEqual(['lead@x.com'])
    expect(await who('other@x.com')).toEqual(['exe@x.com', 'other@x.com'])
  })
  it('an old exited record gives the former manager nothing', async () => {
    employee('4', 'exe@x.com', 'boss@x.com', 'exited')
    expect(await who('boss@x.com')).toEqual(['boss@x.com', 'lead@x.com'])
  })
  it('blank and junk HR emails match nobody', async () => {
    employee('5', '', 'lead@x.com')
    employee('6', undefined, 'lead@x.com')
    employee('7', 5, 'lead@x.com')
    employee('8', 'other@x.com', null)
    expect((await list('lead@x.com')).team).toEqual(['exe@x.com'])
    expect(await who('other@x.com', { team: '  ', email: ' ' })).toEqual(['other@x.com'])
  })
  it('a cycle or a person as their own manager widens nothing', async () => {
    employee('9', 'boss@x.com', 'lead@x.com')
    employee('3', 'other@x.com', 'other@x.com')
    expect(await who('lead@x.com')).toEqual(['boss@x.com', 'exe@x.com', 'lead@x.com'])
    expect(await who('boss@x.com')).toEqual(['boss@x.com', 'lead@x.com'])
    expect(await list('other@x.com')).toMatchObject({ team: [], reports: [{ email: 'other@x.com' }] })
  })
  it('admin reads all, including someone with no HR record; HR alone does not', async () => {
    report('gone@x.com', '2026-12-20')
    expect(await who('adm@x.com')).toEqual(['boss@x.com', 'exe@x.com', 'gone@x.com', 'lead@x.com', 'other@x.com'])
    expect(await who('hr@x.com')).toEqual([])
    expect(await who('adm@x.com', { team: ' LEAD@x.com ', email: 'EXE@x.com' })).toEqual(['exe@x.com'])
  })
})

describe('ranges', () => {
  it('counts both ends and allows 31 days, not 32', async () => {
    for (const date of ['2026-11-30', '2026-12-01', '2026-12-31', '2027-01-01']) report('exe@x.com', date)
    expect((await list('exe@x.com')).reports.map((item: { date: string }) => item.date)).toEqual(['2026-12-31', '2026-12-01'])
    await expect(list('exe@x.com', { from: '2026-11-30' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('allows a single day', async () => {
    report('exe@x.com', '2026-12-20')
    expect(await who('exe@x.com', { from: '2026-12-20', to: '2026-12-20' })).toEqual(['exe@x.com'])
  })
  it.each([[{ from: '2026-12-21', to: '2026-12-20' }], [{ from: '2026-12-31', to: '2026-01-01' }], [{ from: undefined }], [{ to: '' }], [{ from: '2026-02-30' }], [{ to: 5 }]])('refuses %j', async data => {
    await expect(list('adm@x.com', data)).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})

describe('sign-in', () => {
  it.each([
    ['a password-only account through Google', 'adm@x.com', { passwordOnly: true, firebase: { sign_in_provider: 'google.com' } }, 'permission-denied'],
    ['a customer portal token', 'adm@x.com', { portalCustomerId: 'c1' }, 'permission-denied'],
    ['a partner portal token', 'adm@x.com', { portalPartnerId: 'p1' }, 'permission-denied'],
    ['a desk account', 'desk@x.com', { firebase: { sign_in_provider: 'custom' } }, 'permission-denied'],
    ['an unverified email', 'adm@x.com', { email_verified: false }, 'unauthenticated'],
    ['someone not invited', 'stranger@x.com', {}, 'permission-denied'],
  ])('refuses %s', async (_name, email, token, expected) => {
    await expect(save(email, { done: 'x' }, token)).rejects.toMatchObject({ code: expected })
    await expect(list(email, {}, token)).rejects.toMatchObject({ code: expected })
    expect(fake.rowsOf('work_reports')).toEqual([])
  })
  it('refuses no sign-in, and allows a password-only account through its password', async () => {
    await expect((workReportSave as unknown as (request: unknown) => Promise<unknown>)({ data: { done: 'x' } })).rejects.toMatchObject({ code: 'unauthenticated' })
    await expect(save('exe@x.com', { done: 'x' }, { passwordOnly: true, firebase: { sign_in_provider: 'password' } })).resolves.toHaveProperty('id')
  })
})
