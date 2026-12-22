import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from '../collection.testutil'

const summary = vi.fn()
vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('../collection.testutil')).firestoreMock)
vi.mock('firebase-admin/storage', async () => (await import('../collection.testutil')).storageMock)
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_: unknown, run: unknown) => run }))
vi.mock('./summary', () => ({ buildSummary: summary }))

const { reportScheduleList, reportScheduleSave, runReports } = await import('./reports')
const { isDue, parseSchedule, toCsv } = await import('./reportLib')

const base = { name: 'Weekly sales', blocks: ['sales'], format: 'csv', frequency: 'daily', time: '08:00', recipients: ['Mgr@x.com', 'gone@x.com', 'left@x.com'], enabled: true }
const now = new Date('2026-12-22T04:00:00Z') // 09:30 in India
const set = (path: string, value: object) => fake.docs.set(path, value)
const under = (name: string) => [...fake.docs].filter(([path]) => path.startsWith(`${name}/`)).map(([, value]) => value)
const settings = (doc: object = {}) => set('shared_documents/crm_settings', { doc: { mail: { enabled: true }, ...doc } })

beforeEach(() => {
  fake.reset()
  summary.mockReset().mockResolvedValue({ capped: false, sales: [{ days: 30, bookings: 2, valuePaise: 500 }] })
  settings()
  set('report_schedules/S1', parseSchedule(base))
  set('allowlist/mgr@x.com', { role: 'manager' })
  set('allowlist/left@x.com', { role: 'manager' })
  set('hr_employees/1', { email: 'left@x.com', status: 'exited' })
})

describe('scheduled reports', () => {
  it('queues once a day, only for people who still have access, and logs the export', async () => {
    await runReports(fake.db, now)
    fake.docs.delete('report_runs/S1_2026-12-22')
    await runReports(fake.db, now)
    expect(under('mail_outbox')).toMatchObject([{ to: 'mgr@x.com', staff: true, status: 'queued', attachment: { contentType: 'text/csv' } }])
    // One allowed export, and one refusal for each person who has no access.
    expect(under('export_log').map(row => [row.by, row.dataset, row.rows, row.permitted]).sort()).toEqual([
      ['gone@x.com', 'report-sales', 0, false], ['left@x.com', 'report-sales', 0, false], ['mgr@x.com', 'report-sales', 1, true],
    ])
    expect(under('report_runs')).toMatchObject([{ skipped: [{ email: 'gone@x.com' }, { email: 'left@x.com' }] }])
  })

  it('refuses a role the export settings leave out, and logs that', async () => {
    settings({ security: { exportRoles: { 'report-sales': [] } } })
    await runReports(fake.db, now)
    expect(under('mail_outbox')).toEqual([])
    expect(under('export_log').map(row => [row.by, row.permitted]).sort()).toEqual([['gone@x.com', false], ['left@x.com', false], ['mgr@x.com', false]])
  })

  it('does nothing while email is off', async () => {
    settings({ mail: { enabled: false } })
    await runReports(fake.db, now)
    expect(summary).not.toHaveBeenCalled()
    expect(under('report_runs')).toEqual([])
  })

  it('is due by India date and time', () => {
    const schedule = parseSchedule(base)
    expect(isDue(schedule, Date.parse('2026-12-22T02:29:00Z'))).toBe(false)
    expect(isDue(schedule, Date.parse('2026-12-22T02:30:00Z'))).toBe(true)
    expect(isDue({ ...schedule, frequency: 'weekly', weekday: 2 }, now.getTime())).toBe(true)
    expect(isDue({ ...schedule, frequency: 'monthly', monthDay: 1 }, now.getTime())).toBe(false)
    expect(isDue({ ...schedule, createdAt: now.getTime() }, now.getTime())).toBe(false)
    expect(() => parseSchedule({ ...base, time: '8am' })).toThrow()
  })

  it('keeps a spreadsheet from running a cell', () => {
    expect(toCsv('=1+1', [], 'f').toString()).toContain('"\'=1+1"')
  })
})

describe('changing and listing schedules', () => {
  const call = (fn: unknown, data: object = {}) => (fn as (request: unknown) => Promise<any>)({ auth: { uid: 'u', token: { email: 'adm@x.com', email_verified: true } }, data })
  beforeEach(() => set('allowlist/adm@x.com', { role: 'admin' }))

  it('refuses to stop a schedule from a screen that has not seen the latest edit', async () => {
    const { id, version } = await call(reportScheduleSave, base)
    await call(reportScheduleSave, { ...base, id, version, name: 'Edited' })
    await expect(call(reportScheduleSave, { ...base, id, version, enabled: false })).rejects.toMatchObject({ code: 'aborted' })
    expect(fake.docs.get(`report_schedules/${id}`)).toMatchObject({ name: 'Edited', enabled: true, version: 2 })
    await call(reportScheduleSave, { ...base, id, version: 2, enabled: false })
    expect(fake.docs.get(`report_schedules/${id}`)).toMatchObject({ enabled: false, version: 3 })
  })

  it('saves a schedule made before versions', async () => {
    await call(reportScheduleSave, { ...base, id: 'S1', enabled: false })
    expect(fake.docs.get('report_schedules/S1')).toMatchObject({ enabled: false, version: 1 })
  })

  it('returns the last five runs, newest first, with who was skipped for having left', async () => {
    for (let day = 10; day < 16; day += 1) set(`report_runs/S1_2026-12-${day}`, { scheduleId: 'S1', date: `2026-12-${day}`, at: 'x', skipped: [] })
    set('report_runs/S2_2026-12-22', { scheduleId: 'S2', date: '2026-12-22', at: 'x', skipped: [] })
    await runReports(fake.db, now)
    const { schedules } = await call(reportScheduleList)
    expect(schedules[0].runs.map((run: { date: string }) => run.date)).toEqual(['2026-12-22', '2026-12-15', '2026-12-14', '2026-12-13', '2026-12-12'])
    expect(schedules[0].runs[0].skipped).toEqual([{ email: 'gone@x.com', reason: 'no access' }, { email: 'left@x.com', reason: 'left' }])
  })
})
