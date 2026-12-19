import { beforeEach, describe, expect, it, vi } from 'vitest'

// AC5: archived leads are left out of the server dashboard summary.
vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => ({}) }))
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentWritten: (_path: string, handler: unknown) => handler }))
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_options: unknown, handler: unknown) => handler }))

const { recomputeSummary } = await import('./summary')
const { sanitizeDashboard } = await import('./crm/summaryLib')
const { DEFAULT_LISTS } = await import('./crm/listsLib')
const { computeKpis: appKpis } = await import('../../src/crm/dashboardKpis')

type Data = Record<string, unknown>
type Item = { id: string; data: Data }
const makeDb = (collections: Record<string, Item[]>) => {
  const docs: Record<string, Data | undefined> = {}
  const db = {
    collection: (name: string) => ({ get: async () => ({ docs: (collections[name] ?? []).map(row => ({ id: row.id, data: () => row.data })) }) }),
    doc: (path: string) => ({ get: async () => ({ data: () => docs[path] }), set: async (data: Data) => { docs[path] = data } }),
  }
  return { db: db as never, docs }
}
const CREATED = '2026-12-05T00:00:00.000Z'
const ts = (iso: string) => ({ toDate: () => new Date(iso) })
const leadItem = (id: string, extra: Data = {}): Item => ({ id, data: { name: id, status: 'new', created: ts(CREATED), ...extra } })
const world = (leads: Item[]) => ({ crm_leads: leads, crm_deals: [], crm_units: [{ id: 'v-1', data: { status: 'Available' } }], crm_visits: [] })
const summaryOf = async (leads: Item[]) => {
  const { db, docs } = makeDb(world(leads))
  await recomputeSummary(db)
  return (docs['shared_documents/dashboard_summary'] as { doc: { kpis: unknown; stageCounts: unknown } }).doc
}
// What the app computes for the given live lead rows.
const expected = (liveIds: string[]) => appKpis({ leads: liveIds.map(id => ({ id, name: id, status: 'new', created: CREATED })), deals: [], inventory: [{ id: 'v-1', status: 'Available' }], visits: [] }, DEFAULT_LISTS, sanitizeDashboard(undefined), new Date(), 'Asia/Kolkata')

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-18T10:00:00.000Z')) })

describe('recomputeSummary with archived leads', () => {
  it('archived: true leads are excluded from totals', async () => {
    const doc = await summaryOf([leadItem('a'), leadItem('b', { archived: true }), leadItem('c')])
    expect(doc.kpis).toEqual(expected(['a', 'c']).kpis)
  })
  it('all leads archived gives the same totals as no leads', async () => {
    const doc = await summaryOf([leadItem('a', { archived: true }), leadItem('b', { archived: true })])
    expect(doc.kpis).toEqual(expected([]).kpis)
    expect(doc.stageCounts).toEqual(expected([]).stageCounts)
  })
  it('archived: false and missing archived are both counted', async () => {
    const doc = await summaryOf([leadItem('a', { archived: false }), leadItem('b')])
    expect(doc.kpis).toEqual(expected(['a', 'b']).kpis)
  })
  it('archived: null is counted (live)', async () => {
    const doc = await summaryOf([leadItem('a', { archived: null })])
    expect(doc.kpis).toEqual(expected(['a']).kpis)
  })
  it('archived: "true" (string) is counted, matching the app (schema drops it, row is live)', async () => {
    const doc = await summaryOf([leadItem('a', { archived: 'true' })])
    expect(doc.kpis).toEqual(expected(['a']).kpis)
  })
  it('archived: 1 (number) is excluded, matching the app (isArchived treats 1 as archived)', async () => {
    const doc = await summaryOf([leadItem('a', { archived: 1 }), leadItem('b')])
    expect(doc.kpis).toEqual(expected(['b']).kpis)
  })
  it('restoring a lead brings it back into the totals', async () => {
    const archived = await summaryOf([leadItem('a', { archived: true })])
    const restored = await summaryOf([leadItem('a', { archived: false, archivedAt: '', archivedBy: '' })])
    expect(archived.kpis).toEqual(expected([]).kpis)
    expect(restored.kpis).toEqual(expected(['a']).kpis)
  })
})
