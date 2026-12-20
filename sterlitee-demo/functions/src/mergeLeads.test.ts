import { describe, expect, it, vi } from 'vitest'

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: vi.fn(), FieldValue: { arrayUnion: (...items: unknown[]) => ({ __union: items }) } }))
vi.mock('firebase-functions/v2/https', () => ({ HttpsError: class extends Error { constructor(public code: string, message: string) { super(message) } }, onCall: (handler: unknown) => handler }))

import { planMerge, runMerge } from './mergeLeads'

describe('planMerge', () => {
  it('fills only blank primary fields and never ownership or status', () => {
    const { fill } = planMerge({ name: 'Ravi', email: '', city: 'Bengaluru' }, { name: 'R', email: 'r@x.com', city: 'Mysuru', phone: '98', exec: 'Ann', status: 'new', archived: true, budget: null }, 'L2')
    expect(fill).toEqual({ email: 'r@x.com', phone: '98' })
  })
  it('appends their registrations and one entry for the merged lead', () => {
    const { registrations } = planMerge({}, { registrations: [{ source: 'Meta', at: 'a' }], source: 'Website', created: '2026-01-01' }, 'L2')
    expect(registrations).toEqual([{ source: 'Meta', at: 'a' }, { mergedFrom: 'L2', source: 'Website', at: '2026-01-01' }])
  })
})

// A tiny in-memory Firestore: enough for the transaction, queries and batches the merge uses.
function fakeDb(seed: Record<string, Record<string, unknown>>) {
  const docs = new Map(Object.entries(seed).map(([path, data]) => [path, { ...data }]))
  const ref = (path: string) => ({ path, id: path.split('/').pop()! })
  const snap = (path: string) => ({ exists: docs.has(path), id: path.split('/').pop()!, ref: ref(path), data: () => docs.get(path) })
  const apply = (path: string, patch: Record<string, unknown>) => {
    const row = docs.get(path)!
    for (const [key, value] of Object.entries(patch)) {
      const union = (value as { __union?: unknown[] } | null)?.__union
      row[key] = union ? [...((row[key] as unknown[]) ?? []), ...union] : value
    }
  }
  const writer = () => ({ update: (r: { path: string }, patch: Record<string, unknown>) => apply(r.path, patch), set: (r: { path: string }, data: Record<string, unknown>) => { docs.set(r.path, { ...data }) } })
  return {
    docs,
    doc: (path: string) => ref(path),
    collection: (name: string) => ({ where: (field: string, _op: string, value: unknown) => ({ limit: (max: number) => ({ get: async () => {
      const hits = [...docs.keys()].filter(path => path.startsWith(name + '/') && docs.get(path)![field] === value).slice(0, max)
      return { size: hits.length, docs: hits.map(snap) }
    } }) }) }),
    runTransaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn({ get: async (r: { path: string }) => snap(r.path), ...writer() }),
    batch: () => { const ops: (() => void)[] = []; return { update: (r: { path: string }, patch: Record<string, unknown>) => ops.push(() => apply(r.path, patch)), commit: async () => ops.forEach(op => op()) } },
  }
}

describe('runMerge', () => {
  const seed = () => ({
    'crm_leads/A': { name: 'Ravi', phone: '', registrations: [] },
    'crm_leads/B': { name: 'Ravi K', phone: '9876543210', source: 'Meta', created: '2026-01-02', registrations: [{ source: 'Meta' }] },
    'crm_visits/V1': { leadId: 'B' }, 'crm_tasks/T1': { leadId: 'B' }, 'crm_deals/D1': { leadId: 'B' }, 'crm_visits/V2': { leadId: 'Z' },
    'lead_activities/X1': { lead_id: 'B' },
  })
  it('moves children, fills blanks, archives the other with mergedInto and writes both notes', async () => {
    const db = fakeDb(seed())
    const result = await runMerge(db as never, 'A', 'B', 'admin@x.com', new Date('2026-12-20T00:00:00Z'))
    expect(result).toEqual({ merged: true, moved: { crm_visits: 1, crm_tasks: 1, crm_deals: 1, lead_activities: 1 } })
    expect(db.docs.get('crm_leads/A')).toMatchObject({ name: 'Ravi', phone: '9876543210' })
    expect((db.docs.get('crm_leads/A')!.registrations as unknown[]).length).toBe(2)
    expect(db.docs.get('crm_leads/B')).toMatchObject({ archived: true, mergedInto: 'A' })
    expect(db.docs.get('crm_visits/V1')!.leadId).toBe('A')
    expect(db.docs.get('crm_visits/V2')!.leadId).toBe('Z')
    expect(db.docs.get('lead_activities/X1')!.lead_id).toBe('A')
    expect(db.docs.get('lead_activities/merge-B-into-A-A')).toBeDefined()
    expect(db.docs.get('lead_activities/merge-B-into-A-B')!.lead_id).toBe('B')
  })
  it('is a no-op when run again', async () => {
    const db = fakeDb(seed())
    await runMerge(db as never, 'A', 'B', 'admin@x.com')
    const before = JSON.stringify([...db.docs])
    const again = await runMerge(db as never, 'A', 'B', 'admin@x.com')
    expect(again).toEqual({ merged: false, moved: { crm_visits: 0, crm_tasks: 0, crm_deals: 0, lead_activities: 0 } })
    expect(JSON.stringify([...db.docs])).toBe(before)
  })
  it('finishes moving children when a previous run stopped half way', async () => {
    const db = fakeDb({ ...seed(), 'crm_leads/B': { name: 'Ravi K', archived: true, mergedInto: 'A' } })
    const result = await runMerge(db as never, 'A', 'B', 'admin@x.com')
    expect(result.merged).toBe(false)
    expect(result.moved.crm_visits).toBe(1)
  })
  it('refuses the same lead, missing leads and already merged leads', async () => {
    await expect(runMerge(fakeDb(seed()) as never, 'A', 'A', 'x')).rejects.toThrow('two different')
    await expect(runMerge(fakeDb(seed()) as never, 'A', 'Q', 'x')).rejects.toThrow('not found')
    await expect(runMerge(fakeDb({ ...seed(), 'crm_leads/B': { mergedInto: 'C' } }) as never, 'A', 'B', 'x')).rejects.toThrow('already merged')
  })
})
