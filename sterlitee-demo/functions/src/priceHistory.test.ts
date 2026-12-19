import { beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => {
  type Data = Record<string, unknown>
  const docs = new Map<string, Data>()
  const ref = (path: string) => ({
    create: async (data: Data) => {
      if (docs.has(path)) throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 })
      docs.set(path, structuredClone(data))
    },
  })
  const batches: number[] = []
  const withRef = (path: string) => ({ path, ...ref(path), get: async () => ({ exists: docs.has(path) }) })
  const db = {
    doc: withRef,
    getAll: async (...refs: Array<{ path: string }>) => refs.map(item => ({ exists: docs.has(item.path) })),
    batch: () => {
      const queued: Array<[string, Data]> = []
      return {
        create: (target: { path: string }, data: Data) => { queued.push([target.path, data]) },
        commit: async () => {
          if (queued.some(([path]) => docs.has(path))) throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 })
          batches.push(queued.length)
          for (const [path, data] of queued) docs.set(path, structuredClone(data))
        },
      }
    },
  }
  return { docs, batches, handlers: {} as Record<string, (event: unknown) => Promise<void>>, db }
})
vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => '__ts' } }))
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentWritten: (path: string, handler: (event: unknown) => Promise<void>) => { fake.handlers[path] = handler; return handler } }))
await import('./priceHistory')

const RATES = {
  baseRate: 10000, constructionRate: 4000, clubhouse: 300000, infraRate: 400, bescomRate: 150, gstConstruction: 0.05, gstAdditional: 0.18, legal: 50000,
  maintenanceRate: 4, maintenanceMonths: 24, corpusRate: 40, gstMaintenance: 0.18, fallbackFactor: 2, far: [], sizes: [], plc: [],
}
const event = (before: unknown, after: unknown, params: Record<string, string> = {}, id = 'E1') =>
  ({ id, time: '2026-12-18T10:00:00.000Z', params, data: { before: { data: () => before ?? undefined }, after: { data: () => after ?? undefined } } })
const rows = () => [...fake.docs.entries()].map(([path, data]) => ({ path, ...data })) as Array<Record<string, unknown>>
beforeEach(() => { fake.docs.clear(); fake.batches.length = 0 })

describe('priceHistoryRates (document path doc.rates)', () => {
  const fire = (before: unknown, after: unknown) => fake.handlers['shared_documents/rates'](event(before, after))
  it('records old value, new value, who, why and when from rates.lastChange', async () => {
    const change = { by: 'admin@x.com', reason: 'Festival offer', at: 5, effectiveFrom: Date.UTC(2027, 0, 1) }
    await fire({ doc: { rates: RATES } }, { doc: { rates: { ...RATES, baseRate: 11000, lastChange: change } } })
    expect(rows()).toHaveLength(1)
    expect(rows()[0]).toMatchObject({ path: 'price_history/E1-0', scope: 'project', subjectId: 'rates', field: 'baseRate', from: 10000, to: 11000, by: 'admin@x.com', reason: 'Festival offer', effectiveFrom: Date.UTC(2027, 0, 1), at: Date.parse('2026-12-18T10:00:00.000Z') })
  })
  it('a save that did not stamp a new lastChange is recorded without a reason, never with a stale one', async () => {
    const old = { by: 'admin@x.com', reason: 'Old reason', at: 5 }
    await fire({ doc: { rates: { ...RATES, lastChange: old } } }, { doc: { rates: { ...RATES, legal: 1, lastChange: old } } })
    expect(rows()[0]).toMatchObject({ field: 'legal', by: '', reason: '' })
  })
  it('writes nothing for unrelated changes, a first save, a delete or an invalid document', async () => {
    await fire({ doc: { rates: RATES } }, { doc: { rates: { ...RATES, labels: { plc: 'x' } } } })
    await fire(undefined, { doc: { rates: RATES } })
    await fire({ doc: { rates: RATES } }, undefined)
    await fire({ doc: { rates: RATES } }, { doc: { rates: { ...RATES, baseRate: -1 } } })
    expect(rows()).toHaveLength(0)
  })
  it('a retried event does not record twice', async () => {
    const after = { doc: { rates: { ...RATES, baseRate: 11000 } } }
    await fire({ doc: { rates: RATES } }, after)
    await fire({ doc: { rates: RATES } }, after)
    expect(rows()).toHaveLength(1)
  })
})

describe('priceHistoryUnits', () => {
  const fire = (before: unknown, after: unknown) => fake.handlers['crm_units/{unitId}'](event(before, after, { unitId: 'U1' }))
  it('records pricing field changes of a villa with the new reason and updatedBy', async () => {
    await fire({ plotArea: 1500, status: 'Available' }, { plotArea: 1500, status: 'Available', baseRateOverride: { basis: 'sqft', value: 12000 }, pricingReason: 'Negotiated', updatedBy: 'sales@x.com' })
    expect(rows()).toHaveLength(1)
    expect(rows()[0]).toMatchObject({ scope: 'villa', subjectId: 'U1', field: 'baseRateOverride', from: null, to: { basis: 'sqft', value: 12000 }, by: 'sales@x.com', reason: 'Negotiated' })
  })
  it('records the reason even when it is the same text as the last change', async () => {
    await fire({ plotArea: 1500, pricingReason: 'Negotiated' }, { plotArea: 1600, pricingReason: 'Negotiated' })
    expect(rows()[0]).toMatchObject({ field: 'plotArea', reason: 'Negotiated' })
  })
  it('status-only or server writes record nothing', async () => {
    await fire({ plotArea: 1500, status: 'Available' }, { plotArea: 1500, status: 'Booked', dealId: 'D1' })
    await fire(undefined, { plotArea: 1500 })
    expect(rows()).toHaveLength(0)
  })
})

describe('priceHistory batching', () => {
  // 500 is the most rows a table may hold, so 1000 figures need two tables.
  const many = (count: number, bump: number) => ({ doc: { rates: { ...RATES, plc: Array.from({ length: count / 2 }, (_, index) => ({ type: `T${index}`, rate: index + bump })), far: Array.from({ length: count / 2 }, (_, index) => ({ dimension: `D${index}`, facing: 'East', bua: 1000 + index + bump })) } } })
  it('writes in commits of at most 400 and a retried event adds nothing', async () => {
    const fire = () => fake.handlers['shared_documents/rates'](event(many(1000, 0), many(1000, 1), {}, 'BIG'))
    await fire()
    expect(rows()).toHaveLength(1000)
    expect(fake.batches).toEqual([400, 400, 200])
    await fire()
    expect(rows()).toHaveLength(1000)
    expect(fake.batches).toHaveLength(3)
  })
  it('a delivery that loses the race for an id falls back to single creates without duplicates', async () => {
    fake.docs.set('price_history/RACE-0', { field: 'taken' })
    const original = fake.db.getAll
    fake.db.getAll = async (...refs) => refs.map(() => ({ exists: false }))
    await fake.handlers['shared_documents/rates'](event(many(4, 0), many(4, 1), {}, 'RACE'))
    fake.db.getAll = original
    expect(rows().map(row => row.path).sort()).toEqual(['price_history/RACE-0', 'price_history/RACE-1', 'price_history/RACE-2', 'price_history/RACE-3'])
    expect(rows().find(row => row.path === 'price_history/RACE-0')).toMatchObject({ field: 'taken' })
  })
})
