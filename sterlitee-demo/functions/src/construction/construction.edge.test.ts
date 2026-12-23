// R10 server edges: forecast dates, one report per India day, files that stay in their project, snags that only a passed re-inspection closes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { docs, firestoreMock, hooks, reset } from '../partners/occFirestore.testutil'
import { forecast, hasCycle, isDate, lateActivities, MAX_ACTIVITIES, summarise, type Activity } from './constructionLib'

type Data = Record<string, any>
const files = vi.hoisted(() => new Map<string, { contentType: string; bytes: number[]; size?: number }>())
const signed = vi.hoisted(() => [] as Record<string, any>[])
vi.mock('firebase-admin/firestore', () => firestoreMock)
vi.mock('firebase-admin/storage', () => ({
  getStorage: () => ({ bucket: () => ({ file: (path: string) => ({
    getSignedUrl: async (options: object) => { signed.push({ path, ...options }); return [`https://signed/${path}`] },
    exists: async () => [files.has(path)],
    getMetadata: async () => [{ contentType: files.get(path)!.contentType, size: String(files.get(path)!.size ?? files.get(path)!.bytes.length) }],
    download: async ({ start, end }: { start: number; end: number }) => [Buffer.from(files.get(path)!.bytes.slice(start, end + 1))],
  }) }) }),
}))
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (handler: unknown) => handler }
})
vi.mock('../options', () => ({}))

const api = await import('./exports')
const { runDelayAlerts } = await import('./alerts')
const { MAX_PHOTOS } = await import('./store')
const { MAX_FILE_BYTES } = await import('../legal/legalLib')
const db = firestoreMock.getFirestore()

const ADM = 'adm@x.com'
const MGR = 'mgr@x.com'
const P = 'Sterlitee Regal Park'
const Q = 'Sterlitee Heights'
const TODAY = '2026-12-22'
const CONFLICT = 'Someone else changed this record. Reload and try again.'
const raw = (fn: unknown, request: object) => (fn as (request: object) => Promise<any>)(request)
const call = (fn: unknown, email: string, data: unknown = {}) => raw(fn, { auth: { token: { email, email_verified: true } }, data })
const outcome = (run: Promise<unknown>): Promise<Data> => run.then(value => ({ value }), error => ({ code: error.code, message: error.message }))
const code = async (run: Promise<unknown>) => (await outcome(run)).code
const under = (name: string) => [...docs].filter(([path]) => path.startsWith(`${name}/`) && path.split('/').length === 2).map(([path, row]) => ({ ...row, id: path.split('/')[1] }) as Data)
const bytes = (row: unknown) => Buffer.byteLength(JSON.stringify(row))
let count = 0
const rid = () => `req${++count}`
const uuid = () => `00000000-0000-4000-8000-${String(++count).padStart(12, '0')}`

const act = (id: string, plannedStart: string, plannedEnd: string, extra: Partial<Activity> = {}): Activity =>
  ({ id, name: id, plannedStart, plannedEnd, actualStart: '', actualEnd: '', progress: 0, dependsOn: [], contractorId: '', cancelled: false, ...extra })
const plan = (activities: unknown, rev: unknown = 0, extra: Data = {}, email = ADM) => call(api.conScheduleSave, email, { projectId: P, unitId: 'V1', rev, activities, ...extra })
const schedule = (id = 'u-V1') => docs.get(`con_schedules/${id}`)!
const photo = (project = P, kind = 'photo', file: Data = {}, ext = '.jpg') => {
  const path = `construction/${kind}/${project}/${uuid()}${ext}`
  files.set(path, { contentType: 'image/jpeg', bytes: [0xff, 0xd8, 0xff, 1], ...file })
  return path
}
const report = (extra: Data = {}, email = ADM) => call(api.conReportSave, email, { projectId: P, date: TODAY, rev: 0, requestId: rid(), work: 'Slab', labour: [], ...extra })
const stored = (date = TODAY, project = P) => docs.get(`con_reports/${project}-${date}`)!
const drawing = async (extra: Data = {}) => (await call(api.conDrawingSave, ADM, { projectId: P, title: 'Plan', ...extra })).id as string
const revise = (id: string, path = photo(P, 'drawing'), extra: Data = {}) => call(api.conDrawingRevisionAdd, ADM, { id, path, ...extra })
const POINTS = ['matches-the-drawing', 'level-and-plumb', 'no-cracks-or-damp', 'site-left-clean']
const results = (...failed: string[]) => POINTS.map(pointId => ({ pointId, result: failed.includes(pointId) ? 'fail' : 'pass', note: '' }))
const inspect = (extra: Data = {}) => call(api.conInspectionSave, ADM, { requestId: rid(), projectId: P, unitId: 'V1', checklistId: 'general', results: results(POINTS[0]), ...extra })
const snagSave = (extra: Data = {}, email = ADM) => call(api.conSnagSave, email, { requestId: rid(), projectId: P, unitId: 'V1', title: 'Crack', ...extra })
const reinspect = (id: string, rev: number, passed: unknown, extra: Data = {}) => call(api.conSnagReinspect, ADM, { id, rev, passed, requestId: rid(), ...extra })
const snag = (id: string) => docs.get(`con_snags/${id}`)!
const fixedSnag = async (extra: Data = {}) => (await snagSave({ fixed: true, ...extra })).id as string
const people = (...users: [string, string, string?][]) => docs.set('shared_documents/access', { doc: { users: users.map(([email, roleId, status]) => ({ email, name: email, roleId, status: status ?? 'Active' })) } })
const roles = (extra: Data = {}) => docs.set('con_settings/main', { version: 1, manageRoles: ['manager'], viewRoles: ['executive'], ...extra })
const setNow = (iso: string) => vi.setSystemTime(new Date(iso))

beforeEach(() => {
  reset()
  files.clear()
  signed.length = 0
  vi.useFakeTimers({ toFake: ['Date'] })
  setNow(`${TODAY}T06:00:00Z`)
  for (const [name, role] of [['adm', 'admin'], ['mgr', 'manager'], ['exe', 'executive'], ['acc', 'accounts']]) docs.set(`allowlist/${name}@x.com`, { role })
  docs.set('crm_units/V1', { unitNo: 'V1', project: P })
  docs.set('crm_units/V2', { unitNo: 'V2', project: P })
  docs.set('crm_units/H1', { unitNo: 'H1', project: Q })
  docs.set('crm_vendors/ven1', { name: 'Kavin Builders', archived: false })
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('who may call', () => {
  const callables = Object.entries(api)
  it.each(callables)('%s refuses signed-out, unverified, portal, unlisted, exited and closed callers', async (_name, fn) => {
    roles()
    const as = (token?: object) => code(raw(fn, { auth: token && { token }, data: { projectId: P } }))
    expect(await as()).toBe('unauthenticated')
    expect(await as({ email: ADM })).toBe('unauthenticated')
    expect(await as({ email: ADM, email_verified: true, portalCustomerId: 'c1' })).toBe('permission-denied')
    expect(await as({ email: ADM, email_verified: true, portalPartnerId: 'p1' })).toBe('permission-denied')
    expect(await as({ email: 'nobody@x.com', email_verified: true })).toBe('permission-denied')
    expect(await as({ email: 'acc@x.com', email_verified: true })).toBe('permission-denied')
    docs.set('hr_employees/e1', { email: 'Adm@x.com', status: 'exited' })
    expect(await as({ email: ADM, email_verified: true })).toBe('permission-denied')
    docs.delete('hr_employees/e1')
    people([MGR, 'manager', 'Inactive'])
    expect(await as({ email: MGR, email_verified: true })).toBe('permission-denied')
  })
  it('is admin only until roles are set; viewers read and change nothing; only admins change settings', async () => {
    expect(await code(call(api.conSiteGet, MGR))).toBe('permission-denied')
    expect((await call(api.conSiteGet, ADM)).canManage).toBe(true)
    roles()
    expect(await call(api.conSiteGet, 'exe@x.com', { projectId: P })).toMatchObject({ canManage: false })
    for (const [name, fn] of callables) if (!['conSiteGet', 'conFileUrl'].includes(name)) expect([name, await code(call(fn, 'exe@x.com', { projectId: P }))]).toEqual([name, 'permission-denied'])
    expect(await code(call(api.conSettingsSave, MGR, { version: 1 }))).toBe('permission-denied')
    expect((await plan([], 0, {}, MGR)).rev).toBe(1)
  })
})

describe('the Construction page in the menu', () => {
  it('is published to every role that may see or change, admin left out', async () => {
    docs.delete('con_settings/main')
    await call(api.conSettingsSave, ADM, { version: 0, viewRoles: ['auditor', 'admin'], manageRoles: ['engineer'] })
    expect((docs.get('shared_documents/crm_settings') as any).doc.permissions.constructionRoles).toEqual(['auditor', 'engineer'])
  })
})

describe('R10 settings', () => {
  it('two admins at once: one is stopped, and a removed trade stays, switched off', async () => {
    hooks.beforeCommit = () => roles({ correctDays: 7 })
    expect(await code(call(api.conSettingsSave, ADM, { version: 0, correctDays: 5 }))).toBe('aborted')
    await call(api.conSettingsSave, ADM, { version: 1, trades: [{ id: 'mason', label: 'Mason' }] })
    const saved = docs.get('con_settings/main')!
    expect(saved).toMatchObject({ version: 2, correctDays: 7, manageRoles: ['manager'] })
    expect(saved.trades.find((row: Data) => row.id === 'painter')).toMatchObject({ active: false })
  })
  it.each([-1, 366, 2.5, '9'])('correction days %s never replace the stored number with another one in silence', async correctDays => {
    roles({ correctDays: 7 })
    await outcome(call(api.conSettingsSave, ADM, { version: 1, correctDays }))
    expect(docs.get('con_settings/main')!.correctDays).toBe(7)
  })
  it.each([0, 365])('correction days take the limit %s', async correctDays => {
    await call(api.conSettingsSave, ADM, { version: 0, correctDays })
    expect(docs.get('con_settings/main')!.correctDays).toBe(correctDays)
  })
})

describe('R10.1 forecast', () => {
  it('runs over month ends, 29 February and the year end', () => {
    const chain = [act('a', '2028-02-27', '2028-02-28'), act('b', '2028-02-29', '2028-03-01', { dependsOn: ['a'] })]
    expect(forecast(chain, '2028-02-28')).toEqual({ a: { start: '2028-02-28', end: '2028-02-29', delayDays: 1 }, b: { start: '2028-03-01', end: '2028-03-02', delayDays: 1 } })
    expect(forecast([act('a', '2027-02-28', '2027-03-01')], '2027-02-28').a).toEqual({ start: '2027-02-28', end: '2027-03-01', delayDays: 0 })
    expect(forecast([act('a', '2026-12-30', '2026-12-31')], '2026-12-31').a).toEqual({ start: '2026-12-31', end: '2027-01-01', delayDays: 1 })
    expect([isDate('2028-02-29'), isDate('2027-02-29'), isDate('2026-13-01'), isDate('2026-04-31'), isDate('2026-4-1')]).toEqual([true, false, false, false, false])
  })
  it('starts work after the latest of all it depends on, and skips cancelled ones', () => {
    const rows = [act('a', '2026-12-01', '2026-12-30'), act('b', '2026-12-01', '2027-01-10', { cancelled: true }), act('c', '2026-12-01', '2026-12-02', { dependsOn: ['a', 'b'] })]
    expect(forecast(rows, '2026-12-01').c).toMatchObject({ start: '2026-12-31', end: '2027-01-01' })
    expect(forecast(rows, '2026-12-01').b).toBeUndefined()
  })
  it('finished work keeps its dates, early or late, and frees what waits on it', () => {
    const rows = [act('a', '2026-12-01', '2026-12-20', { actualStart: '2026-12-01', actualEnd: '2026-12-10', progress: 100 }), act('b', '2026-12-21', '2026-12-25', { dependsOn: ['a'] })]
    const ahead = forecast(rows, TODAY)
    expect(ahead.a).toEqual({ start: '2026-12-01', end: '2026-12-10', delayDays: -10 })
    expect(ahead.b.start).toBe(TODAY)
  })
  it('an empty or fully cancelled plan has no delay and no NaN', () => {
    for (const rows of [[], [act('a', '2026-12-01', '2026-12-02', { cancelled: true })]]) expect(summarise(rows, TODAY)).toMatchObject({ progress: 0, delayDays: 0, plannedEnd: '', forecastEnd: '' })
  })
  it('a broken circle in stored data does not hang the forecast', () => {
    expect(Object.keys(forecast([act('a', '2026-12-01', '2026-12-02', { dependsOn: ['b'] }), act('b', '2026-12-01', '2026-12-02', { dependsOn: ['a', 'gone'] })], TODAY)).sort()).toEqual(['a', 'b'])
  })
  it('is late from exactly the set number of days', () => {
    const rows = [act('a', '2026-12-20', '2026-12-20')]
    expect([lateActivities(rows, '2026-12-22', 3), lateActivities(rows, '2026-12-23', 3)].map(list => list.length)).toEqual([0, 1])
  })
})

describe('R10.1 schedule save', () => {
  const one = (extra: Data = {}) => [{ ...act('a', '2026-12-01', '2026-12-10'), ...extra }]
  it('keeps one plan per villa and one for the common works', async () => {
    expect((await plan(one())).id).not.toBe((await plan(one(), 0, { unitId: '' })).id)
    expect(under('con_schedules').map(row => [row.projectId, row.unitId]).sort()).toEqual([[P, ''], [P, 'V1']])
  })
  it('refuses a villa of another project, one that does not exist and an unknown project', async () => {
    for (const extra of [{ unitId: 'H1' }, { unitId: 'none' }, { unitId: 'a/b' }, { projectId: 'Nowhere' }, { projectId: '' }]) expect(await code(plan(one(), 0, extra))).toBe('invalid-argument')
    expect(under('con_schedules')).toEqual([])
  })
  it('refuses circles of any length, itself, a missing activity and shared ids', async () => {
    const day = ['2026-12-01', '2026-12-02'] as const
    const ring = Array.from({ length: MAX_ACTIVITIES }, (_, n) => act(`n${n}`, ...day, { dependsOn: [`n${(n + 1) % MAX_ACTIVITIES}`] }))
    expect((await outcome(plan(ring))).message).toMatch(/circle/)
    ring[0].dependsOn = []
    expect(hasCycle(ring)).toBe(false)
    for (const rows of [one({ dependsOn: ['a'] }), one({ dependsOn: ['ghost'] }), [...one(), ...one()]]) expect(await code(plan(rows))).toBe('invalid-argument')
    expect((await plan(ring)).rev).toBe(1)
    expect(await code(plan([...ring, act('extra', ...day)], 1))).toBe('invalid-argument')
  })
  it.each([-1, 101, 50.5, 'half', NaN])('refuses progress %s', async progress => {
    expect(await code(plan(one({ progress, actualStart: '2026-12-01' })))).toBe('invalid-argument')
  })
  it.each([
    ['finish without start', { actualEnd: '2026-12-05' }], ['finish before start', { actualStart: '2026-12-06', actualEnd: '2026-12-05' }], ['plan backwards', { plannedEnd: '2026-11-30' }],
    ['start tomorrow', { actualStart: '2026-12-23' }], ['finish tomorrow', { actualStart: '2026-12-01', actualEnd: '2026-12-23' }], ['31 November', { plannedStart: '2026-11-31' }], ['29 February 2027', { plannedEnd: '2027-02-29' }],
    ['no name', { name: ' ' }], ['no id', { id: '' }], ['a slash in the id', { id: 'a/b' }], ['no plan', { plannedStart: '' }],
  ])('refuses %s', async (_name, extra) => { expect(await code(plan(one(extra)))).toBe('invalid-argument') })
  it.each([null, undefined, 'x', {}, [null]])('refuses activities given as %s in words', async rows => { expect(await code(plan(rows))).toBe('invalid-argument') })
  it('a real finish date means 100, and today is allowed', async () => {
    await plan(one({ actualStart: TODAY, actualEnd: TODAY, progress: 40 }))
    expect(schedule().activities[0].progress).toBe(100)
  })
  it('work at 100 without a finish date is refused, or at least is not told as later every day', async () => {
    const answer = await outcome(plan(one({ actualStart: '2026-12-01', progress: 100 })))
    if (answer.code) return expect(answer.code).toBe('invalid-argument')
    expect(lateActivities(schedule().activities, '2027-01-22', 3)).toEqual([])
  })
  it('work with progress but no start date is refused, or at least is not forecast as if nothing was done', async () => {
    const answer = await outcome(plan(one({ progress: 90 })))
    if (answer.code) return expect(answer.code).toBe('invalid-argument')
    expect(forecast(schedule().activities, TODAY).a.end).toBe(TODAY)
  })
  it('an activity is cancelled, never removed, and the change is in the history', async () => {
    await plan([...one(), act('b', '2026-12-11', '2026-12-12')])
    expect(await code(plan(one(), 1))).toBe('failed-precondition')
    await plan([...one(), act('b', '2026-12-11', '2026-12-12', { cancelled: true })], 1)
    expect(schedule().history).toMatchObject([{ by: ADM, field: 'b', from: { cancelled: false }, to: { cancelled: true } }])
  })
  it('two people at once: the later save is stopped, also for the very first one', async () => {
    hooks.beforeCommit = () => docs.set('con_schedules/u-V1', { projectId: P, unitId: 'V1', activities: one({ name: 'Theirs' }), rev: 1, history: [] })
    expect(await outcome(plan(one()))).toEqual({ code: 'aborted', message: CONFLICT })
    for (const rev of [undefined, null, '1', 0, 2]) expect(await code(plan(one(), rev))).toBe('aborted')
    expect(schedule().activities[0].name).toBe('Theirs')
  })
  it('a far date typed by mistake is refused, or the project still opens', async () => {
    const answer = await outcome(plan([act('a', '2026-12-01', '9999-12-31'), act('b', '2026-12-01', '2026-12-02', { dependsOn: ['a'] })]))
    if (answer.code) return expect(answer.code).toBe('invalid-argument')
    expect(await code(call(api.conSiteGet, ADM, { projectId: P }))).toBeUndefined()
  })
  it('history past 500 changes moves aside and none is lost', async () => {
    await plan(one())
    docs.set('con_schedules/u-V1', { ...schedule(), history: Array.from({ length: 500 }, (_, n) => ({ at: '', by: '', field: `old${n}`, from: null, to: null })) })
    await plan(one({ name: 'New' }), 1)
    expect(schedule().history).toHaveLength(500)
    expect(docs.get('con_schedules/u-V1/history/2')!.changes).toMatchObject([{ field: 'old0' }])
  })
})

describe('things removed or archived later', () => {
  it('an archived contractor is not offered as a live one', async () => {
    docs.set('crm_vendors/ven1', { name: 'Kavin Builders', archived: true })
    const row = (await call(api.conSiteGet, ADM)).vendors.find((vendor: Data) => vendor.id === 'ven1')
    expect(!row || row.archived === true || row.active === false).toBe(true)
  })
  it('a record of an archived contractor can still be saved', async () => {
    const id = (await snagSave({ contractorId: 'ven1' })).id
    docs.set('crm_vendors/ven1', { name: 'Kavin Builders', archived: true })
    expect((await snagSave({ id, rev: 1, contractorId: 'ven1', fixed: true })).rev).toBe(2)
  })
  it('a contractor that never existed is refused everywhere', async () => {
    expect(await code(snagSave({ contractorId: 'ghost' }))).toBe('invalid-argument')
    expect(await code(inspect({ contractorId: 'ghost' }))).toBe('invalid-argument')
    expect(await code(plan([act('a', TODAY, TODAY, { contractorId: 'ghost' })]))).toBe('invalid-argument')
    expect(await code(report({ labour: [{ contractorId: 'ghost', tradeId: 'mason', count: 1 }] }))).toBe('invalid-argument')
  })
  it('a snag of a villa that was removed can still be marked fixed and closed', async () => {
    const id = (await snagSave()).id
    docs.delete('crm_units/V1')
    expect(await outcome(snagSave({ id, rev: 1, fixed: true }))).toMatchObject({ value: { rev: 2 } })
  })
  it('a villa moved to another project can be planned there', async () => {
    await plan([act('a', TODAY, TODAY)])
    docs.set('crm_units/V1', { unitNo: 'V1', project: Q })
    const seen = (await call(api.conSiteGet, ADM, { projectId: Q })).schedules
    expect(await code(plan([act('b', TODAY, TODAY)], seen[0]?.rev ?? 0, { projectId: Q }))).toBeUndefined()
  })
  it('a report keeps a trade and a weather that were switched off', async () => {
    await report({ weatherId: 'rain', labour: [{ tradeId: 'painter', count: 2 }] })
    await call(api.conSettingsSave, ADM, { version: 0, trades: [{ id: 'mason', label: 'Mason' }], weather: [{ id: 'clear', label: 'Clear' }] })
    expect((await report({ rev: 1, weatherId: 'rain', labour: [{ tradeId: 'painter', count: 3 }] })).rev).toBe(2)
  })
})

describe('R10.2 and R10.5 daily report', () => {
  it('two reports for one date sent together: one is kept, the other is told', async () => {
    const both = await Promise.all([outcome(report({ work: 'Mine' })), outcome(report({ work: 'Theirs' }))])
    expect(both.map(row => row.code ?? 'saved').sort()).toEqual(['aborted', 'saved'])
    hooks.beforeCommit = () => docs.set(`con_reports/${P}-2026-12-21`, { ...stored(), date: '2026-12-21', work: 'Rival' })
    expect(await outcome(report({ date: '2026-12-21' }))).toEqual({ code: 'aborted', message: CONFLICT })
    expect(stored('2026-12-21').work).toBe('Rival')
  })
  it('the same send again saves once and says so', async () => {
    const send = { requestId: 'same', addPhotos: [{ path: photo() }] }
    expect(await report(send)).toEqual(await report(send))
    expect(stored()).toMatchObject({ rev: 1, history: [] })
    expect(stored().photos).toHaveLength(1)
  })
  it('the day turns at India midnight', async () => {
    setNow('2026-12-22T18:29:59Z')
    expect(await code(report({ date: '2026-12-23' }))).toBe('failed-precondition')
    setNow('2026-12-22T18:30:00Z')
    expect(await code(report({ date: '2026-12-23' }))).toBeUndefined()
    expect(stored('2026-12-23')).toBeTruthy()
  })
  it('staff correct within the set days, admins later too, nobody ahead, and the old text stays in the history', async () => {
    roles({ correctDays: 2 })
    await report({ date: '2026-12-20' }, MGR)
    expect(await code(report({ date: '2026-12-19' }, MGR))).toBe('failed-precondition')
    setNow('2026-12-22T18:30:00Z')
    expect(await code(report({ date: '2026-12-20', rev: 1, work: 'Late' }, MGR))).toBe('failed-precondition')
    await report({ date: '2026-12-20', rev: 1, work: 'By admin' })
    expect(stored('2026-12-20')).toMatchObject({ work: 'By admin', createdBy: MGR, updatedBy: ADM, history: [{ by: ADM, field: 'work', from: 'Slab', to: 'By admin' }] })
    expect(await code(report({ date: '2026-12-24' }))).toBe('failed-precondition')
  })
  it('zero correction days leave today only', async () => {
    roles({ correctDays: 0 })
    expect([await code(report({}, MGR)), await code(report({ date: '2026-12-21' }, MGR))]).toEqual([undefined, 'failed-precondition'])
  })
  it('labour takes 0 to 2000 whole people of a known trade, in up to 60 rows', async () => {
    const row = { contractorId: 'ven1', tradeId: 'mason', count: 1 }
    for (const bad of [{ count: -1 }, { count: 2001 }, { count: 1.5 }, { count: 'x' }, { tradeId: 'diver' }, { tradeId: '' }]) expect(await code(report({ labour: [{ ...row, ...bad }] }))).toBe('invalid-argument')
    for (const labour of [undefined, null, 'x', [null], Array(61).fill(row)]) expect(await code(report({ labour }))).toBe('invalid-argument')
    expect(await code(report({ labour: [{ ...row, count: 0 }, { ...row, count: 2000 }] }))).toBeUndefined()
    expect(await code(report({ rev: 1, labour: Array(60).fill(row) }))).toBeUndefined()
  })
  it('refuses no work text, an unknown weather, a false date and no request id', async () => {
    for (const extra of [{ work: '  ' }, { weatherId: 'snow' }, { date: '2026-02-30' }, { date: '' }, { requestId: '' }, { requestId: 'a/b' }]) expect(await code(report(extra))).toBe('invalid-argument')
    expect(under('con_reports')).toEqual([])
  })
})

describe('R10.2 photos', () => {
  it('without location permission the photo is kept with no place', async () => {
    await report({ addPhotos: [{ path: photo() }, { path: photo(), lat: null, lng: null }, { path: photo(), lat: 12.7 }, { path: photo(), lat: 91, lng: 77 }, { path: photo(), lat: '12', lng: '77' }, { path: photo(), lat: 0, lng: 0, takenAt: '2026-12-22T05:00:00Z' }, { path: photo(), takenAt: 'yesterday' }] })
    expect(stored().photos.map((row: Data) => [row.lat, row.lng])).toEqual([[null, null], [null, null], [null, null], [null, null], [null, null], [0, 0], [null, null]])
    expect(stored().photos[5].takenAt).toBe('2026-12-22T05:00:00.000Z')
    expect(stored().photos[6].takenAt).toBeNull()
  })
  it('refuses files of another project, another kind, made-up paths, missing uploads and false types', async () => {
    const good = photo()
    const paths = [photo(Q), photo(P, 'drawing'), 'legal/d1/x.pdf', `construction/photo/${P}/../${Q}/x.jpg`, good.replace('construction/', '/construction/'), `${good}/x`, good.replace(/\//g, '\\'), '', null, `construction/photo/${P}/${uuid()}.jpg`, photo(P, 'photo', { bytes: [1, 2, 3, 4] }), photo(P, 'photo', { contentType: 'application/pdf' }), photo(P, 'photo', { contentType: 'image/png' }), photo(P, 'photo', { size: MAX_FILE_BYTES + 1 }), photo(P, 'photo', { size: 0 })]
    for (const path of paths) {
      expect([path, await code(report({ addPhotos: [{ path }] }))]).toEqual([path, expect.stringMatching(/invalid-argument|failed-precondition/)])
      expect([path, await code(snagSave({ addPhotos: [{ path }] }))]).toEqual([path, expect.stringMatching(/invalid-argument|failed-precondition/)])
    }
    const own = await fixedSnag()
    expect(await code(reinspect(own, 1, true, { addPhotos: [{ path: photo(Q) }] }))).toBe('invalid-argument')
    expect(snag(own).status).toBe('fixed')
    expect(under('con_reports')).toEqual([])
  })
  it('one photo named twice in one send is kept once', async () => {
    const path = photo()
    await report({ addPhotos: [{ path }, { path }] })
    expect(stored().photos).toHaveLength(1)
  })
  it('ten at a time and forty in all, no more', async () => {
    const some = (length: number) => Array.from({ length }, () => ({ path: photo() }))
    expect(await code(report({ addPhotos: some(11) }))).toBe('invalid-argument')
    for (let rev = 0; rev < MAX_PHOTOS / 10; rev += 1) await report({ rev, addPhotos: some(10) })
    expect(await code(report({ rev: 4, addPhotos: some(1) }))).toBe('failed-precondition')
    expect(await code(report({ rev: 4, work: 'Text only' }))).toBeUndefined()
    expect(stored().photos).toHaveLength(MAX_PHOTOS)
  })
  it('a report with forty photos and long corrected text stays under the 1 MiB of one record', async () => {
    const long = (n: number) => `${n} ${'க'.repeat(3990)}`
    for (let rev = 0; rev < MAX_PHOTOS; rev += 1) await report({ rev, work: long(rev), issues: long(rev), addPhotos: [{ path: photo() }] })
    expect(bytes(stored())).toBeLessThan(1_048_576)
  })
  it('an upload link is for one new file of the right type and size in the asked project', async () => {
    const ask = (extra: Data) => call(api.conUploadUrl, ADM, { kind: 'photo', projectId: P, type: 'image/jpeg', size: 5, ...extra })
    for (const extra of [{ size: 0 }, { size: -1 }, { size: 1.5 }, { size: MAX_FILE_BYTES + 1 }, { type: 'application/pdf' }, { type: 'image/svg+xml' }, { type: 'toString' }, { kind: 'x' }, { projectId: 'No' }, { projectId: '../x' }]) expect(await code(ask(extra))).toBe('invalid-argument')
    const link = await ask({ size: MAX_FILE_BYTES })
    expect(link.path).toMatch(new RegExp(`^construction/photo/${P}/[0-9a-f-]{36}\\.jpg$`))
    expect(signed[0]).toMatchObject({ action: 'write', contentType: 'image/jpeg', extensionHeaders: { 'x-goog-if-generation-match': '0' } })
  })
})

describe('R10.4 drawings', () => {
  it('a new revision supersedes the old ones and all can still be opened', async () => {
    const id = await drawing()
    const paths = [photo(P, 'drawing'), photo(P, 'drawing'), photo(P, 'drawing')]
    for (const path of paths) await revise(id, path)
    expect(docs.get(`con_drawings/${id}`)!.revisions.map((row: Data) => [row.n, row.superseded])).toEqual([[1, true], [2, true], [3, false]])
    await call(api.conFileUrl, ADM, { kind: 'drawing', id, n: 1 })
    expect(signed.slice(-1)[0]).toMatchObject({ path: paths[0], action: 'read' })
  })
  it('two revisions sent together both stay, with one current; the same file again adds nothing', async () => {
    const id = await drawing()
    const path = photo(P, 'drawing')
    await Promise.all([revise(id, path), revise(id)])
    expect(await revise(id, path)).toEqual({ id, n: 1 })
    const list = docs.get(`con_drawings/${id}`)!.revisions
    expect(list.map((row: Data) => row.n)).toEqual([1, 2])
    expect(list.filter((row: Data) => !row.superseded)).toHaveLength(1)
  })
  it('a title saved while a revision arrives does not drop the revision', async () => {
    const id = await drawing()
    await revise(id)
    expect(await code(call(api.conDrawingSave, ADM, { id, rev: 1, projectId: P, title: 'New' }))).toBe('aborted')
    await call(api.conDrawingSave, ADM, { id, rev: 2, projectId: P, title: 'New', revisions: [] })
    expect(docs.get(`con_drawings/${id}`)).toMatchObject({ title: 'New', revisions: [{ n: 1 }] })
  })
  it('refuses a file of another project or kind, an archived drawing, a missing one and the 101st', async () => {
    const id = await drawing()
    for (const path of [photo(Q, 'drawing'), photo(P, 'photo')]) expect(await code(revise(id, path))).toBe('invalid-argument')
    expect(await code(revise('none'))).toBe('not-found')
    expect(await code(call(api.conDrawingSave, ADM, { id, rev: 1, projectId: Q, title: 'Move' }))).toBe('not-found')
    for (let n = 0; n < 100; n += 1) await revise(id, undefined, { note: 'க'.repeat(500), label: 'R'.repeat(60) })
    expect(await code(revise(id))).toBe('failed-precondition')
    expect(bytes(docs.get(`con_drawings/${id}`))).toBeLessThan(1_048_576)
    await call(api.conDrawingSave, ADM, { id, rev: 101, projectId: P, title: 'Plan', archived: true })
    expect(docs.get(`con_drawings/${id}`)!.revisions).toHaveLength(100)
    expect(await code(revise(id))).toBe('failed-precondition')
  })
  it('a file link is only for a file the record holds', async () => {
    const id = await drawing()
    await revise(id)
    await report({ addPhotos: [{ path: photo() }] })
    const key = `${P}-${TODAY}`
    const other = photo()
    for (const data of [{ kind: 'drawing', id, n: 2 }, { kind: 'drawing', id }, { kind: 'report', id: key, path: other }, { kind: 'report', id: key }, { kind: 'snag', id: key, path: stored().photos[0].path }, { kind: 'toString', id }, { kind: 'x', id }, { kind: 'drawing', id: '' }]) expect(await code(call(api.conFileUrl, ADM, data))).toMatch(/not-found|invalid-argument/)
    expect((await call(api.conFileUrl, ADM, { kind: 'report', id: key, path: stored().photos[0].path })).url).toContain('signed')
    expect(JSON.stringify((await call(api.conSiteGet, ADM, { projectId: P })).drawings)).not.toContain('construction/drawing')
  })
})

describe('R10.6 inspections, snags, re-inspection', () => {
  it('each failed point opens one snag, the same send again none, a clean one none', async () => {
    const send = { requestId: 'i1', results: results(POINTS[0], POINTS[2]) }
    expect(await inspect(send)).toEqual({ id: 'i1', snags: 2 })
    await inspect(send)
    expect(under('con_snags')).toMatchObject([{ status: 'open', inspectionId: 'i1', title: 'Matches the drawing' }, { status: 'open', title: 'No cracks or damp' }])
    await inspect({ results: results() })
    expect(under('con_snags')).toHaveLength(2)
    expect(under('con_inspections').map(row => row.passed)).toEqual([false, true])
  })
  it('a repeated send never opens a closed snag again', async () => {
    await inspect({ requestId: 'i1' })
    const id = `i1-${POINTS[0]}`
    await snagSave({ id, rev: 1, title: 'Crack', fixed: true })
    await reinspect(id, 2, true)
    await inspect({ requestId: 'i1' })
    expect(snag(id).status).toBe('closed')
  })
  it('refuses an unanswered point, an unknown answer and an unknown or switched-off checklist', async () => {
    for (const extra of [{ results: results().slice(1) }, { results: undefined }, { results: [null] }, { results: results().map(row => ({ ...row, result: 'ok' })) }, { checklistId: 'none' }, { checklistId: undefined }]) expect(await code(inspect(extra))).toBe('invalid-argument')
    roles({ checklists: [{ id: 'general', label: 'General', active: false, points: [{ id: 'a', label: 'A' }] }, { id: 'empty', label: 'Empty', points: [] }] })
    expect([await code(inspect()), await code(inspect({ checklistId: 'empty' }))]).toEqual(['invalid-argument', 'invalid-argument'])
    expect(under('con_inspections')).toEqual([])
  })
  it('only a passed re-inspection of a fixed snag closes it', async () => {
    const id = (await snagSave()).id
    expect(await code(reinspect(id, 1, true))).toBe('failed-precondition')
    await snagSave({ id, rev: 1, status: 'closed', closed: true })
    expect(snag(id).status).toBe('open')
    await snagSave({ id, rev: 2, fixed: true })
    for (const passed of [undefined, 'true', 1, null]) expect(await code(reinspect(id, 3, passed))).toBe('invalid-argument')
    expect(await reinspect(id, 3, false)).toMatchObject({ status: 'open' })
    expect(await code(reinspect(id, 4, true))).toBe('failed-precondition')
    await snagSave({ id, rev: 4, fixed: true })
    expect(await reinspect(id, 5, true)).toMatchObject({ status: 'closed' })
    expect(await code(snagSave({ id, rev: 6, fixed: false }))).toBe('failed-precondition')
    expect(await code(reinspect(id, 6, false))).toBe('failed-precondition')
    expect(under('con_inspections').map(row => [row.snagId, row.passed])).toEqual([[id, false], [id, true]])
    expect(snag(id).history.map((row: Data) => row.to)).toEqual(['fixed', 'open', 'fixed', 'closed'])
  })
  it('re-inspected twice or by two people at once is decided once', async () => {
    const id = await fixedSnag()
    const both = await Promise.all([outcome(reinspect(id, 1, true)), outcome(reinspect(id, 1, false))])
    expect(both.filter(row => row.value)).toHaveLength(1)
    expect(both.find(row => !row.value)).toEqual({ code: 'aborted', message: CONFLICT })
    expect(under('con_inspections')).toHaveLength(1)
    const next = await fixedSnag()
    const first = await reinspect(next, 1, true, { requestId: 'again' })
    expect(await reinspect(next, 1, true, { requestId: 'again' })).toEqual(first)
    expect(under('con_inspections')).toHaveLength(2)
  })
  it('a re-inspection never writes over a recorded inspection', async () => {
    await inspect({ requestId: 'i1' })
    const before = docs.get('con_inspections/i1')
    await outcome(reinspect(await fixedSnag(), 1, true, { requestId: 'i1' }))
    expect(docs.get('con_inspections/i1')).toEqual(before)
  })
  it('an edit while it is being re-inspected is stopped', async () => {
    const id = await fixedSnag()
    await reinspect(id, 1, true)
    expect(await code(snagSave({ id, rev: 1, title: 'Late edit' }))).toBe('aborted')
    expect(await code(snagSave({ id: 'none', rev: 1 }))).toBe('not-found')
    expect(await code(snagSave({ id, rev: 2, projectId: Q, unitId: '' }))).toBe('not-found')
    expect(snag(id)).toMatchObject({ title: 'Crack', status: 'closed' })
  })
})

describe('R10.3 site tasks', () => {
  const task = (extra: Data = {}) => call(api.conTaskCreate, ADM, { requestId: 't1', projectId: P, unitId: 'V1', title: 'Check slab', dueDate: '2026-12-23', assignee: 'Exe@x.com', ...extra })
  it('is an ordinary task of the site, made once however often it is sent, at 10:00 in India', async () => {
    await task()
    await task()
    expect(under('crm_tasks')).toMatchObject([{ id: 'con-t1', projectId: P, unitId: 'V1', construction: true, teamEmails: ['exe@x.com'], status: 'Open', start: '2026-12-23T04:30:00.000Z' }])
    expect((await call(api.conSiteGet, ADM, { projectId: P })).tasks).toHaveLength(1)
  })
  it('refuses strangers, people who left, no title and a false date', async () => {
    docs.set('hr_employees/e1', { email: 'exe@x.com', status: 'exited' })
    for (const extra of [{}, { assignee: 'no@x.com' }, { assignee: '' }, { assignee: 'a/b' }, { assignee: MGR, title: '' }, { assignee: MGR, dueDate: '2026-02-30' }, { assignee: MGR, unitId: 'H1' }]) expect(await code(task(extra))).toBe('invalid-argument')
    expect(under('crm_tasks')).toEqual([])
  })
})

describe('R10.7 delay alerts', () => {
  const late = (id = 'a', extra: Partial<Activity> = {}) => act(id, '2026-12-01', '2026-12-05', extra)
  const run = (iso = `${TODAY}T06:00:00Z`) => runDelayAlerts(db, new Date(iso))
  const notes = () => under('notifications')
  it('tells admins and manage roles once per activity and planned finish', async () => {
    roles()
    people([ADM, 'admin'], [MGR, 'manager'], ['exe@x.com', 'executive'], ['off@x.com', 'admin', 'Inactive'], ['left@x.com', 'manager'])
    docs.set('hr_employees/e1', { email: 'left@x.com', status: 'exited' })
    await plan([late()])
    expect([await run(), await run('2026-12-23T06:00:00Z')]).toEqual([1, 0])
    expect(notes().map(row => row.toEmail).sort()).toEqual([ADM, MGR])
    await plan([late('a', { plannedEnd: '2026-12-06' })], 1)
    expect([await run('2026-12-24T06:00:00Z'), await run('2026-12-25T06:00:00Z')]).toEqual([1, 0])
    expect(notes()).toHaveLength(4)
  })
  it('two runs at once tell once', async () => {
    people([ADM, 'admin'])
    await plan([late()])
    expect((await Promise.all([run(), run()])).reduce((a, b) => a + b)).toBe(1)
    expect(notes()).toHaveLength(1)
  })
  it('is silent when off, for finished and cancelled work and when nobody is there to tell', async () => {
    await plan([late()])
    expect(await run()).toBe(0)
    people([ADM, 'admin'])
    roles({ alertDays: 0 })
    expect(await run()).toBe(0)
    roles()
    await plan([late('a', { cancelled: true }), late('b', { actualStart: '2026-12-01', actualEnd: '2026-12-20' })], 1)
    expect(await run()).toBe(0)
    expect(under('con_alerts')).toEqual([])
  })
  it('nobody to tell today does not mean never told', async () => {
    await plan([late()])
    await run()
    people([ADM, 'admin'])
    expect(await run('2026-12-23T06:00:00Z')).toBe(1)
  })
  it('counts days in India', async () => {
    people([ADM, 'admin'])
    await plan([act('a', '2026-12-20', '2026-12-20')])
    expect([await run('2026-12-22T18:29:59Z'), await run('2026-12-22T18:30:00Z')]).toEqual([0, 1])
  })
  it('one broken plan does not silence the other sites', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    people([ADM, 'admin'])
    docs.set('con_schedules/u-A', { projectId: P, unitId: 'A', activities: [act('x', '', ''), act('y', '2026-12-01', '2026-12-02', { dependsOn: ['x'] })], rev: 1, history: [] })
    await plan([late()])
    expect(await run()).toBe(1)
  })
  it('a second run on one day adds to the first notice, not over it', async () => {
    people([ADM, 'admin'])
    await plan([late('Slab')])
    await run()
    await plan([late('Slab'), late('Walls')], 1)
    await run()
    const told = notes().map(row => row.title).join()
    expect(told).toContain('Walls')
    expect(told).toContain('Slab')
  })
  it('names every late activity, or says how many more there are', async () => {
    people([ADM, 'admin'])
    await plan(Array.from({ length: 12 }, (_, n) => late(`a${n}`, { name: `Activity number ${n} on the upper floor east side` })))
    await run()
    expect(notes()[0].title).toMatch(/number 11 on|more/)
  })
  it('never throws, whatever the time or the data', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    people([ADM, 'admin'])
    docs.set('con_schedules/bad', { projectId: P, unitId: '', activities: 'x' })
    await expect(run()).resolves.toBe(0)
    await expect(runDelayAlerts(db, new Date(NaN))).resolves.toBe(0)
    await expect(runDelayAlerts(null as never, new Date())).resolves.toBe(0)
  })
})

describe('no hard delete', () => {
  it('there is no delete call, and the server never removes a record or a file', async () => {
    const { readdirSync, readFileSync } = await import('node:fs')
    const source = readdirSync(__dirname).filter(name => !name.includes('.test.')).map(name => readFileSync(`${__dirname}/${name}`, 'utf8')).join('\n')
    expect(source).not.toMatch(/\.delete\(\)|tx\.delete|recursiveDelete/)
  })
})
