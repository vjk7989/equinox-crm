// R6.1 edges: read scope against firestore.rules, India days, the per-user cache, callers with no access.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { collectionTotals, peopleTotals, salesTotals, sanitizeCommand } from './commandLib'

type Data = Record<string, any>
const docs = new Map<string, Data>()
const queried: string[] = []
const query = (name: string, filters: [string, string, any][], cap = Infinity): any => ({
  where: (field: string, op: string, value: unknown) => query(name, [...filters, [field, op, value]], cap),
  limit: (count: number) => query(name, filters, count),
  get: async () => {
    queried.push(name)
    return {
      docs: [...docs].filter(([path, data]) => path.startsWith(`${name}/`) && filters.every(([field, op, value]) =>
        op === 'array-contains' ? (data[field] ?? []).includes(value) : op === '>=' ? data[field] >= value : data[field] === value))
        .slice(0, cap).map(([path, data]) => ({ id: path.split('/')[1], data: () => data })),
    }
  },
})
const db: any = {
  collection: (name: string) => query(name, []),
  doc: (path: string) => ({ get: async () => ({ exists: docs.has(path), data: () => docs.get(path) }), set: async (data: Data) => void docs.set(path, data) }),
}

vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => db, FieldValue: {} }))
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})
vi.mock('../marketing/store', () => ({ assertMarketing: () => ({}), loadReportInput: async () => ({}) }))
vi.mock('../marketing/mktLib', () => ({ buildReport: () => ({ totals: { leads: 3 }, months: [] }) }))

const { buildSummary, commandSummary } = await import('./summary')

const noon = new Date('2026-12-22T06:30:00Z')
const run = (role: string, email = `${role}@x.com`, now = noon, only?: any) =>
  buildSummary(db, { role, email, isAdmin: role === 'admin', isHr: false }, now, only) as Promise<any>
const set = (path: string, data: Data) => docs.set(path, data)
const settings = (doc: Data) => set('shared_documents/crm_settings', { doc })
const call = (token?: object) => (commandSummary as any)({ auth: token && { token }, data: {} })
const exception = (out: any, id: string) => out.exceptions.find((row: Data) => row.id === id)

beforeEach(() => {
  docs.clear()
  queried.length = 0
  set('crm_deals/D1', { stage: 'Token Paid', value: 100, execEmail: 'executive@x.com', visibleTo: ['manager@x.com'], created: '2026-12-20T10:00:00Z' })
  set('crm_deals/D2', { stage: 'Token Paid', value: 250, execEmail: 'other@x.com', visibleTo: [], created: '2026-12-20T10:00:00Z' })
  set('crm_payments/P1', { amount: 1000, due: '2026-12-01', execEmail: 'executive@x.com' })
  set('crm_payments/P2', { amount: 500, due: '2026-12-01', execEmail: 'other@x.com' })
  set('crm_receipts/R1', { status: 'active', receivedOn: '2026-12-10', amountPaise: 700, execEmail: 'executive@x.com' })
  set('crm_receipts/R2', { status: 'active', receivedOn: '2026-12-10', amountPaise: 900, execEmail: 'other@x.com' })
})

describe('who may see what', () => {
  it('works with no settings document at all', async () => {
    expect(await run('admin')).toMatchObject({ today: '2026-12-22', capped: false, sales: [{ days: 30 }, { days: 60 }, { days: 90 }] })
  })

  it('gives an own-only role its own payments and receipts only', async () => {
    settings({ command: { blocks: { collections: ['executive'] } } })
    const out = await run('executive')
    expect(out.collections).toMatchObject({ overdueCount: 1, overduePaise: 100000 })
    expect(out.collections.windows[0].collectedPaise).toBe(700)
  })

  it('gives an own-only manager every payment but only own receipts, as the rules do', async () => {
    settings({ permissions: { ownOnlyRoles: ['manager'] } })
    set('crm_receipts/R3', { status: 'active', receivedOn: '2026-12-10', amountPaise: 5, execEmail: 'manager@x.com' })
    const out = await run('manager')
    expect(out.collections.overdueCount).toBe(2)
    expect(out.collections.windows[0].collectedPaise).toBe(5)
  })

  it('lets own-only win over team-only, as readsRow does', async () => {
    settings({ permissions: { ownOnlyRoles: ['manager'] }, security: { teamOnlyRoles: ['manager'] } })
    expect((await run('manager')).sales[0].bookings).toBe(0)
  })

  it('never scopes admin, even when admin is named in the scope lists', async () => {
    settings({ permissions: { ownOnlyRoles: ['admin'] }, security: { teamOnlyRoles: ['admin'] } })
    expect((await run('admin')).sales[0].bookings).toBe(2)
  })

  it('leaves the people and sales blocks out for a role dropped from crmReadRoles, and keeps lead counts out of exceptions', async () => {
    settings({ permissions: { crmReadRoles: ['executive'] } })
    const out = await run('manager')
    expect(out).not.toHaveProperty('sales')
    expect(out).not.toHaveProperty('people')
    expect(out.exceptions.map((row: Data) => row.id)).toEqual(['overdue-collections', 'waiting-approvals'])
  })

  it('shows nothing to an empty role, and counts no one else\'s approvals for a role with no permissions', async () => {
    set('approvals/A1', { status: 'pending', requestedBy: 'z@x.com', approverEmails: [], approverRoles: ['manager'], log: [{ at: 1 }] })
    expect(Object.keys(await run('', 'nobody@x.com')).sort()).toEqual(['capped', 'generatedAt', 'today'])
    settings({ command: { blocks: { exceptions: ['gardener'] } } })
    expect((await run('gardener')).exceptions).toEqual([{ id: 'waiting-approvals', count: 0 }])
  })

  it('refuses signed-out, unverified, portal, desk and uninvited callers', async () => {
    set('allowlist/desk@x.com', { role: 'gre-desk' })
    set('allowlist/manager@x.com', { role: 'manager' })
    await expect(call()).rejects.toMatchObject({ code: 'unauthenticated' })
    await expect(call({ email: 'manager@x.com', email_verified: false })).rejects.toMatchObject({ code: 'unauthenticated' })
    for (const claim of [{ portalCustomerId: 'c1' }, { portalPartnerId: '' }]) {
      await expect(call({ email: 'manager@x.com', email_verified: true, ...claim })).rejects.toMatchObject({ code: 'permission-denied' })
    }
    for (const email of ['desk@x.com', 'stranger@x.com']) await expect(call({ email, email_verified: true })).rejects.toMatchObject({ code: 'permission-denied' })
  })
})

describe('India days', () => {
  it('counts a booking made just after India midnight in the new day only', () => {
    const at = (created: string) => salesTotals([{ created, value: 1 }], '2026-12-22', [1])[0].bookings
    expect(at('2026-12-21T18:29:59Z')).toBe(0)
    expect(at('2026-12-21T18:30:00Z')).toBe(1)
    expect(at('2026-12-22T18:29:59Z')).toBe(1)
    expect(at('2026-12-22T18:30:00Z')).toBe(0)
  })

  it('holds exactly N days in a window, today included', () => {
    const receipt = (receivedOn: string) => ({ status: 'active', receivedOn, amountPaise: 1 })
    const due = (dueOn: string): any => ({ id: dueOn, dueOn, balancePaise: 1, needsCertification: false, certified: false, ownerEmail: '' })
    const [window] = collectionTotals([due('2026-12-21'), due('2026-12-22'), due('2027-01-20'), due('2027-01-21')],
      [receipt('2026-11-22'), receipt('2026-11-23'), receipt('2026-12-22'), receipt('2026-12-23')], '2026-12-22', [30]).windows
    expect(window).toMatchObject({ collectedPaise: 2, duePaise: 2 })
  })

  it('keeps rupee values exact in paise and ignores values that are not numbers', () => {
    const made = [0.1, 0.2, NaN, undefined, '500'].map(value => ({ created: '2026-12-22T06:00:00Z', value }))
    expect(salesTotals(made, '2026-12-22', [1])).toEqual([{ days: 1, bookings: 5, valuePaise: 30 }])
  })

  it('leaves reversals out of what was collected', () => {
    const rows = [{ status: 'active', receivedOn: '2026-12-22', amountPaise: 9, reversalOf: 'R1' }, { status: 'reversed', receivedOn: '2026-12-22', amountPaise: 9 }]
    expect(collectionTotals([], rows, '2026-12-22', [1]).windows[0].collectedPaise).toBe(0)
  })

  it('joins one person written in two cases and skips rows with no owner', () => {
    const rows = peopleTotals({ bookings: [], visits: [], openTasks: [{ execEmail: 'A@x.com' }, { execEmail: 'a@x.com' }, {}], overdueTasks: [] }, [], '2026-12-22', 30)
    expect(rows).toEqual([{ email: 'a@x.com', bookings: 0, visitsDone: 0, openTasks: 2, overdueTasks: 0 }])
  })

  it('counts a collection late only after the grace days', async () => {
    set('crm_payments/P1', { amount: 1, due: '2026-12-15' })
    set('crm_payments/P2', { amount: 1, due: '2026-12-14' })
    expect(exception(await run('admin'), 'overdue-collections')).toMatchObject({ count: 1, paise: 100 })
  })
})

describe('settings', () => {
  it('keeps limits on both sides', () => {
    expect(sanitizeCommand({ windows: [365, 366, 1, 0, 1, 2.5], cacheMinutes: 1440, overdueDays: 0, staleLeadDays: 0 })).toMatchObject({ windows: [1, 365], cacheMinutes: 1440, overdueDays: 0, staleLeadDays: 7 })
    expect(sanitizeCommand({ cacheMinutes: 1441, overdueDays: -1, blocks: null })).toMatchObject({ cacheMinutes: 15, overdueDays: 7, blocks: { people: ['manager'] } })
  })
})

describe('cache', () => {
  it('is never shared between two people of one role', async () => {
    expect((await run('executive', 'executive@x.com')).sales[0].valuePaise).toBe(10000)
    expect((await run('executive', 'other@x.com')).sales[0].valuePaise).toBe(25000)
  })

  it('is dropped when the role changes, and when it changes back the higher totals do not return to the lower role', async () => {
    expect((await run('admin', 'p@x.com')).sales[0].bookings).toBe(2)
    expect((await run('executive', 'p@x.com')).sales[0].bookings).toBe(0)
    expect(await run('gardener', 'p@x.com')).not.toHaveProperty('sales')
  })

  it('is dropped when a role becomes team-only or own-only', async () => {
    expect((await run('manager')).sales[0].bookings).toBe(2)
    settings({ security: { teamOnlyRoles: ['manager'] } })
    expect((await run('manager')).sales[0].bookings).toBe(1)
    settings({ permissions: { ownOnlyRoles: ['manager'] } })
    expect((await run('manager')).sales[0].bookings).toBe(0)
  })

  it('is dropped at India midnight, minutes after it was made', async () => {
    expect((await run('admin', undefined, new Date('2026-12-22T18:29:00Z'))).today).toBe('2026-12-22')
    expect((await run('admin', undefined, new Date('2026-12-22T18:30:00Z'))).today).toBe('2026-12-23')
  })

  it('lives for cacheMinutes and no longer', async () => {
    await run('admin')
    set('crm_deals/D9', { stage: 'Token Paid', value: 1, created: '2026-12-20T10:00:00Z' })
    expect((await run('admin', undefined, new Date(noon.getTime() + 15 * 60_000 - 1))).sales[0].bookings).toBe(2)
    expect((await run('admin', undefined, new Date(noon.getTime() + 15 * 60_000))).sales[0].bookings).toBe(3)
  })

  it('does not let a scheduled report read it or write it', async () => {
    await run('admin')
    const before = JSON.stringify(docs.get('command_summary/admin@x.com'))
    set('crm_deals/D9', { stage: 'Token Paid', value: 1, created: '2026-12-20T10:00:00Z' })
    const out = await run('admin', undefined, noon, ['sales'])
    expect(out.sales[0].bookings).toBe(3)
    expect(out).not.toHaveProperty('collections')
    expect(JSON.stringify(docs.get('command_summary/admin@x.com'))).toBe(before)
  })

  it('refuses a caller taken off the invite list although a fresh copy exists', async () => {
    set('allowlist/manager@x.com', { role: 'manager' })
    const token = { email: 'manager@x.com', email_verified: true }
    await call(token)
    docs.delete('allowlist/manager@x.com')
    await expect(call(token)).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it('is recomputed when the admin changes a list the totals are built from', async () => {
    set('crm_visits/V1', { status: 'c-met1234', when: '2026-12-20T10:00:00Z', execEmail: 'v@x.com' })
    const visited = (out: any) => out.people.rows.find((row: Data) => row.email === 'v@x.com')?.visitsDone ?? 0
    expect(visited(await run('admin'))).toBe(0)
    settings({ lists: { visitStatuses: [{ id: 'c-met1234', label: 'Met', state: 'done', active: true, order: 0 }] } })
    // Control: someone with no cached copy sees the new setting at once.
    expect(visited(await run('admin', 'second@x.com'))).toBe(1)
    expect(visited(await run('admin'))).toBe(1)
  })
})
