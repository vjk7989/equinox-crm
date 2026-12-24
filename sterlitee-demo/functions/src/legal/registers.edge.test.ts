// R8.4 and R8.5 edges: hidden means missing in every call, nothing is lost, 'closed' always exists, the access log is for admins.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { docs, firestoreMock, hooks, reset } from '../partners/occFirestore.testutil'

vi.mock('firebase-admin/firestore', () => firestoreMock)
vi.mock('firebase-admin/storage', () => ({ getStorage: () => ({}) }))
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (handler: unknown) => handler }
})
vi.mock('../options', () => ({}))

const { legalCaseSave, legalHearingSave, legalObligationSave, legalRegisterList } = await import('./registers')
const { legalAccessLog, legalAccessSet, legalSettingsSave } = await import('./documents')
const { blockers } = await import('../privacy/store')
const db = firestoreMock.getFirestore()

const raw = (fn: unknown, request: object) => (fn as (request: object) => Promise<any>)(request)
const call = (fn: unknown, email: string, data: unknown = {}) => raw(fn, { auth: { token: { email, email_verified: true } }, data })
const outcome = (run: Promise<unknown>) => run.then(value => ({ value }), error => ({ code: error.code, message: error.message }))
const MISSING = { code: 'not-found', message: 'Document not found' }
const DUTY = { title: 'Secret renewal', dueDate: '2027-03-01' }
const duty = async (extra: object = {}, email = 'adm@x.com') => (await call(legalObligationSave, email, { ...DUTY, ...extra })).id as string
const suit = async (extra: object = {}, email = 'adm@x.com') => (await call(legalCaseSave, email, { title: 'Secret dispute', ...extra })).id as string
const obligation = (id: string) => docs.get(`legal_obligations/${id}`)!
const legalCase = (id: string) => docs.get(`legal_cases/${id}`)!
const log = () => [...docs].filter(([path]) => path.startsWith('legal_access_log/')).map(([, row]) => row)

beforeEach(() => {
  reset()
  for (const [name, role] of [['adm', 'admin'], ['mgr', 'manager'], ['mgr2', 'manager'], ['exe', 'executive'], ['acc', 'accounts']]) docs.set(`allowlist/${name}@x.com`, { role })
  docs.set('legal_settings/main', { manageRoles: ['manager'], viewRoles: ['executive'], version: 1 })
  docs.set('crm_deals/d1', {})
})

describe('a hidden record answers like a missing one', () => {
  it.each(['mgr@x.com', 'exe@x.com', 'acc@x.com'])('in every save, with good or bad input, for %s', async email => {
    const caseId = await suit({ restricted: true })
    await call(legalHearingSave, 'adm@x.com', { caseId, rev: 1, date: '2027-01-10' })
    const dutyId = await duty({ restricted: true })
    const before = JSON.stringify([legalCase(caseId), obligation(dutyId)])
    for (const extra of [{}, { rev: 99 }, { title: '' }, { dueDate: 'x', status: 'nope', date: 'x' }, { links: [{ kind: 'deal', id: 'gone' }] }, { hearingId: 'h1' }, { hearingId: 'h9' }]) {
      for (const id of [caseId, 'nope']) {
        expect(await outcome(call(legalCaseSave, email, { title: 't', id, rev: 2, ...extra }))).toEqual(MISSING)
        expect(await outcome(call(legalHearingSave, email, { caseId: id, rev: 2, date: '2027-01-11', ...extra }))).toEqual(MISSING)
      }
      for (const id of [dutyId, 'nope']) expect(await outcome(call(legalObligationSave, email, { ...DUTY, id, rev: 1, ...extra }))).toEqual(MISSING)
    }
    expect(JSON.stringify([legalCase(caseId), obligation(dutyId)])).toBe(before)
  })

  it.each(['case', 'obligation'])('in the %s list, its counts and its refusals', async kind => {
    const make = kind === 'case' ? suit : duty
    const seen = () => Promise.all(['mgr@x.com', 'exe@x.com', 'acc@x.com'].flatMap(email => [false, true].map(archived => outcome(call(legalRegisterList, email, { kind, archived })))))
    const before = await seen()
    await make({ restricted: true })
    await make({ restricted: true, archived: true })
    expect(await seen()).toEqual(before)
  })

  it('does not say there are more when only hidden ones are over the limit', async () => {
    const id = await duty()
    for (let n = 0; n < 500; n += 1) docs.set(`legal_obligations/hidden${n}`, { ...obligation(id), restricted: true })
    expect(await call(legalRegisterList, 'mgr@x.com', { kind: 'obligation' })).toMatchObject({ more: false, items: [{ id }] })
    expect(await call(legalRegisterList, 'adm@x.com', { kind: 'obligation' })).toMatchObject({ more: true })
  })

  it('from the moment access is removed, even while a save is running', async () => {
    const id = await suit({}, 'mgr@x.com')
    const hide = () => docs.set(`legal_cases/${id}`, { ...legalCase(id), restricted: true, allowed: [] })
    hooks.beforeCommit = hide
    expect(await outcome(call(legalHearingSave, 'mgr@x.com', { caseId: id, rev: 1, date: '2027-01-10' }))).toEqual(MISSING)
    docs.set(`legal_cases/${id}`, { ...legalCase(id), restricted: false })
    hooks.beforeCommit = hide
    expect(await outcome(call(legalCaseSave, 'mgr@x.com', { id, rev: 1, title: 'Late' }))).toEqual(MISSING)
    expect(legalCase(id)).toMatchObject({ title: 'Secret dispute', hearings: [] })
  })

  it('cannot be linked to, by any made-up kind', async () => {
    const id = await suit({ restricted: true })
    const link = (kind: string, target: string) => outcome(call(legalObligationSave, 'mgr@x.com', { ...DUTY, links: [{ kind, id: target }] }))
    for (const kind of ['case', 'obligation', 'document']) expect(await link(kind, id)).toEqual(await link(kind, 'nope'))
    const answer = await link('deal', id)
    expect(answer).toMatchObject({ code: 'invalid-argument' })
    expect(JSON.stringify(answer)).not.toContain(id)
  })
})

describe('legalAccessSet with a kind', () => {
  it('changes only that kind, logs it, and lets a named viewer read but not change', async () => {
    // Only a role with the Legal page can be named.
    docs.set('legal_settings/main', { ...docs.get('legal_settings/main')!, viewRoles: ['executive', 'accounts'] })
    const id = await suit({ restricted: true })
    expect(await outcome(call(legalAccessSet, 'adm@x.com', { docId: id, kind: 'obligation', restricted: true, allowed: [] }))).toEqual(MISSING)
    expect(await outcome(call(legalAccessSet, 'adm@x.com', { docId: id, restricted: true, allowed: [] }))).toEqual(MISSING)
    await call(legalAccessSet, 'adm@x.com', { docId: id, kind: 'case', restricted: true, allowed: [' ACC@x.com '] })
    const { items, canManage } = await call(legalRegisterList, 'acc@x.com', { kind: 'case' })
    expect(items).toMatchObject([{ id }])
    expect(items[0]).not.toHaveProperty('allowed')
    expect(canManage).toBe(false)
    // A named person has the Legal page, so the other register opens; it holds nothing for them.
    expect((await call(legalRegisterList, 'acc@x.com', { kind: 'obligation' })).items).toEqual([])
    expect(await outcome(call(legalCaseSave, 'acc@x.com', { id, rev: 2, title: 'x' }))).toMatchObject({ code: 'permission-denied' })
    expect(log().map(row => `${row.action}:${row.email}`)).toEqual(['restrict:', 'grant:acc@x.com'])
  })

  it.each(['constructor', '__proto__', 'toString', '', 'cases', 7, {}])('refuses the kind %j', async kind => {
    const id = await suit()
    expect(await outcome(call(legalAccessSet, 'adm@x.com', { docId: id, kind, restricted: true, allowed: [] }))).toMatchObject({ code: 'invalid-argument' })
    expect(legalCase(id).restricted).toBe(false)
  })

  it('is admin only, with one answer for real and missing ids of each kind', async () => {
    const id = await suit({ restricted: true }, 'mgr@x.com')
    for (const kind of ['case', 'obligation']) for (const docId of [id, 'nope']) {
      expect(await outcome(call(legalAccessSet, 'mgr@x.com', { docId, kind, restricted: false, allowed: [] }))).toEqual({ code: 'permission-denied', message: 'Admins only' })
    }
  })

  it('cannot be stood in for by an ordinary save', async () => {
    const id = await duty({ restricted: true }, 'mgr@x.com')
    await call(legalObligationSave, 'mgr@x.com', { ...DUTY, id, rev: 1, restricted: false, allowed: ['exe@x.com'], history: [], createdBy: 'x' })
    expect(obligation(id)).toMatchObject({ restricted: true, allowed: ['mgr@x.com'], createdBy: 'mgr@x.com' })
  })
})

describe('who may call', () => {
  const ALL = { legalCaseSave, legalHearingSave, legalObligationSave, legalRegisterList, legalAccessSet, legalAccessLog }
  it.each(Object.entries(ALL))('%s refuses signed-out, unverified, portal, uninvited and exited callers', async (_, fn) => {
    const data = { ...DUTY, kind: 'case', caseId: 'a', docId: 'a' }
    const ask = (token?: object) => outcome(raw(fn, { auth: token && { token }, data }))
    expect(await ask()).toMatchObject({ code: 'unauthenticated' })
    expect(await ask({ email: 'adm@x.com', email_verified: false })).toMatchObject({ code: 'unauthenticated' })
    for (const claim of ['portalCustomerId', 'portalPartnerId']) expect(await ask({ email: 'adm@x.com', email_verified: true, [claim]: 'c1' })).toMatchObject({ code: 'permission-denied' })
    expect(await ask({ email: 'who@x.com', email_verified: true })).toMatchObject({ code: 'permission-denied' })
    docs.set('hr_employees/e1', { email: 'ADM@x.com', status: 'exited' })
    expect(await ask({ email: 'adm@x.com', email_verified: true })).toMatchObject({ code: 'permission-denied' })
  })

  it('lets a viewer read but not create or change', async () => {
    const id = await duty()
    expect((await call(legalRegisterList, 'exe@x.com', { kind: 'obligation' })).items).toHaveLength(1)
    expect(await outcome(call(legalObligationSave, 'exe@x.com', { ...DUTY, id, rev: 1 }))).toMatchObject({ code: 'permission-denied' })
    expect(await outcome(call(legalObligationSave, 'exe@x.com', DUTY))).toMatchObject({ code: 'permission-denied' })
  })
})

describe('dates', () => {
  it.each(['2028-02-29', '2027-12-31', '2027-01-01'])('takes %s', async date => {
    expect(obligation(await duty({ dueDate: date })).dueDate).toBe(date)
  })
  it.each(['2027-02-29', '2027-02-30', '2027-04-31', '', undefined, null, 20270301, '01-03-2027'])('refuses %j', async dueDate => {
    expect(await outcome(call(legalObligationSave, 'adm@x.com', { ...DUTY, dueDate }))).toMatchObject({ code: 'invalid-argument' })
  })
  it.each(['2027-13-01', '2027-00-10', '2027-01-32'])('refuses the impossible date %s with a clear message', async date => {
    const caseId = await suit()
    expect(await outcome(call(legalObligationSave, 'adm@x.com', { ...DUTY, dueDate: date }))).toEqual({ code: 'invalid-argument', message: 'Due date is not a date' })
    expect(await outcome(call(legalHearingSave, 'adm@x.com', { caseId, rev: 1, date }))).toEqual({ code: 'invalid-argument', message: 'Hearing date is not a date' })
  })
})

describe('nothing is lost', () => {
  it('keeps every change of date and outcome, with who and when', async () => {
    const id = await duty({}, 'mgr@x.com')
    await call(legalObligationSave, 'mgr@x.com', { ...DUTY, id, rev: 1, dueDate: '2027-02-01' })
    await call(legalObligationSave, 'adm@x.com', { ...DUTY, id, rev: 2, dueDate: '2027-04-01', done: true, outcome: 'Renewed' })
    expect(obligation(id).history).toMatchObject([
      { by: 'mgr@x.com', field: 'dueDate', from: '2027-03-01', to: '2027-02-01' },
      { by: 'adm@x.com', field: 'dueDate', from: '2027-02-01', to: '2027-04-01' },
      { field: 'status', from: 'open', to: 'done' }, { field: 'outcome', from: '', to: 'Renewed' },
    ])
    expect(obligation(id).history.every((row: { at: string }) => !Number.isNaN(Date.parse(row.at)))).toBe(true)
  })

  it('cancels a hearing without removing it, and a case save leaves hearings alone', async () => {
    const id = await suit()
    await call(legalHearingSave, 'adm@x.com', { caseId: id, rev: 1, date: '2027-01-10' })
    await call(legalHearingSave, 'adm@x.com', { caseId: id, rev: 2, date: '2027-01-11' })
    await call(legalHearingSave, 'adm@x.com', { caseId: id, rev: 3, hearingId: 'h1', date: '2027-01-10', cancelled: true, outcome: 'Adjourned' })
    await call(legalCaseSave, 'adm@x.com', { id, rev: 4, title: 'Renamed', hearings: [], archived: true })
    expect(legalCase(id)).toMatchObject({ archived: true, hearings: [{ id: 'h1', cancelled: true }, { id: 'h2', cancelled: false }] })
    expect(legalCase(id).history.map((row: any) => `${row.hearingId ?? ''}:${row.field}`)).toEqual(['h1:hearing', 'h2:hearing', 'h1:outcome', 'h1:cancelled', ':title', ':archived'])
    expect(await outcome(call(legalHearingSave, 'adm@x.com', { caseId: id, rev: 5, hearingId: 'h9', date: '2027-01-10' }))).toMatchObject({ code: 'not-found' })
  })

  it('refuses an old, missing or text revision', async () => {
    const [id, caseId] = [await duty(), await suit()]
    for (const rev of [0, 2, undefined, '1']) {
      expect(await outcome(call(legalObligationSave, 'adm@x.com', { ...DUTY, id, rev }))).toMatchObject({ code: 'aborted' })
      expect(await outcome(call(legalCaseSave, 'adm@x.com', { title: 't', id: caseId, rev }))).toMatchObject({ code: 'aborted' })
      expect(await outcome(call(legalHearingSave, 'adm@x.com', { caseId, rev, date: '2027-01-10' }))).toMatchObject({ code: 'aborted' })
    }
  })

  it('lets one of two saves at the same moment win', async () => {
    const id = await suit()
    const hearing = (date: string) => outcome(call(legalHearingSave, 'mgr@x.com', { caseId: id, rev: 1, date }))
    const results = await Promise.all([hearing('2027-01-10'), hearing('2027-01-11')])
    expect(results.filter(row => 'code' in row && row.code === 'aborted')).toHaveLength(1)
    expect(legalCase(id).hearings).toHaveLength(1)
  })
})

describe("the status 'closed'", () => {
  const settings = (data: object, version = 1) => call(legalSettingsSave, 'adm@x.com', { version, ...data })
  const blocked = () => blockers(db as never, { customerIds: [], dealIds: ['d1'], bookingIds: [], names: [], contacts: [] }, { phone: '', email: '' })

  it.each([
    ['left out', [{ id: 'open', label: 'Open' }]], ['an empty list', []],
    ['switched off', [{ id: 'open', label: 'Open' }, { id: 'closed', label: 'Closed', active: false }]], ['not a list', 'x'],
  ])('stays usable and still frees an erase when %s', async (_, caseStatuses) => {
    const links = [{ kind: 'deal', id: 'd1' }]
    const id = await suit({ links })
    await settings({ caseStatuses })
    expect(await blocked()).toEqual(['a legal record blocks it'])
    await call(legalCaseSave, 'adm@x.com', { id, rev: 1, title: 't', links, status: 'closed' })
    expect(legalCase(id)).toMatchObject({ status: 'closed', links })
    expect(await blocked()).toEqual([])
  })

  it('lets a case keep a status that was switched off, and no other case pick it', async () => {
    const id = await suit({ status: 'stayed' })
    await settings({ caseStatuses: [{ id: 'open', label: 'Open' }] })
    await call(legalCaseSave, 'adm@x.com', { id, rev: 1, title: 't', status: 'stayed' })
    expect(await outcome(call(legalCaseSave, 'adm@x.com', { title: 't', status: 'stayed' }))).toMatchObject({ code: 'invalid-argument' })
  })

  it('blocks an erase for a restricted case without naming it', async () => {
    const id = await suit({ restricted: true, links: [{ kind: 'deal', id: 'd1' }] })
    expect(await blocked()).toEqual(['a legal record blocks it'])
    expect(JSON.stringify(await blocked())).not.toContain(id)
  })
})

describe('legalAccessLog', () => {
  const fill = (count: number) => {
    for (let n = 0; n < count; n += 1) docs.set(`legal_access_log/l${n}`, { docId: n % 2 ? 'odd' : 'even', action: 'open', by: 'adm@x.com', at: new Date(Date.UTC(2027, 0, 1, 0, n * 7 % count)).toISOString() })
  }
  it('refuses everyone but an admin, managers included', async () => {
    for (const email of ['mgr@x.com', 'exe@x.com', 'acc@x.com']) expect(await outcome(call(legalAccessLog, email, { docId: 'odd' }))).toEqual({ code: 'permission-denied', message: 'Admins only' })
  })

  it.each([[undefined, 200], [500, 200], [Infinity, 200], ['x', 200], [-5, 1], [1, 1], [2.9, 2], [200, 200], [201, 200]])('limit %s gives %s, newest first', async (limit, count) => {
    fill(251)
    const newest = [...docs].filter(([path]) => path.startsWith('legal_access_log/')).map(([, row]) => row.at).sort().reverse()
    const { entries, more } = await call(legalAccessLog, 'adm@x.com', { limit })
    expect(entries.map((row: { at: string }) => row.at)).toEqual(newest.slice(0, count))
    expect(more).toBe(true)
  })

  it('gives one record its own newest entries, at most 200', async () => {
    fill(450)
    const { entries, more } = await call(legalAccessLog, 'adm@x.com', { docId: 'odd', limit: 999 })
    expect(entries).toHaveLength(200)
    expect(more).toBe(true)
    expect(entries.every((row: { docId: string }) => row.docId === 'odd')).toBe(true)
    expect(entries.map((row: { at: string }) => row.at)).toEqual(entries.map((row: { at: string }) => row.at).sort().reverse())
    expect(await call(legalAccessLog, 'adm@x.com', { docId: 'nope' })).toEqual({ entries: [], more: false })
  })

  it('does not promise more when the page holds the whole log', async () => {
    fill(200)
    expect((await call(legalAccessLog, 'adm@x.com', { docId: 'odd', limit: 100 })).more).toBe(false)
    expect((await call(legalAccessLog, 'adm@x.com')).more).toBe(false)
  })
})
