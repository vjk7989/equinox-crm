import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createFake, authed } from '../phase4/testKit'

const fake = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import('../phase4/testKit').createFake> }))
vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async original => ({ ...(await original<object>()), getFirestore: () => fake.current!.db }))
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (first: unknown, second?: unknown) => second ?? first }
})

const { workReportSave, workReportList } = await import('./workReport')
const { mayFile, reportsOf } = await import('./workReportLib')

const call = (fn: unknown, email: string, data: unknown) => (fn as (request: unknown) => Promise<any>)({ auth: authed(email), data })
const save = (email: string, data: object = {}) => call(workReportSave, email, { done: 'Called 5 leads', ...data })
const list = (email: string, data: object = {}) => call(workReportList, email, { from: '2026-12-01', to: '2026-12-31', ...data })
const who = async (email: string, data: object = {}) => (await list(email, data)).reports.map((report: any) => report.email)

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-20T20:00:00Z') }) // already 21 December in India
  fake.current = createFake()
  const set = (path: string, data: Record<string, unknown>) => void fake.current!.docs.set(path, data)
  set('allowlist/adm@x.com', { role: 'admin' })
  for (const email of ['lead@x.com', 'exe@x.com', 'other@x.com']) set(`allowlist/${email}`, { role: 'executive' })
  set('hr_employees/1', { email: 'Exe@x.com', managerEmail: 'Lead@x.com', status: 'confirmed' })
  set('hr_employees/2', { email: 'other@x.com', managerEmail: 'lead@x.com', status: 'exited' })
  set('hr_employees/3', { email: 'other@x.com', managerEmail: 'adm@x.com', status: 'confirmed' })
})

describe('workReportLib', () => {
  it('allows today and yesterday only', () => {
    expect(['2026-12-21', '2026-12-20', '2026-12-19', '2026-12-22'].map(day => mayFile(day, '2026-12-21'))).toEqual([true, true, false, false])
  })
  it('takes the current HR record over an exited one', () => {
    const rows = [{ email: 'a@x', managerEmail: 'm@x', status: 'exited' }, { email: 'a@x', managerEmail: 'n@x' }]
    expect([reportsOf(rows, 'm@x').size, reportsOf(rows, 'n@x').size]).toEqual([0, 1])
  })
})

describe('workReportSave', () => {
  it('files one own report a day in India time, keeping earlier text', async () => {
    const { id } = await save('exe@x.com', { email: 'other@x.com', pending: 'Follow up' })
    expect(id).toBe('exe@x.com_2026-12-21')
    await expect(save('exe@x.com')).rejects.toMatchObject({ code: 'aborted' })
    await save('exe@x.com', { done: 'Called 6 leads', version: 1 })
    expect(fake.current!.docs.get(`work_reports/${id}`)).toMatchObject({ email: 'exe@x.com', done: 'Called 6 leads', version: 2, revisions: [{ done: 'Called 5 leads', pending: 'Follow up' }] })
  })
  it.each([[{ done: '  ' }], [{ done: 'x'.repeat(4001) }], [{ date: '2026-12-19' }], [{ date: '2026-12-22' }], [{ date: '2026-02-30' }]])('refuses %j', async data => {
    await expect(save('exe@x.com', data)).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('refuses someone not on the invite list', async () => {
    await expect(save('stranger@x.com')).rejects.toMatchObject({ code: 'permission-denied' })
  })
})

describe('history', () => {
  it('keeps the newest 30 earlier versions and counts the dropped ones', async () => {
    await save('exe@x.com', { done: 'v1' })
    for (let version = 1; version <= 32; version += 1) await save('exe@x.com', { done: `v${version + 1}`, version })
    const [stored] = [...fake.current!.docs.entries()].filter(([path]) => path.startsWith('work_reports/')).map(([, data]) => data as { revisions: { done: string }[]; droppedRevisions: number })
    expect(stored.revisions).toHaveLength(30)
    expect(stored.revisions[0].done).toBe('v3')
    expect(stored.droppedRevisions).toBe(2)
  })
})

describe('edit window', () => {
  const setDays = (reportDaysBack: unknown) => void fake.current!.docs.set('shared_documents/crm_settings', { doc: { tasks: { reportDaysBack } } })
  it('follows the admin setting, 0 to 31, else 1', async () => {
    setDays(0)
    await expect(save('exe@x.com', { date: '2026-12-20' })).rejects.toMatchObject({ code: 'invalid-argument' })
    setDays(31)
    await expect(save('exe@x.com', { date: '2026-11-20' })).resolves.toBeDefined()
    setDays(32)
    await expect(save('exe@x.com', { date: '2026-12-19' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})

describe('workReportList', () => {
  beforeEach(async () => {
    for (const email of ['lead@x.com', 'exe@x.com', 'other@x.com']) await save(email)
  })
  it('shows a person their own, a manager their team, an admin everyone', async () => {
    expect(await who('exe@x.com')).toEqual(['exe@x.com'])
    expect(await who('lead@x.com')).toEqual(['exe@x.com', 'lead@x.com'])
    expect(await who('adm@x.com')).toEqual(['exe@x.com', 'lead@x.com', 'other@x.com'])
    expect((await list('lead@x.com')).team).toEqual(['exe@x.com'])
  })
  it('gives the earlier texts to whoever may read the report, and to nobody else', async () => {
    await save('exe@x.com', { done: 'Again', version: 1 })
    for (const reader of ['exe@x.com', 'lead@x.com', 'adm@x.com']) {
      const row = (await list(reader, { email: 'exe@x.com' })).reports[0]
      expect(row.revisions).toMatchObject([{ done: expect.any(String) }])
      expect(row.done).toBe('Again')
    }
    expect((await list('other@x.com')).reports.map((row: { email: string }) => row.email)).toEqual(['other@x.com'])
    await expect(list('other@x.com', { email: 'exe@x.com' })).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it('filters by person, team and date', async () => {
    expect(await who('adm@x.com', { email: 'other@x.com' })).toEqual(['other@x.com'])
    expect(await who('adm@x.com', { team: 'lead@x.com' })).toEqual(['exe@x.com', 'lead@x.com'])
    expect(await who('adm@x.com', { from: '2026-12-01', to: '2026-12-20' })).toEqual([])
  })
  it('refuses another person, another team and a long range', async () => {
    await expect(list('exe@x.com', { email: 'lead@x.com' })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(list('exe@x.com', { team: 'lead@x.com' })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(list('adm@x.com', { from: '2026-11-01' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})
