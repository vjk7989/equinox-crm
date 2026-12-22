// R8 wiring: page access shared by Privacy and Legal, and the daily reminder run day by day as the schedule does.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { docs, firestoreMock, hooks, reset } from '../partners/occFirestore.testutil'

const schedules = vi.hoisted(() => [] as Record<string, unknown>[])
vi.mock('firebase-admin/firestore', () => firestoreMock)
vi.mock('firebase-admin/storage', () => ({ getStorage: () => ({}) }))
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (handler: unknown) => handler }
})
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (options: Record<string, unknown>, handler: unknown) => { schedules.push(options); return handler } }))
vi.mock('../options', () => ({}))

const { legalAccessSet, legalFileUrl, legalList, legalSave, legalSettingsSave } = await import('./documents')
const { legalCaseSave, legalHearingSave, legalObligationSave, legalRegisterList } = await import('./registers')
const { runLegalReminders } = await import('./reminders')
const { privacySettingsSave } = await import('../privacy/person')
const db = firestoreMock.getFirestore()

const call = (fn: unknown, email: string, data: object = {}) =>
  (fn as (request: object) => Promise<any>)({ auth: { token: { email, email_verified: true } }, data })
const crm = () => docs.get('shared_documents/crm_settings') as Record<string, any>
const lists = () => ({ privacy: crm()?.doc.permissions.privacyRoles, legal: crm()?.doc.permissions.legalRoles })
const rows = (prefix: string) => [...docs].filter(([path]) => path.startsWith(`${prefix}/`)).map(([, row]) => row)

const USERS = [['adm', 'admin'], ['mgr', 'manager'], ['mgr2', 'manager'], ['exe', 'executive']]
beforeEach(() => {
  reset()
  for (const [name, role] of USERS) docs.set(`allowlist/${name}@x.com`, { role })
  docs.set('shared_documents/access', { doc: { users: USERS.map(([name, roleId]) => ({ email: `${name}@x.com`, name, roleId, status: 'Active' })) } })
})

describe('page access lists', () => {
  const OTHER = { theme: 'x', permissions: { pricingRoles: ['manager'], landing: { manager: 'leads' }, privacyRoles: ['hr'], legalRoles: ['accounts'] }, lists: { sources: [{ id: 'web' }] } }
  const stored = () => docs.set('shared_documents/crm_settings', { doc: structuredClone(OTHER), updatedAt: '2026-01-01T00:00:00.000Z' })

  it.each([
    ['privacy', () => call(privacySettingsSave, 'adm@x.com', { version: 0, roles: ['manager'] }), { privacyRoles: ['manager'] }],
    ['legal', () => call(legalSettingsSave, 'adm@x.com', { version: 0, viewRoles: ['executive'], manageRoles: ['manager'] }), { legalRoles: ['executive', 'manager'] }],
  ])('saving %s changes its own list and the version, nothing else', async (_, save, changed) => {
    stored()
    await save()
    expect(crm().doc).toEqual({ ...OTHER, permissions: { ...OTHER.permissions, ...changed } })
    expect(crm().updatedAt).not.toBe('2026-01-01T00:00:00.000Z')
    expect(Object.keys(crm()).sort()).toEqual(['doc', 'updatedAt'])
  })

  it('both saved at the same moment are both kept, first save or not', async () => {
    for (const seed of [() => {}, stored]) {
      docs.delete('shared_documents/crm_settings'); docs.delete('legal_settings/main'); docs.delete('privacy_settings/main')
      seed()
      await Promise.all([
        call(privacySettingsSave, 'adm@x.com', { version: 0, roles: ['manager'] }),
        call(legalSettingsSave, 'adm@x.com', { version: 0, viewRoles: ['executive'], manageRoles: [] }),
      ])
      expect(lists()).toEqual({ privacy: ['manager'], legal: ['executive'] })
    }
  })

  it('one saved inside the other\'s transaction is kept', async () => {
    stored()
    hooks.beforeCommit = () => { const now = crm(); docs.set('shared_documents/crm_settings', { ...now, doc: { ...now.doc, permissions: { ...now.doc.permissions, privacyRoles: ['executive'] } } }) }
    await call(legalSettingsSave, 'adm@x.com', { version: 0, viewRoles: ['manager'], manageRoles: [] })
    expect(lists()).toEqual({ privacy: ['executive'], legal: ['manager'] })
  })

  it('of two legal saves from the same version one is refused and the list follows the other', async () => {
    const results = await Promise.allSettled(['manager', 'executive'].map(role => call(legalSettingsSave, 'adm@x.com', { version: 0, viewRoles: [role], manageRoles: [] })))
    expect(results.map(row => row.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(lists().legal).toEqual(docs.get('legal_settings/main')!.viewRoles)
  })

  it('a refused save publishes nothing', async () => {
    stored()
    const before = structuredClone(crm())
    for (const [email, data] of [['mgr@x.com', { version: 0 }], ['adm@x.com', { version: 7 }], ['adm@x.com', { version: 0, reminderDays: [1, 2, 3, 4, 5, 6, 7] }]] as const) {
      await expect(call(legalSettingsSave, email, { viewRoles: ['manager'], manageRoles: ['manager'], ...data })).rejects.toThrow()
    }
    expect(crm()).toEqual(before)
  })

  it('taking every role off empties the list, and a save that leaves roles out keeps them', async () => {
    await call(legalSettingsSave, 'adm@x.com', { version: 0, viewRoles: ['manager'], manageRoles: ['executive', 'admin'] })
    await call(legalSettingsSave, 'adm@x.com', { version: 1, reminderDays: [5] })
    expect(lists().legal).toEqual(['manager', 'executive'])
    await call(legalSettingsSave, 'adm@x.com', { version: 2, viewRoles: [], manageRoles: [] })
    expect(lists().legal).toEqual([])
  })
})

describe('the daily reminder', () => {
  const DUE = '2027-06-15'
  const at = (days: number, time = '09:00:00') => new Date(Date.parse(`${DUE}T${time}+05:30`) + days * 86_400_000)
  const day = (days: number) => runLegalReminders(db as never, at(days))
  const settings = (extra: object = {}) => docs.set('legal_settings/main', { manageRoles: ['manager'], version: 1, ...extra })
  const duty = async (extra: object = {}) => (await call(legalObligationSave, 'adm@x.com', { title: 'Secret renewal', dueDate: DUE, owners: ['mgr@x.com'], ...extra })).id as string
  const suit = async (extra: object = {}) => {
    const { id } = await call(legalCaseSave, 'adm@x.com', { title: 'Secret dispute', owners: ['mgr@x.com'], court: 'Secret court', caseNumber: 'Secret 7', ...extra })
    await call(legalHearingSave, 'adm@x.com', { caseId: id, rev: 1, date: DUE, purpose: 'Secret witness' })
    return id as string
  }
  const access = (id: string, allowed: string[], kind = 'obligation', restricted = true) => call(legalAccessSet, 'adm@x.com', { docId: id, kind, restricted, allowed })
  const to = () => rows('notifications').map(row => row.toEmail).sort()
  // The days, counted from the due date, on which something went out.
  const sentOn = async (from: number, until: number, skip: number[] = []) => {
    const out: number[] = []
    for (let days = from; days <= until; days += 1) if (!skip.includes(days) && await day(days)) out.push(days)
    return out
  }
  beforeEach(() => settings())

  it('is one job at nine in the morning in India', () => {
    expect(schedules).toEqual([expect.objectContaining({ schedule: '0 9 * * *', timeZone: 'Asia/Kolkata' })])
  })

  it('run every day gives each step on its own day, once', async () => {
    await duty()
    expect(await sentOn(-120, 40)).toEqual([-90, -30, -7, 1])
    expect(rows('crm_tasks')).toHaveLength(4)
    expect(rows('notifications')).toHaveLength(4)
  })
  it('and for a hearing', async () => {
    await suit()
    expect(await sentOn(-30, 20)).toEqual([-7, -1, 1])
  })
  it('missed days are caught up on the next run, once', async () => {
    await duty()
    expect(await sentOn(-120, 10, [-90, -89, -30, 1, 2])).toEqual([-88, -29, -7, 3])
  })
  it('a job stopped past a whole step sends the nearest one alone', async () => {
    await duty()
    expect(await sentOn(-120, 10, Array.from({ length: 90 }, (_, index) => index - 95))).toEqual([-5, 1])
  })

  it('the step starts at midnight in India, not in UTC, and a second run that day adds nothing', async () => {
    await duty()
    expect(await runLegalReminders(db as never, new Date('2027-05-15T18:29:59.999Z'))).toBe(1)
    expect(rows('legal_reminders').map(row => row.step)).toEqual([90])
    expect(await runLegalReminders(db as never, new Date('2027-05-15T18:30:00.000Z'))).toBe(1)
    const before = new Map([...docs].map(([path, row]) => [path, structuredClone(row)]))
    for (const time of ['00:00:00', '09:00:00', '23:59:59']) expect(await runLegalReminders(db as never, at(-30, time))).toBe(0)
    expect(docs).toEqual(before)
  })

  it('steps changed between runs: a sent one is not repeated, a new nearer one is added', async () => {
    await duty()
    expect(await sentOn(-95, -20)).toEqual([-90, -30])
    settings({ reminderDays: [90, 45, 30, 14] })
    expect(await sentOn(-19, 0)).toEqual([-14])
  })

  it('an owner who leaves between two steps gets nothing more; the admin is told instead', async () => {
    await duty()
    await day(-90)
    expect(to()).toEqual(['mgr@x.com'])
    docs.set('hr_employees/e1', { email: 'Mgr@X.com', status: 'exited' })
    await day(-30)
    expect(to()).toEqual(['adm@x.com', 'mgr@x.com'])
    expect(rows('crm_tasks').map(row => row.execEmail)).toEqual(['mgr@x.com', 'adm@x.com'])
  })
  it('one of two owners who left is dropped and the task goes to the other', async () => {
    await duty({ owners: ['mgr@x.com', 'mgr2@x.com'] })
    docs.set('hr_employees/e1', { email: 'mgr@x.com', status: 'exited' })
    await day(-30)
    expect(to()).toEqual(['mgr2@x.com'])
    expect(rows('crm_tasks')[0]).toMatchObject({ execEmail: 'mgr2@x.com', teamEmails: ['mgr2@x.com'], exec: 'mgr2' })
  })
  it('an owner whose role lost access is not told', async () => {
    await duty()
    docs.set('allowlist/mgr@x.com', { role: 'executive' })
    await day(-30)
    expect(to()).toEqual(['adm@x.com'])
  })

  describe('an obligation reopened', () => {
    const mark = (id: string, rev: number, done: boolean) => call(legalObligationSave, 'adm@x.com', { id, rev, done })
    const open = () => rows('crm_tasks').filter(row => row.archived !== true)

    it.each([[-60, [-59, -30, -7, 1]], [-30, [-29, -7, 1]], [-5, [-4, 1]], [20, [21]]])('%i days from the due date is reminded again from the step then due, once each', async (on, then) => {
      const id = await duty()
      await sentOn(-120, on)
      const before = rows('notifications').length
      await mark(id, 1, true)
      expect(open()).toEqual([])
      expect(await day(on)).toBe(0)
      await mark(id, 2, false)
      expect(await sentOn(on + 1, 60)).toEqual(then)
      expect(open()).toHaveLength(then.length)
      expect(rows('notifications')).toHaveLength(before + then.length)
    })
    it('on the same day it was reminded, and twice over, gets one new task each time', async () => {
      const id = await duty()
      await day(-30)
      for (const rev of [1, 3]) {
        await mark(id, rev, true)
        await mark(id, rev + 1, false)
        expect(await day(-30)).toBe(1)
        expect(await day(-30)).toBe(0)
        expect(open()).toHaveLength(1)
      }
    })
    it('is not what an ordinary save, or saving it open again, does', async () => {
      const id = await duty()
      await day(-30)
      await mark(id, 1, false)
      await call(legalObligationSave, 'adm@x.com', { id, rev: 2, title: 'Secret renewal 2' })
      expect(await sentOn(-30, -8)).toEqual([])
      expect(open()).toHaveLength(1)
    })
    it('while restricted still gets plain notices and no task', async () => {
      const id = await duty({ restricted: true })
      await day(-30)
      await mark(id, 1, true)
      await mark(id, 2, false)
      expect(await day(-29)).toBe(1)
      expect(rows('crm_tasks')).toEqual([])
      expect(new Set(rows('notifications').map(row => row.title))).toEqual(new Set(['A legal reminder needs your attention']))
    })
  })

  it('writes dates as people read them, in every month', async () => {
    for (const [dueDate, shown] of [['2027-01-05', '05 Jan 2027'], ['2027-12-30', '30 Dec 2027'], ['2028-02-29', '29 Feb 2028']]) {
      reset(); settings(); docs.set('allowlist/adm@x.com', { role: 'admin' })
      docs.set('shared_documents/access', { doc: { users: [{ email: 'adm@x.com', name: 'adm', roleId: 'admin', status: 'Active' }] } })
      await duty({ dueDate })
      await runLegalReminders(db as never, new Date(`${dueDate}T09:00:00+05:30`))
      await runLegalReminders(db as never, new Date(Date.parse(`${dueDate}T09:00:00+05:30`) + 86_400_000))
      expect(rows('notifications').map(row => row.title)).toEqual([expect.stringContaining(`on ${shown}`), expect.stringContaining(`since ${shown}`)])
      expect(JSON.stringify([rows('notifications').map(row => row.title), rows('crm_tasks').map(row => row.title)])).not.toContain(dueDate)
    }
  })

  describe('naming people on a restricted record', () => {
    const paper = async () => (await call(legalSave, 'adm@x.com', { title: 'Secret deed', typeId: 'other', statusId: 'draft', links: [], restricted: true })).id as string
    const make = { document: paper, case: () => suit({ restricted: true }), obligation: () => duty({ restricted: true }) }
    const seenBy = async (email: string) => Object.fromEntries(await Promise.all([
      ['document', () => call(legalList, email).then(found => found.docs.length)],
      ...(['case', 'obligation'].map(kind => [kind, () => call(legalRegisterList, email, { kind }).then(found => found.items.length)])),
    ].map(async ([kind, read]) => [kind, await (read as () => Promise<number>)().catch(error => error.code)])))
    const all = (value: unknown) => ({ document: value, case: value, obligation: value })

    it.each(['document', 'case', 'obligation'] as const)('a %s takes only those whose role has the page, and changes nothing otherwise', async kind => {
      const id = await make[kind]()
      const before = new Map([...docs].map(([path, row]) => [path, structuredClone(row)]))
      for (const allowed of [['exe@x.com'], ['mgr@x.com', 'exe@x.com'], ['EXE@x.com']]) await expect(access(id, allowed, kind)).rejects.toMatchObject({ code: 'invalid-argument', message: expect.stringContaining('does not have the Legal page') })
      expect(docs).toEqual(before)
      await access(id, ['mgr@x.com', 'adm@x.com'], kind)
      settings({ viewRoles: ['executive'] })
      await access(id, ['mgr@x.com', 'exe@x.com'], kind)
      expect((await seenBy('exe@x.com'))[kind]).toBe(1)
    })
    it('someone whose role lost the page sees nothing until it has it again, though still named', async () => {
      settings({ viewRoles: ['executive'] })
      const ids: string[] = []
      for (const kind of ['document', 'case', 'obligation'] as const) { const id = await make[kind](); ids.push(id); await access(id, ['exe@x.com'], kind) }
      expect(await seenBy('exe@x.com')).toEqual(all(1))
      settings({ viewRoles: [] })
      expect(await seenBy('exe@x.com')).toEqual(all('permission-denied'))
      await expect(call(legalFileUrl, 'exe@x.com', { docId: ids[0] })).rejects.toMatchObject({ code: 'not-found' })
      // An admin can still save the list with them on it, or take them off.
      await access(ids[0], ['exe@x.com', 'mgr@x.com'], 'document')
      settings({ viewRoles: ['executive'] })
      expect(await seenBy('exe@x.com')).toEqual(all(1))
      await access(ids[0], ['mgr@x.com'], 'document')
      expect((await seenBy('exe@x.com')).document).toBe(0)
    })
    it.each(['case', 'obligation'] as const)('a reminder of a %s goes to the admin instead of a named owner without the page', async kind => {
      settings({ viewRoles: ['executive'] })
      const id = await (kind === 'case' ? suit : duty)({ restricted: true, owners: ['exe@x.com'] })
      await access(id, ['exe@x.com'], kind)
      settings({ viewRoles: [] })
      await day(-7)
      expect(to()).toEqual(['adm@x.com'])
      settings({ viewRoles: ['executive'] })
      await day(1)
      expect(to()).toEqual(['adm@x.com', 'exe@x.com'])
    })
  })

  describe.each(['obligation', 'case'] as const)('a restricted %s', kind => {
    const make = (extra: object = {}) => (kind === 'case' ? suit : duty)({ restricted: true, ...extra })
    const out = () => JSON.stringify([...docs].filter(([path]) => /^(notifications|crm_tasks)\//.test(path)))

    it('sends every step once in plain words to the named owner alone, and never a task', async () => {
      const id = await make()
      await access(id, ['mgr@x.com'], kind)
      const sent = await sentOn(-120, 10)
      expect(sent).toEqual(kind === 'case' ? [-7, -1, 1] : [-90, -30, -7, 1])
      expect(rows('crm_tasks')).toEqual([])
      expect(new Set(to())).toEqual(new Set(['mgr@x.com']))
      expect(new Set(rows('notifications').map(row => row.title))).toEqual(new Set(['A legal reminder needs your attention']))
      expect(rows('notifications').every(row => row.leadId === '')).toBe(true)
    })
    it('whose owner is not named, or was named and left, goes to the admin only', async () => {
      settings({ viewRoles: ['executive'] })
      const id = await make({ owners: ['exe@x.com'] })
      await day(-7)
      expect(to()).toEqual(['adm@x.com'])
      await access(id, ['exe@x.com'], kind)
      docs.set('hr_employees/e1', { email: 'exe@x.com', status: 'exited' })
      await day(1)
      expect(to()).toEqual(['adm@x.com', 'adm@x.com'])
      expect(out()).not.toMatch(/Secret|exe@x\.com/)
    })
    it('restricted after two steps leaves no words and no open task from either', async () => {
      const id = await make({ restricted: false })
      await day(-7)
      await day(1)
      expect(out()).toContain('Secret')
      await access(id, [], kind)
      expect(out()).not.toContain('Secret')
      expect(rows('crm_tasks').map(row => row.archived)).toEqual([true, true])
    })
    it('opened up again names it only from the next step on', async () => {
      const id = await make()
      await day(-7)
      await access(id, [], kind, false)
      expect(await day(-6)).toBe(0)
      await day(1)
      expect(rows('crm_tasks')).toHaveLength(1)
      expect(rows('notifications').filter(row => /Secret/.test(row.title))).toHaveLength(1)
    })
  })
})
