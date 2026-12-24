import { beforeEach, describe, expect, it, vi } from 'vitest'
import { sanitizeCommand } from './commandLib'

type Data = Record<string, any>
const docs = new Map<string, Data>()
const queried: string[] = []
const query = (name: string, filters: [string, string, any][]): any => ({
  where: (field: string, op: string, value: unknown) => query(name, [...filters, [field, op, value]]),
  limit: () => query(name, filters),
  get: async () => {
    queried.push(name)
    return {
      docs: [...docs].filter(([path, data]) => path.startsWith(`${name}/`) && filters.every(([field, op, value]) =>
        op === 'array-contains' ? (data[field] ?? []).includes(value) : op === 'in' ? value.includes(data[field]) : op === 'not-in' ? data[field] !== undefined && !value.includes(data[field]) : op === '>=' ? data[field] >= value : data[field] === value))
        .map(([path, data]) => ({ id: path.split('/')[1], data: () => data })),
    }
  },
})
const db: any = {
  collection: (name: string) => query(name, []),
  doc: (path: string) => ({ get: async () => ({ data: () => docs.get(path) }), set: async (data: Data) => void docs.set(path, data) }),
}

vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => db, FieldValue: {} }))
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})
vi.mock('../marketing/store', () => ({ assertMarketing: () => ({}), loadReportInput: async () => ({}) }))
vi.mock('../marketing/mktLib', () => ({ buildReport: () => ({ totals: { leads: 3 }, months: [] }) }))

const { buildSummary } = await import('./summary')

const now = new Date('2026-12-22T06:00:00Z')
const actor = (role: string, email = `${role}@x.com`) => ({ role, email, isAdmin: role === 'admin', isHr: false })
const run = (role: string, email?: string) => buildSummary(db, actor(role, email), now) as Promise<any>
const set = (path: string, data: Data) => docs.set(path, data)
const settings = (doc: Data) => set('shared_documents/crm_settings', { doc })

beforeEach(() => {
  docs.clear()
  queried.length = 0
  for (const [id, execEmail, created, visibleTo] of [['D1', 'executive@x.com', '2026-12-20T10:00:00Z', ['executive@x.com', 'manager@x.com']], ['D2', 'other@x.com', '2026-10-15T10:00:00Z', ['other@x.com']], ['D3', 'other@x.com', '2026-12-21T10:00:00Z', []]] as const) {
    set(`crm_deals/${id}`, { stage: 'Token Paid', value: 100, execEmail, visibleTo, created })
  }
  set('crm_bookings/B-D3', { status: 'cancelled' })
  set('crm_payments/P1', { amount: 1000, paid: 200, due: '2026-12-01', execEmail: 'executive@x.com' })
  set('crm_payments/P2', { amount: 500, due: '2027-01-10', execEmail: 'other@x.com' })
  set('crm_payments/P3', { amount: 900, due: '2027-01-10', archived: true })
  set('crm_receipts/R1', { status: 'active', receivedOn: '2026-12-10', amountPaise: 700, execEmail: 'other@x.com' })
  set('crm_receipts/R2', { status: 'cancelled', receivedOn: '2026-12-10', amountPaise: 900 })
  set('crm_leads/L1', { status: 'pre-fresh', created: '2026-11-01T00:00:00Z' })
  set('crm_leads/L2', { status: 'pre-fresh', created: '2026-11-01T00:00:00Z', archived: true })
  set('crm_tasks/T1', { status: 'Open', start: '2026-12-01T00:00:00Z', execEmail: 'executive@x.com' })
  // Undated: open, but never overdue.
  set('crm_tasks/T2', { status: 'Open', execEmail: 'executive@x.com' })
  set('crm_tasks/T3', { status: 'Open', start: '1970-01-01T00:00:00.000Z', execEmail: 'executive@x.com' })
  set('approvals/A1', { status: 'pending', requestedBy: 'z@x.com', approverRoles: ['manager'], approverEmails: [], log: [{ at: Date.parse('2026-12-01') }] })
})

describe('command summary', () => {
  it('counts an unstamped row as waiting while the admin setting gates its key, until it is certified', async () => {
    set('crm_payments/P2', { amount: 500, due: '2027-01-10', projectId: 'palm', rowKey: 'slab' })
    const first = async () => (await run('admin')).collections.windows[0]
    expect(await first()).toMatchObject({ certifiedPaise: 50000, uncertifiedPaise: 0 })
    settings({ bookings: { rowNeedsCertification: { slab: true } } })
    expect(await first()).toMatchObject({ duePaise: 50000, certifiedPaise: 0, uncertifiedPaise: 50000 })
    set('milestone_certs/palm_slab', { projectId: 'palm', rowKey: 'slab' })
    // A new certificate shows once the cached totals age out.
    docs.delete('command_summary/admin@x.com')
    expect(await first()).toMatchObject({ certifiedPaise: 50000, uncertifiedPaise: 0 })
  })

  it('totals sales and collections in paise by window, leaving out cancelled and archived', async () => {
    const out = await run('admin')
    expect(out.sales).toEqual([{ days: 30, bookings: 1, valuePaise: 10000 }, { days: 60, bookings: 1, valuePaise: 10000 }, { days: 90, bookings: 2, valuePaise: 20000 }])
    expect(out.collections).toMatchObject({ overduePaise: 80000, overdueCount: 1 })
    expect(out.collections.windows[0]).toEqual({ days: 30, collectedPaise: 700, duePaise: 50000, certifiedPaise: 50000, uncertifiedPaise: 0 })
    expect(out.exceptions).toEqual([
      { id: 'overdue-collections', count: 1, paise: 80000 }, { id: 'overdue-tasks', count: 1 }, { id: 'stale-leads', count: 1 }, { id: 'unassigned-leads', count: 1 }, { id: 'waiting-approvals', count: 1 },
    ])
    expect(out.marketing.totals.leads).toBe(3)
    expect(out.capped).toBe(false)
  })

  it('counts a task in an added status as open, and leaves out the tasks of archived leads', async () => {
    const late = { start: '2026-12-01T00:00:00Z', execEmail: 'executive@x.com' }
    set('crm_tasks/W1', { ...late, status: 'Waiting on client' })
    set('crm_tasks/W2', { ...late, status: 'Done' })
    set('crm_tasks/W3', { ...late, status: 'Cancelled' })
    set('crm_tasks/W4', { ...late, status: 'Open', leadId: 'L2' })
    set('crm_leads/L9', { status: 'pre-fresh', archived: 1, execEmail: 'other@x.com' })
    set('crm_tasks/W5', { ...late, status: 'Open', leadId: 'L9' })
    for (const role of ['admin', 'executive']) {
      const out = await run(role)
      expect(out.exceptions.find((row: Data) => row.id === 'overdue-tasks')).toEqual({ id: 'overdue-tasks', count: 2 })
    }
  })

  it('gives an own-records role only its own totals', async () => {
    const out = await run('executive')
    expect(out.sales[2]).toMatchObject({ bookings: 1, valuePaise: 10000 })
    expect(out).not.toHaveProperty('collections')
    expect(out).not.toHaveProperty('marketing')
    expect(out).not.toHaveProperty('people')
    expect(out.exceptions[0]).toEqual({ id: 'overdue-collections', count: 1, paise: 80000 })
  })

  it('keeps a team-only role inside its team', async () => {
    settings({ security: { teamOnlyRoles: ['manager'] } })
    expect((await run('manager')).sales[2]).toMatchObject({ bookings: 1 })
  })

  it('shows no block to a role that may not read it, whatever the settings say', async () => {
    settings({ command: { blocks: { sales: ['gardener'], collections: ['gardener'], marketing: ['gardener'], people: ['gardener'] } } })
    const out = await run('gardener')
    for (const block of ['sales', 'collections', 'marketing', 'people']) expect(out).not.toHaveProperty(block)
  })

  it('reuses a fresh result and recomputes when the settings change', async () => {
    await run('admin')
    queried.length = 0
    await run('admin')
    expect(queried).toEqual([])
    settings({ command: { windows: [7] } })
    expect((await run('admin')).sales).toEqual([{ days: 7, bookings: 1, valuePaise: 10000 }])
  })

  it('takes safe defaults for bad settings', () => {
    expect(sanitizeCommand({ windows: [0, 'x'], cacheMinutes: 0, blocks: { people: [] } })).toMatchObject({ windows: [30, 60, 90], cacheMinutes: 15, blocks: { people: [] } })
  })
})

describe('command summary and cancelled bookings', () => {
  it('counts no dues for a cancelled or archived booking; money received stays', async () => {
    set('crm_bookings/B-arch', { archived: true })
    set('crm_payments/P1', { amount: 1000, paid: 200, due: '2026-12-01', bookingId: 'B-D3' })
    set('crm_payments/P2', { amount: 500, due: '2027-01-10', bookingId: 'B-arch' })
    const out = await run('admin')
    expect(out.collections).toMatchObject({ overduePaise: 0, overdueCount: 0 })
    expect(out.collections.windows[0]).toMatchObject({ collectedPaise: 700, duePaise: 0 })
    expect(out.exceptions[0]).toEqual({ id: 'overdue-collections', count: 0, paise: 0 })
  })
})
