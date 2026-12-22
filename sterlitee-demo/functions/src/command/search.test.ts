import { beforeEach, describe, expect, it, vi } from 'vitest'

type Data = Record<string, any>
const docs = new Map<string, Data>()
const query = (name: string, filters: [string, string, any][]): any => ({
  where: (field: string, op: string, value: unknown) => query(name, [...filters, [field, op, value]]),
  limit: () => query(name, filters),
  get: async () => ({
    docs: [...docs].filter(([path, data]) => path.startsWith(`${name}/`) && filters.every(([field, op, value]) =>
      op === 'array-contains' ? (data[field] ?? []).includes(value) : op === '>=' ? data[field] >= value : op === '<' ? data[field] < value : data[field] === value))
      .map(([path, data]) => ({ id: path.split('/')[1], data: () => data })),
  }),
})
const db: any = { collection: (name: string) => query(name, []), doc: (path: string) => ({ get: async () => ({ data: () => docs.get(path) }) }) }

vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => db, FieldValue: {} }))
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})

const { searchAll } = await import('./search')

const run = (role: string, q: string) => searchAll(db, { role, email: `${role}@x.com`, isAdmin: role === 'admin', isHr: false }, q)
const ids = async (role: string, q: string) => (await run(role, q)).results.map(hit => hit.id).sort()
const settings = (doc: Data) => docs.set('shared_documents/crm_settings', { doc })

beforeEach(() => {
  docs.clear()
  docs.set('crm_leads/L1', { name: 'Ravi Kumar', phone: '9876543210', execEmail: 'executive@x.com', visibleTo: ['executive@x.com'] })
  docs.set('crm_leads/L2', { name: 'Ravi Teja', phone: '9000000001', execEmail: 'other@x.com', visibleTo: ['other@x.com', 'manager@x.com'] })
  docs.set('crm_leads/L3', { name: 'Ravi Old', archived: true, execEmail: 'executive@x.com' })
  docs.set('crm_leads/L4', { name: '9123456789', phone: '9123456789', execEmail: 'other@x.com' })
  docs.set('crm_partners/ag-1', { name: 'Ravi Realty', kind: 'agency' })
})

describe('global search', () => {
  it('matches names by prefix in any usual case, and numbers', async () => {
    expect(await ids('admin', 'ravi')).toEqual(['L1', 'L2', 'ag-1'])
    expect(await ids('admin', '98765 43210')).toEqual(['L1'])
  })

  it('keeps own-only and team-only scope, and the partner desk', async () => {
    expect(await ids('executive', 'ravi')).toEqual(['L1'])
    settings({ security: { teamOnlyRoles: ['manager'] } })
    expect(await ids('manager', 'ravi')).toEqual(['L2'])
  })

  it('shows only units to a role that reads no CRM records', async () => {
    docs.set('crm_units/V-1', { unitNo: 'Ravi 1' })
    expect(await ids('gardener', 'ravi')).toEqual(['V-1'])
  })

  it('never lets a masked role confirm a number', async () => {
    settings({ security: { maskedRoles: ['manager'] } })
    for (const q of ['9876543210', '98765', '9123456789']) expect(await run('manager', q)).toMatchObject({ results: [], phoneSearchOff: true })
    expect(await ids('manager', '9876')).toEqual([])
    expect((await run('manager', 'ravi k')).results).toEqual([{ kind: 'lead', id: 'L1', title: 'Ravi Kumar', subtitle: '', phone: '98xxxxxx10' }])
  })
})
