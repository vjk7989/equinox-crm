import { beforeEach, describe, expect, it, vi } from 'vitest'

// B5: moving a deal into a countsAsBooking stage creates {dealId}-m{n} payments, create-only.
const fake = vi.hoisted(() => {
  type Data = Record<string, unknown>
  const docs = new Map<string, Data>()
  const creates: string[] = []
  const ref = (path: string) => ({
    path,
    get: async () => ({ exists: docs.has(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) }),
    create: async (data: Data) => {
      if (docs.has(path)) throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 })
      docs.set(path, structuredClone(data)); if (path.startsWith('crm_payments/')) creates.push(path)
    },
  })
  return { docs, creates, db: { doc: ref, collection: (name: string) => ({ doc: (id: string) => ref(`${name}/${id}`) }), runTransaction: async (run: (tx: unknown) => Promise<void>) => run({ get: (r: { get: () => unknown }) => r.get(), set: (r: { path: string }, data: Data) => docs.set(r.path, structuredClone(data)), create: (r: { path: string }, data: Data) => docs.set(r.path, structuredClone(data)) }) }, handler: null as null | ((event: unknown) => Promise<void>) }
})

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => '__ts' } }))
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentWritten: (_path: string, handler: (event: unknown) => Promise<void>) => { fake.handler = handler; return handler } }))

await import('./dealTriggers')
const { priceVilla } = await import('./crm/pricingLib')
const { unitPricingInput } = await import('./crm/unitPricingInput')
const { sanitizeVillaTypes, villaTypeDefaults } = await import('./crm/villaTypesLib')

const RATES = {
  baseRate: 10000, constructionRate: 4000, clubhouse: 300000, infraRate: 400, bescomRate: 150, gstConstruction: 0.05, gstAdditional: 0.18, legal: 50000,
  maintenanceRate: 4, maintenanceMonths: 24, corpusRate: 40, gstMaintenance: 0.18, fallbackFactor: 2,
  far: [{ dimension: '30 X 50', facing: 'East', bua: 3000 }], sizes: [{ dimension: '30 X 50', plotArea: 1500 }], plc: [{ type: 'East Facing', rate: 500 }],
  premiums: [{ id: 'corner', label: 'Corner', basis: 'plot-sqft', amount: 200, taxable: true }],
  charges: [{ id: 'power', label: 'Power backup', basis: 'bua-sqft', amount: 50, taxable: true, gstRate: 0.12 }],
}
const TYPE = { id: 'v3', label: '3BHK East', config: '3BHK', bua: 3200, carpet: 2000, specs: [], floorPlans: [], priceBasis: { baseRate: 11000, constructionRate: 4500 }, active: true }
const UNIT = { plotArea: 1500, facing: 'East', plc: 'East Facing', villaTypeId: 'v3', baseRateOverride: { basis: 'sqft', value: 12000 }, premiumIds: ['corner'], chargeIds: ['power'] }

const fire = (before: unknown, after: unknown) =>
  fake.handler!({ time: '2026-12-18T10:00:00.000Z', params: { dealId: 'D1' }, data: { before: { data: () => before ?? undefined }, after: { data: () => after ?? undefined } } })
const amounts = () => [...fake.docs.entries()].filter(([path]) => path.startsWith('crm_payments/')).map(([, data]) => data.amount)

beforeEach(() => {
  fake.docs.clear()
  fake.docs.set('shared_documents/rates', { doc: { rates: RATES } })
  fake.docs.set('shared_documents/crm_settings', { doc: { villaTypes: [TYPE] } })
  fake.docs.set('crm_units/U1', UNIT)
})

describe('C1.1 booking price equals the cost sheet', () => {
  it('prices a villa with a type, an override, a premium and a charge exactly like the client', async () => {
    const [type] = sanitizeVillaTypes([TYPE])
    const client = priceVilla(unitPricingInput(UNIT, villaTypeDefaults(type)), RATES as never)!
    const plain = priceVilla({ plotArea: 1500, facing: 'East', plc: 'East Facing' }, RATES as never)!
    expect(client.grandTotal).not.toBe(plain.grandTotal)
    expect(client.premiums).toHaveLength(1)
    expect(client.charges).toHaveLength(1)
    await fire({ stage: 'Negotiation', unitId: 'U1' }, { stage: 'Token Paid', unitId: 'U1', value: client.grandTotal })
    expect(amounts()).toEqual(client.schedule.filter(row => !row.header && !row.memo && (row.amount ?? 0) > 0).map(row => row.amount))
    expect(amounts().reduce((sum, amount) => sum + (amount as number), 0)).toBe(client.grandTotal)
  })
  it('a unit with malformed pricing fields still books on the rate card', async () => {
    fake.docs.set('crm_units/U1', { plotArea: 1500, facing: 'East', dimension: 5, premiumIds: 'corner', baseRateOverride: 'x', villaTypeId: 'gone' })
    const plain = priceVilla({ plotArea: 1500, facing: 'East' }, RATES as never)!
    await fire({ stage: 'Negotiation', unitId: 'U1' }, { stage: 'Token Paid', unitId: 'U1', value: plain.grandTotal })
    expect(amounts().reduce((sum, amount) => sum + (amount as number), 0)).toBe(plain.grandTotal)
  })
})
