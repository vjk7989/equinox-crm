import { beforeEach, describe, expect, it, vi } from 'vitest'

type Data = Record<string, unknown>
const fake = vi.hoisted(() => {
  const docs = new Map<string, Record<string, unknown>>()
  const query = (name: string, filters: Array<[string, string, unknown]> = []) => ({
    where: (field: string, op: string, value: unknown) => query(name, [...filters, [field, op, value]]),
    orderBy: () => query(name, filters),
    limit: () => query(name, filters),
    get: async () => ({
      docs: [...docs.entries()].filter(([path, data]) => path.startsWith(`${name}/`) && filters.every(([f, op, v]) => {
        const x = data[f] as never
        return op === '==' ? x === v : op === '>=' ? x >= (v as never) : x <= (v as never)
      })).map(([path, data]) => ({ id: path.split('/').pop(), data: () => structuredClone(data) })),
    }),
  })
  const db = {
    doc: (path: string) => ({ get: async () => ({ exists: docs.has(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) }) }),
    collection: (name: string) => query(name),
  }
  return { docs, db, handlers: [] as Array<(r: unknown) => Promise<unknown>> }
})

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db }))
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (handler: (r: unknown) => Promise<unknown>) => handler }
})

const { greConfig, greLookup, greToday, greRecords } = await import('./greDesk')
const run = (fn: unknown, email: string | null, data: unknown = {}, provider = 'custom') =>
  (fn as (r: unknown) => Promise<unknown>)({ auth: email ? { token: { email, email_verified: true, firebase: { sign_in_provider: provider } } } : undefined, data })
const DESK = 'desk@x.com'
const set = (path: string, data: Data) => fake.docs.set(path, data)
const gre = (permissions: Data = {}) => set('shared_documents/crm_settings', { doc: { gre: { permissions }, validation: { phoneLength: 10 } } })

beforeEach(() => {
  fake.docs.clear()
  set(`allowlist/${DESK}`, { role: 'gre-desk' })
  set('allowlist/exec@x.com', { role: 'executive' })
  set('allowlist/boss@x.com', { role: 'admin' })
  set('shared_documents/access', { doc: { users: [{ email: 'Host@x.com', name: 'Host', roleId: 'executive', status: 'Active' }, { email: DESK, name: 'Desk', roleId: 'gre-desk', status: 'Active' }] } })
  gre()
})

describe('requireDesk', () => {
  it('lets the desk (custom token) and admin in, refuses everyone else', async () => {
    await expect(run(greConfig, DESK)).resolves.toBeTruthy()
    await expect(run(greConfig, 'boss@x.com', {}, 'google.com')).resolves.toBeTruthy()
    await expect(run(greConfig, 'exec@x.com')).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(run(greConfig, null)).rejects.toMatchObject({ code: 'unauthenticated' })
  })
  it('refuses a desk account signed in with Google', async () => {
    await expect(run(greConfig, DESK, {}, 'google.com')).rejects.toMatchObject({ code: 'permission-denied' })
  })
})

describe('greConfig', () => {
  it('returns enabled categories, resolved options and hosts without the desk account', async () => {
    gre({})
    set('shared_documents/crm_settings', { doc: { gre: { categories: { cp: { enabled: false } } }, validation: { phoneLength: 8 } } })
    const out = (await run(greConfig, DESK)) as { categories: Data; hosts: Data[]; options: Record<string, string[]>; phoneLength: number }
    expect(Object.keys(out.categories)).toEqual(['direct', 'cpCustomer'])
    expect(out.hosts).toEqual([{ email: 'host@x.com', name: 'Host' }])
    expect(out.phoneLength).toBe(8)
    expect(out.options.profession).toContain('Doctor')
  })
  it('sends the desk its session limits and masking answer, never the role lists', async () => {
    type Out = { security: Data; maskPhones: boolean }
    expect(await run(greConfig, DESK)).toMatchObject({ security: { idleMinutes: 30, maxHours: 12, deskTimeout: false }, maskPhones: false })
    set('shared_documents/crm_settings', { doc: { security: { idleMinutes: 15, maxHours: 999, deskTimeout: true, maskedRoles: ['gre-desk', 'executive'], teamOnlyRoles: ['executive'] } } })
    const out = (await run(greConfig, DESK)) as Out
    expect(out.security).toEqual({ idleMinutes: 15, maxHours: 12, deskTimeout: true })
    expect(out.maskPhones).toBe(true)
    expect(JSON.stringify(out)).not.toMatch(/maskedRoles|teamOnlyRoles|exportRoles/)
    expect(((await run(greConfig, 'boss@x.com', {}, 'google.com')) as Out).maskPhones).toBe(false)
  })
})

describe('permission toggles', () => {
  it('greToday needs todayList (on by default) and mine needs ownHistory (off)', async () => {
    set('gre_checkins/a', { entryId: 'a', slNo: 1, date: new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10), time: '10:00', category: 'direct', name: 'Asha', host: { name: 'Host' }, deskEmail: DESK })
    expect(await run(greToday, DESK, { scope: 'today' })).toEqual([expect.objectContaining({ entryId: 'a', name: 'Asha', hostName: 'Host' })])
    await expect(run(greToday, DESK, { scope: 'mine' })).rejects.toMatchObject({ code: 'permission-denied' })
    gre({ ownHistory: true })
    expect(await run(greToday, DESK, { scope: 'mine' })).toHaveLength(1)
  })
  it('greRecords is denied until the admin allows it, and skips archived leads', async () => {
    await expect(run(greRecords, DESK, { kind: 'leads' })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(run(greRecords, DESK, { kind: 'visits' })).rejects.toMatchObject({ code: 'permission-denied' })
    gre({ readLeads: true })
    set('shared_documents/lead_settings', { doc: { statuses: [{ id: 's', label: 'Site Visit Done' }] } })
    set('crm_leads/1', { name: 'Live', phone: '9', status: 's', exec: 'E', created: '2026-01-01T00:00:00.000Z' })
    set('crm_leads/2', { name: 'Gone', archived: true })
    expect(await run(greRecords, DESK, { kind: 'leads' })).toEqual([expect.objectContaining({ name: 'Live', status: 'Site Visit Done' })])
    await expect(run(greRecords, DESK, { kind: 'other' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})

describe('greLookup', () => {
  it('returns a summary only, never phones or lead data', async () => {
    set('gre_checkins/a', { mobile: '9876543210', date: '2026-12-01', time: '10:00', category: 'direct', host: { name: 'Host' } })
    set('crm_leads/L1', { phoneKey: '9876543210', cpName: 'Ravi', partner: 'Acme', created: '2026-11-01T00:00:00.000Z', phone: '9876543210' })
    const out = await run(greLookup, DESK, { mobile: '98765 43210', category: 'direct' })
    expect(out).toEqual({ returning: { count: 1, lastDate: '2026-12-01', attendedBy: 'Host', category: 'direct' }, registration: { cpName: 'Ravi', cpCompany: 'Acme', date: '2026-11-01' } })
    expect(JSON.stringify(out)).not.toContain('9876543210')
  })
  it('gives nothing when both toggles are off, and ignores archived leads', async () => {
    set('crm_leads/L1', { phoneKey: '9876543210', cpName: 'Ravi', archived: true })
    expect(await run(greLookup, DESK, { mobile: '9876543210', category: 'direct' })).toEqual({ returning: null, registration: null })
    gre({ returningSummary: false, cpMatch: false })
    expect(await run(greLookup, DESK, { mobile: '9876543210', category: 'direct' })).toEqual({ returning: null, registration: null })
  })
  it('rejects a short mobile and an unknown category', async () => {
    await expect(run(greLookup, DESK, { mobile: '123', category: 'direct' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(run(greLookup, DESK, { mobile: '9876543210', category: 'x' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})
