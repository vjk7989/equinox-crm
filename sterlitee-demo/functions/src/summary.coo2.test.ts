import { beforeEach, describe, expect, it, vi } from 'vitest'

// B7 edge cases: server summary equals the app's computeKpis, skips unchanged writes, nightly sets reconciledAt, IST month.
vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => ({}) }))
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentWritten: (_path: string, handler: unknown) => handler }))
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_options: unknown, handler: unknown) => handler }))

const { recomputeSummary } = await import('./summary')
const { computeKpis, sanitizeDashboard } = await import('./crm/summaryLib')
const { DEFAULT_LISTS, sanitizeLists } = await import('./crm/listsLib')
const { computeKpis: appKpis } = await import('../../src/crm/dashboardKpis')

type Data = Record<string, unknown>
const makeDb = (collections: Record<string, Array<{ id: string; data: Data }>>, docs: Record<string, Data | undefined> = {}) => {
  const set = vi.fn(async (path: string, data: Data) => { docs[path] = data })
  const db = {
    collection: (name: string) => ({ get: async () => ({ docs: (collections[name] ?? []).map(row => ({ id: row.id, data: () => row.data })) }) }),
    doc: (path: string) => ({ get: async () => ({ data: () => docs[path] }), set: (data: Data) => set(path, data) }),
  }
  return { db: db as never, set, docs }
}
const ts = (iso: string) => ({ toDate: () => new Date(iso) })
const base = () => ({
  crm_leads: [{ id: 'L1', data: { name: 'A', created: ts('2026-12-01T00:00:00Z') } }, { id: 'L2', data: { name: 'B' } }],
  crm_deals: [{ id: 'D1', data: { stage: 'Token Paid', value: 10_000_000, created: ts('2026-12-02T05:00:00Z') } }],
  crm_units: [{ id: 'v-1', data: { status: 'Available' } }, { id: 'v-2', data: { status: 'Booked' } }],
  crm_visits: [{ id: 'V1', data: { when: '2026-12-10T10:00' } }],
})

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-18T10:00:00.000Z')) })

describe('recomputeSummary', () => {
  it('first run (no summary yet) writes kpis and stageCounts with an empty reconciledAt', async () => {
    const { db, set, docs } = makeDb(base())
    await recomputeSummary(db)
    expect(set).toHaveBeenCalledTimes(1)
    const doc = (docs['shared_documents/dashboard_summary'] as { doc: Data }).doc
    expect(doc.reconciledAt).toBe('')
    expect(doc.updatedAt).toBe('2026-12-18T10:00:00.000Z')
  })
  it('matches the app computeKpis on the same rows (Timestamps read as ISO strings)', async () => {
    const { db, docs } = makeDb(base())
    await recomputeSummary(db)
    const rows = (list: Array<{ id: string; data: Data }>) => list.map(row => ({ ...Object.fromEntries(Object.entries(row.data).map(([k, v]) => [k, v && typeof v === 'object' && 'toDate' in v ? (v as { toDate: () => Date }).toDate().toISOString() : v])), id: row.id }))
    const b = base()
    const expected = appKpis({ leads: rows(b.crm_leads), deals: rows(b.crm_deals), inventory: rows(b.crm_units), visits: rows(b.crm_visits) }, DEFAULT_LISTS, sanitizeDashboard(undefined), new Date(), 'Asia/Kolkata', () => false)
    const doc = (docs['shared_documents/dashboard_summary'] as { doc: { kpis: unknown; stageCounts: unknown } }).doc
    expect(doc.kpis).toEqual(expected.kpis)
    expect(doc.stageCounts).toEqual(expected.stageCounts)
  })
  it('a second run with nothing changed does not write', async () => {
    const { db, set } = makeDb(base())
    await recomputeSummary(db)
    await recomputeSummary(db)
    expect(set).toHaveBeenCalledTimes(1)
  })
  it('a change to an unrelated lead field (no KPI impact) does not write', async () => {
    const data = base()
    const { db, set } = makeDb(data)
    await recomputeSummary(db)
    data.crm_leads[0].data.name = 'Renamed'
    await recomputeSummary(db)
    expect(set).toHaveBeenCalledTimes(1)
  })
  it('a KPI change writes and keeps the previous reconciledAt', async () => {
    const data = base()
    const { db, set, docs } = makeDb(data, { 'shared_documents/dashboard_summary': undefined })
    await recomputeSummary(db, { reconcile: true })
    vi.setSystemTime(new Date('2026-12-18T11:00:00.000Z'))
    data.crm_leads.push({ id: 'L3', data: { name: 'C' } })
    await recomputeSummary(db)
    expect(set).toHaveBeenCalledTimes(2)
    const doc = (docs['shared_documents/dashboard_summary'] as { doc: Data }).doc
    expect(doc.reconciledAt).toBe('2026-12-18T10:00:00.000Z')
    expect(doc.updatedAt).toBe('2026-12-18T11:00:00.000Z')
  })
  it('nightly reconcile writes even when unchanged and stamps reconciledAt', async () => {
    const { db, set, docs } = makeDb(base())
    await recomputeSummary(db)
    vi.setSystemTime(new Date('2026-12-18T21:00:00.000Z'))
    await recomputeSummary(db, { reconcile: true })
    expect(set).toHaveBeenCalledTimes(2)
    expect((docs['shared_documents/dashboard_summary'] as { doc: Data }).doc.reconciledAt).toBe('2026-12-18T21:00:00.000Z')
  })
  it('empty collections and no settings doc still produce a summary', async () => {
    const { db, docs } = makeDb({})
    await recomputeSummary(db)
    const doc = (docs['shared_documents/dashboard_summary'] as { doc: { kpis: Array<{ id: string; value: unknown }> } }).doc
    expect(doc.kpis.find(kpi => kpi.id === 'totalLeads')?.value).toBe(0)
  })
  it('a deal stored without a value does not turn revenue into NaN', async () => {
    const data = base()
    data.crm_deals.push({ id: 'D2', data: { stage: 'Token Paid', created: ts('2026-12-03T05:00:00Z') } as never })
    const { db, docs } = makeDb(data)
    await recomputeSummary(db)
    const revenue = (docs['shared_documents/dashboard_summary'] as { doc: { kpis: Array<{ id: string; value: unknown }> } }).doc.kpis.find(kpi => kpi.id === 'revenue')
    expect(String(revenue?.value)).not.toMatch(/NaN/)
  })
})

describe('IST month boundaries', () => {
  const lists = sanitizeLists(undefined)
  const dashboard = sanitizeDashboard({ targets: { bookings: 1 } })
  const visits = (when: string) => ({ visits: [{ id: 'V', when }] })
  const value = (result: ReturnType<typeof computeKpis>, id: string) => result.kpis.find(kpi => kpi.id === id)?.value

  it('18:29:59Z on 30 Nov is still November in IST; 18:30Z is December', () => {
    expect(computeKpis(visits('2026-11-30T23:00'), lists, dashboard, new Date('2026-11-30T18:29:59.999Z'), 'Asia/Kolkata').monthKeys.at(-1)).toBe('2026-11')
    expect(computeKpis(visits('2026-12-01T00:10'), lists, dashboard, new Date('2026-11-30T18:30:00.000Z'), 'Asia/Kolkata').monthKeys.at(-1)).toBe('2026-12')
    expect(value(computeKpis(visits('2026-12-01T00:10'), lists, dashboard, new Date('2026-11-30T18:30:00.000Z'), 'Asia/Kolkata'), 'visitsMonth')).toBe(1)
  })
  it('a booking created 31 Dec 19:00Z (1 Jan IST) counts toward January\'s target, not December\'s', () => {
    const store = { deals: [{ id: 'D', stage: 'Token Paid', value: 1, created: '2026-12-31T19:00:00.000Z' }] }
    const jan = computeKpis(store, lists, dashboard, new Date('2027-01-05T00:00:00Z'), 'Asia/Kolkata')
    const dec = computeKpis(store, lists, dashboard, new Date('2026-12-31T12:00:00Z'), 'Asia/Kolkata')
    expect(jan.kpis.find(kpi => kpi.id === 'bookings')?.note).toMatch(/100% of 1 target/)
    expect(dec.kpis.find(kpi => kpi.id === 'bookings')?.note).toMatch(/0% of 1 target/)
  })
  it('six month keys roll across the year boundary', () => {
    expect(computeKpis({}, lists, dashboard, new Date('2027-02-10T00:00:00Z'), 'Asia/Kolkata').monthKeys).toEqual(['2026-09', '2026-10', '2026-11', '2026-12', '2027-01', '2027-02'])
  })
})
