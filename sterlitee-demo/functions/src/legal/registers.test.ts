import { beforeEach, describe, expect, it, vi } from 'vitest'
import { docs, firestoreMock, reset } from '../partners/occFirestore.testutil'

vi.mock('firebase-admin/firestore', () => firestoreMock)
vi.mock('firebase-admin/storage', () => ({ getStorage: () => ({}) }))
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (handler: unknown) => handler }
})
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_options: unknown, handler: unknown) => handler }))
vi.mock('../options', () => ({}))

const registers = await import('./registers')
const { runLegalReminders } = await import('./reminders')
const { legalAccessSet } = await import('./documents')
const { blockers } = await import('../privacy/store')
const db = firestoreMock.getFirestore()

const call = (fn: unknown, email: string, data: object = {}) =>
  (fn as (request: object) => Promise<any>)({ auth: { token: { email, email_verified: true } }, data })
const obligation = (extra: object = {}, email = 'adm@x.com') => call(registers.legalObligationSave, email, { title: 'Secret renewal', dueDate: '2027-03-01', owners: ['mgr@x.com'], ...extra })
const rows = (prefix: string) => [...docs].filter(([path]) => path.startsWith(`${prefix}/`)).map(([, row]) => row)
const run = (day: string) => runLegalReminders(db as never, new Date(`${day}T09:00:00+05:30`))

beforeEach(() => {
  reset()
  const users = [['adm', 'admin'], ['mgr', 'manager'], ['exe', 'executive']]
  for (const [name, role] of users) docs.set(`allowlist/${name}@x.com`, { role })
  docs.set('shared_documents/access', { doc: { users: users.map(([name, roleId]) => ({ email: `${name}@x.com`, name, roleId, status: 'Active' })) } })
  docs.set('legal_settings/main', { manageRoles: ['manager'], version: 1 })
  docs.set('crm_deals/d1', {})
})

describe('reminders', () => {
  it('sends each step once, as a task and a notice, even when the job runs twice', async () => {
    await obligation()
    expect(await run('2026-11-01')).toBe(0)
    expect(await run('2026-12-01')).toBe(1)
    expect(await run('2026-12-01')).toBe(0)
    expect(await run('2027-02-23')).toBe(1)
    expect(await run('2027-03-05')).toBe(1)
    expect(await run('2027-03-06')).toBe(0)
    expect(rows('crm_tasks')).toHaveLength(3)
    expect(JSON.stringify(rows('crm_tasks'))).not.toContain('Secret')
  })

  it('gives a record already past only the overdue notice', async () => {
    await obligation({ dueDate: '2026-01-01' })
    await run('2026-12-22')
    await run('2026-12-23')
    expect(rows('notifications')).toMatchObject([{ title: 'Legal obligation due: overdue since 01 Jan 2026: Secret renewal' }])
  })

  it('keeps a restricted one to people with access, with no task and no words from it', async () => {
    const { id } = await obligation({ restricted: true })
    await run('2027-02-28')
    // The owner has no grant, so it falls back to the admins.
    expect(rows('notifications')).toMatchObject([{ toEmail: 'adm@x.com', title: 'A legal reminder needs your attention' }])
    expect(rows('crm_tasks')).toEqual([])
    await expect(call(registers.legalObligationSave, 'mgr@x.com', { id, rev: 1, title: 't', dueDate: '2027-01-01' })).rejects.toMatchObject({ code: 'not-found' })
    expect((await call(registers.legalRegisterList, 'mgr@x.com', { kind: 'obligation' })).items).toEqual([])
    await call(legalAccessSet, 'adm@x.com', { docId: id, kind: 'obligation', restricted: true, allowed: ['mgr@x.com'] })
    expect((await call(registers.legalRegisterList, 'mgr@x.com', { kind: 'obligation' })).items).toHaveLength(1)
  })

  it('skips a person who left', async () => {
    await obligation()
    docs.set('hr_employees/e1', { email: 'mgr@x.com', status: 'exited' })
    await run('2027-02-28')
    expect(rows('notifications').map(row => row.toEmail)).toEqual(['adm@x.com'])
  })

  it('reminds of hearings and keeps the history of a moved date', async () => {
    const { id } = await call(registers.legalCaseSave, 'adm@x.com', { title: 'Plot dispute' })
    const { hearingId } = await call(registers.legalHearingSave, 'adm@x.com', { caseId: id, rev: 1, date: '2027-01-10' })
    expect(await run('2027-01-05')).toBe(1)
    await call(registers.legalHearingSave, 'adm@x.com', { caseId: id, rev: 2, hearingId, date: '2027-01-20' })
    expect(await run('2027-01-15')).toBe(1)
    expect(docs.get(`legal_cases/${id}`)!.history.at(-1)).toMatchObject({ field: 'date', from: '2027-01-10', to: '2027-01-20' })
  })
})

describe('a partial save', () => {
  it('keeps what it leaves out, clears only on an empty value and records link changes', async () => {
    const { id } = await obligation({ links: [{ kind: 'deal', id: 'd1' }], done: true, outcome: 'Renewed' })
    await call(registers.legalObligationSave, 'adm@x.com', { id, rev: 1 })
    expect(docs.get(`legal_obligations/${id}`)).toMatchObject({ title: 'Secret renewal', status: 'done', outcome: 'Renewed', owners: ['mgr@x.com'], links: [{ kind: 'deal', id: 'd1' }] })
    await call(registers.legalObligationSave, 'adm@x.com', { id, rev: 2, links: [] })
    expect(docs.get(`legal_obligations/${id}`)!.history.at(-1)).toMatchObject({ field: 'links', to: [] })
  })

  it('archives the reminder task of a date that no longer stands, and moves old history aside', async () => {
    const { id } = await obligation()
    await run('2027-02-28')
    const old = Array.from({ length: 500 }, () => ({ field: 'x' }))
    docs.set(`legal_obligations/${id}`, { ...docs.get(`legal_obligations/${id}`)!, history: old })
    await call(registers.legalObligationSave, 'adm@x.com', { id, rev: 1, dueDate: '2027-09-01' })
    expect(rows('crm_tasks')).toMatchObject([{ archived: true }])
    expect(docs.get(`legal_obligations/${id}/history/2`)!.changes).toHaveLength(1)
    expect(docs.get(`legal_obligations/${id}`)!.history).toHaveLength(500)
  })
})

describe('erasing personal details', () => {
  it('is blocked by a case linked to the person until it is closed', async () => {
    const links = [{ kind: 'deal', id: 'd1' }]
    const { id } = await call(registers.legalCaseSave, 'adm@x.com', { title: 'Plot dispute', links })
    const blocked = () => blockers(db as never, { customerIds: [], dealIds: ['d1'], bookingIds: [], names: [], contacts: [] }, { phone: '', email: '' })
    expect(await blocked()).toEqual(['a legal record blocks it'])
    await call(registers.legalCaseSave, 'adm@x.com', { id, rev: 1, title: 'Plot dispute', links, status: 'closed' })
    expect(await blocked()).toEqual([])
  })
})
