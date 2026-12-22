import { beforeEach, describe, expect, it, vi } from 'vitest'

// R2.4/R2.5 edges: what the desk is told about session limits and masking, and that masking never touches its lookup.
const docs = vi.hoisted(() => new Map<string, Record<string, unknown>>())
vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => {
  type Filter = [string, string, unknown]
  const query = (name: string, filters: Filter[] = []): unknown => ({
    where: (...filter: Filter) => query(name, [...filters, filter]),
    orderBy: () => query(name, filters),
    limit: () => query(name, filters),
    get: async () => {
      const rows = [...docs].filter(([path, data]) => path.startsWith(`${name}/`) && filters.every(([field, op, value]) => op !== '==' || data[field] === value))
      return { empty: !rows.length, docs: rows.map(([path, data]) => ({ id: path.split('/').pop(), data: () => structuredClone(data) })) }
    },
  })
  return { getFirestore: () => ({ doc: (path: string) => ({ get: async () => ({ exists: docs.has(path), data: () => structuredClone(docs.get(path)) }) }), collection: query }) }
})
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (handler: unknown) => handler }
})

const { greConfig, greLookup, greRecords } = await import('./greDesk')
const DESK = 'desk@x.com'
const run = (fn: unknown, email: string, data: unknown = {}, provider = 'custom') =>
  (fn as (request: unknown) => Promise<unknown>)({ auth: { token: { email, email_verified: true, firebase: { sign_in_provider: provider } } }, data })
const settings = (doc: Record<string, unknown>) => docs.set('shared_documents/crm_settings', { doc })
type Config = { security: Record<string, unknown>; maskPhones: boolean }
const config = async (security?: unknown, email = DESK) => {
  settings(security === undefined ? {} : { security })
  return (await run(greConfig, email, {}, email === DESK ? 'custom' : 'google.com')) as Config
}

beforeEach(() => {
  docs.clear()
  docs.set(`allowlist/${DESK}`, { role: 'gre-desk' })
  docs.set('allowlist/boss@x.com', { role: 'admin' })
})

describe('greConfig security fields', () => {
  it('sends exactly the three limits, and no role list anywhere in the reply', async () => {
    const roles = ['secret-role-a', 'gre-desk']
    const out = await config({ deskTimeout: true, maskedRoles: roles, teamOnlyRoles: roles, exportRoles: { leads: roles }, settingsRoles: { templates: roles, leadStatuses: roles }, exportPerHour: 3 })
    expect(Object.keys(out.security).sort()).toEqual(['deskTimeout', 'idleMinutes', 'maxHours'])
    expect(JSON.stringify(out)).not.toMatch(/secret-role-a|maskedRoles|teamOnlyRoles|exportRoles|settingsRoles|exportPerHour/)
    expect(out.maskPhones).toBe(true)
  })
  it.each([['missing', undefined], ['null', null], ['text', 'on'], ['a list', []], ['junk values', { idleMinutes: 'x', maxHours: -1, deskTimeout: 'true', maskedRoles: 'gre-desk' }]])('security %s: defaults, no time-out, not masked', async (_name, security) => {
    const out = await config(security)
    expect(out.security).toEqual({ idleMinutes: 30, maxHours: 12, deskTimeout: false })
    expect(out.maskPhones).toBe(false)
  })
  it('masks only when the desk role itself is listed; admin at the desk never is', async () => {
    expect((await config({ maskedRoles: ['executive', 'gre-desk-2'] })).maskPhones).toBe(false)
    expect((await config({ maskedRoles: ['gre-desk', 'admin'] }, 'boss@x.com')).maskPhones).toBe(false)
  })
})

describe('masked desk still works', () => {
  beforeEach(() => {
    settings({ security: { maskedRoles: ['gre-desk'] }, gre: { permissions: { readLeads: true } }, validation: { phoneLength: 10 } })
    docs.set('crm_leads/L1', { name: 'Asha', phone: '9876543210', phoneKey: '9876543210', status: 'new', exec: 'E', created: '2026-01-01T00:00:00.000Z' })
  })
  it('lookup by the real number answers the same with masking on or off, and never returns the number', async () => {
    const ask = () => run(greLookup, DESK, { mobile: '9876543210', category: 'direct' })
    const masked = await ask()
    settings({ gre: { permissions: { readLeads: true } }, validation: { phoneLength: 10 } })
    expect(masked).toEqual(await ask())
    expect(JSON.stringify(masked)).not.toContain('9876543210')
  })
  it('the lead list keeps its shape for an old desk page', async () => {
    expect(await run(greRecords, DESK, { kind: 'leads' })).toEqual([expect.objectContaining({ name: 'Asha', exec: 'E' })])
  })
})
