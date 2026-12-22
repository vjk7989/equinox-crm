// R6.3 edges: access at the moment of sending, one send a day, India calendar edges, file contents, the export log.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from '../collection.testutil'

const summary = vi.fn()
const files = vi.hoisted(() => ({ saved: new Map<string, { text: string; type: string }>(), failFor: '' }))
vi.mock('../options', () => ({}))
vi.mock('../gmailApi', () => ({ sendMail: () => { throw new Error('no live mail') } }))
vi.mock('firebase-admin/firestore', async () => (await import('../collection.testutil')).firestoreMock)
vi.mock('firebase-admin/storage', () => ({
  getStorage: () => ({ bucket: () => ({ file: (path: string) => ({
    save: async (body: Buffer, options: { contentType: string }) => {
      if (files.failFor && path.includes(files.failFor)) throw new Error('storage down')
      files.saved.set(path, { text: body.toString('utf8'), type: options.contentType })
    },
    download: async () => [Buffer.from(files.saved.get(path)?.text ?? '')],
  }) }) }),
}))
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_: unknown, run: unknown) => run }))
vi.mock('./summary', () => ({ buildSummary: summary }))

const { reportScheduleList, reportScheduleSave, runReports } = await import('./reports')
const { isDue, parseSchedule, tablesOf, toCsv, toPdf } = await import('./reportLib')
const { processMail } = await import('../mailSend')
const { emailKey } = await import('../mailLib')

const base = { name: 'Weekly sales', blocks: ['sales'], format: 'csv', frequency: 'daily', time: '08:00', recipients: ['mgr@x.com'], enabled: true }
const now = new Date('2026-12-22T04:00:00Z') // 09:30 in India
const TICK = 15 * 60_000
const set = (path: string, value: object) => fake.docs.set(path, value)
const under = (name: string) => [...fake.docs].filter(([path]) => path.startsWith(`${name}/`)).map(([, value]) => value)
const settings = (doc: object = {}) => set('shared_documents/crm_settings', { doc: { mail: { enabled: true }, ...doc } })
const schedule = (extra: object = {}, id = 'S1') => set(`report_schedules/${id}`, parseSchedule({ ...base, ...extra }))
const SALES = [{ days: 30, bookings: 2, valuePaise: 500 }]

beforeEach(() => {
  fake.reset()
  files.saved.clear()
  files.failFor = ''
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  summary.mockReset().mockResolvedValue({ capped: false, sales: SALES })
  settings()
  schedule()
  set('allowlist/mgr@x.com', { role: 'manager' })
})

describe('access at each send', () => {
  it('builds with the role held at the send, not the one held when the schedule was made', async () => {
    await runReports(fake.db, now)
    set('allowlist/mgr@x.com', { role: 'executive' })
    await runReports(fake.db, new Date(now.getTime() + 24 * 3600_000))
    expect(summary.mock.calls.map(([, actor]) => actor)).toMatchObject([{ role: 'manager', isAdmin: false }, { role: 'executive', isAdmin: false }])
    expect(summary.mock.calls[0][3]).toEqual(['sales'])
  })

  it.each([
    ['taken off the invite list', () => fake.docs.delete('allowlist/mgr@x.com')],
    ['given an empty role', () => set('allowlist/mgr@x.com', { role: '' })],
    ['made a desk account', () => set('allowlist/mgr@x.com', { role: 'gre-desk' })],
    ['exited in HR with the email in capitals', () => set('hr_employees/1', { email: 'MGR@x.com', status: 'exited' })],
    ['removed on the access screen', () => set('shared_documents/access', { doc: { removed: ['Mgr@x.com'] } })],
    ['deactivated', () => set('shared_documents/access', { doc: { users: [{ email: 'mgr@x.com', status: 'Active' }], overrides: { 'mgr@x.com': { status: 'Deactivated' } } } })],
  ])('sends nothing and builds nothing for someone %s', async (_, change) => {
    change()
    await runReports(fake.db, now)
    expect(summary).not.toHaveBeenCalled()
    expect(under('mail_outbox')).toEqual([])
    expect(files.saved.size).toBe(0)
  })

  it('sends nothing to a role that may see none of the blocks', async () => {
    summary.mockResolvedValue({ capped: false })
    await runReports(fake.db, now)
    expect(under('mail_outbox')).toEqual([])
  })

  it('leaves a block the role may not export out of the file and logs both decisions', async () => {
    settings({ security: { exportRoles: { 'report-collections': [] } } })
    schedule({ blocks: ['sales', 'collections'] })
    summary.mockResolvedValue({ capped: true, sales: SALES, collections: { overduePaise: 777700, overdueCount: 1, windows: [] } })
    await runReports(fake.db, now)
    const [file] = [...files.saved.values()]
    expect(file.text).toContain('partial totals')
    expect(file.text).not.toContain('7777')
    expect(under('export_log').map(row => [row.dataset, row.permitted]).sort()).toEqual([['report-collections', false], ['report-sales', true]])
  })

  it('logs a refusal for a person who has left', async () => {
    set('hr_employees/1', { email: 'mgr@x.com', status: 'exited' })
    await runReports(fake.db, now)
    expect(under('export_log')).toMatchObject([{ by: 'mgr@x.com', permitted: false }])
  })

  it('does not deliver a queued report the next day to someone who left while it waited for the daily mail limit', async () => {
    settings({ mail: { enabled: true, dailyCap: 1 } })
    set('mail_stats/2026-12-22', { count: 1 })
    await runReports(fake.db, now)
    const id = [...fake.docs.keys()].find(path => path.startsWith('mail_outbox/'))!.split('/')[1]
    const send = vi.fn(async () => 'm1')
    expect(await processMail(fake.db, id, { now: now.getTime(), send: send as never })).toBe('queued')
    set('hr_employees/1', { email: 'mgr@x.com', status: 'exited' })
    fake.docs.delete('allowlist/mgr@x.com')
    await processMail(fake.db, id, { now: now.getTime() + 24 * 3600_000, send: send as never })
    expect(send).not.toHaveBeenCalled()
  })

  it('attaches a CSV report as text/csv', async () => {
    await runReports(fake.db, now)
    const id = [...fake.docs.keys()].find(path => path.startsWith('mail_outbox/'))!.split('/')[1]
    const send = vi.fn(async (..._args: unknown[]) => 'm1')
    await processMail(fake.db, id, { now: now.getTime(), send: send as never })
    expect(send.mock.calls[0][4]).toMatchObject([{ filename: 'Weekly sales 2026-12-22.csv', contentType: 'text/csv' }])
  })
})

describe('once a day', () => {
  it('queues and logs once when two runs overlap', async () => {
    await Promise.all([runReports(fake.db, now), runReports(fake.db, now)])
    expect(under('mail_outbox')).toHaveLength(1)
    expect(under('export_log')).toHaveLength(1)
  })

  it('tries again after a failure without repeating those already sent', async () => {
    schedule({ recipients: ['mgr@x.com', 'two@x.com'] })
    set('allowlist/two@x.com', { role: 'manager' })
    files.failFor = emailKey('two@x.com')
    await runReports(fake.db, now)
    expect(under('report_runs')).toEqual([])
    files.failFor = ''
    await runReports(fake.db, new Date(now.getTime() + TICK))
    expect(under('mail_outbox').map(row => row.to).sort()).toEqual(['mgr@x.com', 'two@x.com'])
    expect(under('export_log')).toHaveLength(2)
    expect(under('report_runs')).toHaveLength(1)
  })

  it('logs one refusal a day even when another recipient makes the run repeat', async () => {
    settings({ security: { exportRoles: { 'report-sales': ['accounts'] } } })
    schedule({ recipients: ['mgr@x.com', 'acc@x.com'] })
    set('allowlist/acc@x.com', { role: 'accounts' })
    files.failFor = emailKey('acc@x.com')
    for (let tick = 0; tick < 3; tick += 1) await runReports(fake.db, new Date(now.getTime() + tick * TICK))
    expect(under('export_log').filter(row => row.permitted === false)).toHaveLength(1)
  })

  it('sends two schedules to one person, and the same schedule again the next India day', async () => {
    schedule({ name: 'Second' }, 'S2')
    await runReports(fake.db, now)
    await runReports(fake.db, new Date(now.getTime() + 24 * 3600_000))
    expect(new Set(under('mail_outbox').map(row => row.dedupeKey)).size).toBe(4)
  })

  it('builds nothing with email off or no settings, then sends the same day once it is on', async () => {
    fake.docs.delete('shared_documents/crm_settings')
    await runReports(fake.db, now)
    expect([summary.mock.calls.length, files.saved.size, under('export_log').length, under('report_runs').length]).toEqual([0, 0, 0, 0])
    settings()
    await runReports(fake.db, new Date(now.getTime() + TICK))
    expect(under('mail_outbox')).toHaveLength(1)
  })
})

describe('when it is due', () => {
  const due = (extra: object, at: string) => isDue(parseSchedule({ ...base, ...extra }), Date.parse(at))

  it('uses the India weekday around midnight', () => {
    // 18:30 UTC on Saturday 26 Dec is Sunday 00:00 in India.
    const sunday = { frequency: 'weekly', weekday: 0, time: '00:00' }
    expect(due(sunday, '2026-12-26T18:29:59Z')).toBe(false)
    expect(due(sunday, '2026-12-26T18:30:00Z')).toBe(true)
    expect(due(sunday, '2026-12-27T18:29:59Z')).toBe(true)
    expect(due(sunday, '2026-12-27T18:30:00Z')).toBe(false)
  })

  it('uses the India month day at the year end and in February', () => {
    const first = { frequency: 'monthly', monthDay: 1, time: '00:00' }
    expect(due(first, '2026-12-31T18:29:59Z')).toBe(false)
    expect(due(first, '2026-12-31T18:30:00Z')).toBe(true)
    expect(due({ ...first, monthDay: 28 }, '2027-02-28T06:00:00Z')).toBe(true)
  })

  it('goes out for every time the admin may choose, with a run every 15 minutes', () => {
    const start = Date.parse('2026-12-22T18:30:00Z')
    const missed = ['00:00', '08:07', '23:45', '23:46', '23:59'].filter(time => {
      const chosen = parseSchedule({ ...base, time })
      return !Array.from({ length: 96 * 2 }, (_, tick) => start + tick * TICK).some(at => isDue(chosen, at))
    })
    expect(missed).toEqual([])
  })
})

describe('schedule fields', () => {
  it('refuses values just outside each limit', () => {
    const many = (count: number) => Array.from({ length: count }, (_, n) => `p${n}@x.com`)
    for (const good of [{ weekday: 0 }, { weekday: 6 }, { monthDay: 28 }, { time: '23:59' }, { recipients: many(20) }, { name: 'n'.repeat(80) }]) expect(() => parseSchedule({ ...base, ...good })).not.toThrow()
    for (const wrong of [{ weekday: -1 }, { weekday: 7 }, { monthDay: 0 }, { monthDay: 29 }, { monthDay: 1.5 }, { time: '24:00' }, { time: '8:00' }, { recipients: many(21) }, { recipients: [] }, { recipients: ['x'] }, { name: 'n'.repeat(81) }, { name: '\r\n' }, { blocks: ['secrets'] }, { format: 'exe' }, { enabled: 'yes' }]) {
      expect(() => parseSchedule({ ...base, ...wrong }), JSON.stringify(wrong)).toThrow()
    }
    for (const empty of [null, undefined, [], 'x']) expect(() => parseSchedule(empty)).toThrow()
  })

  it('refuses a recipient address that would not be a valid record id', () => {
    // allowlist/a/b@x.com is not a document path: the real database throws, so the run would fail at every tick.
    expect(() => parseSchedule({ ...base, recipients: ['a/b@x.com'] })).toThrow()
  })

  it('is managed by admin only, and ids cannot leave the collection', async () => {
    set('allowlist/adm@x.com', { role: 'admin' })
    const call = (fn: unknown, data: unknown, token?: object) => (fn as any)({ auth: token && { token }, data })
    const as = (email: string) => ({ email, email_verified: true })
    for (const fn of [reportScheduleSave, reportScheduleList]) {
      await expect(call(fn, base)).rejects.toMatchObject({ code: 'unauthenticated' })
      await expect(call(fn, base, as('mgr@x.com'))).rejects.toMatchObject({ code: 'permission-denied' })
      await expect(call(fn, base, { ...as('adm@x.com'), portalCustomerId: 'c' })).rejects.toMatchObject({ code: 'permission-denied' })
    }
    for (const id of ['../allowlist/mgr@x.com', 'a/b', '..', {}]) await expect(call(reportScheduleSave, { ...base, id }, as('adm@x.com'))).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call(reportScheduleSave, { ...base, id: 'nope' }, as('adm@x.com'))).rejects.toMatchObject({ code: 'not-found' })
  })
})

describe('files', () => {
  it('disarms every formula start in a cell, a row and the heading, and doubles quotes', () => {
    for (const start of ['=', '+', '-', '@', '\t', '\r']) {
      const rows = [{ email: `${start}cmd"x@x.com`, bookings: 1, visitsDone: 0, openTasks: 0, overdueTasks: 0 }]
      const text = toCsv(`${start}HYPERLINK`, tablesOf({ people: { days: 30, rows } }), 'f').toString()
      expect(text).toContain(`"'${start}HYPERLINK"`)
      expect(text).toContain(`"'${start}cmd""x@x.com"`)
    }
  })

  it('writes paise as rupees with two decimals', () => {
    expect(toCsv('h', tablesOf({ sales: [{ days: 30, bookings: 1, valuePaise: 123456705 }] }), 'f').toString()).toContain('"30","1","1234567.05"')
  })

  it('keeps path characters in the schedule name out of the attachment name and the stored path', async () => {
    schedule({ name: '../../etc/passwd' })
    await runReports(fake.db, now)
    const { attachment } = under('mail_outbox')[0]
    expect(attachment.filename).toBe('etcpasswd 2026-12-22.csv')
    expect(attachment.path).toMatch(/^report_files\/S1\/2026-12-22\/[0-9a-f]{40}\.csv$/)
  })

  it('makes a PDF of many rows with text the font cannot draw', async () => {
    const rows = Array.from({ length: 120 }, (_, n) => ({ email: `\u0905${n}@x.com`, bookings: 1, visitsDone: 0, openTasks: 0, overdueTasks: 0 }))
    expect((await toPdf('\u0928\u092e\u0938\u094d\u0924\u0947', tablesOf({ people: { days: 30, rows } }), 'f')).subarray(0, 5).toString()).toBe('%PDF-')
  })
})
