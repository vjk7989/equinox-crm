import { beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => {
  type Data = Record<string, unknown>
  const docs = new Map<string, Data>()
  const files = new Map<string, { data: Buffer; options: Record<string, unknown> }>()
  const snapshot = (path: string) => ({ exists: docs.has(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) })
  const db = {
    doc: (path: string) => ({ path, get: async () => snapshot(path), delete: async () => { docs.delete(path) } }),
    collection: (name: string) => ({ where: (_field: string, _op: string, value: unknown) => ({ name, value }) }),
    runTransaction: async (work: (tx: unknown) => Promise<unknown>) => work({
      get: async (target: { name: string; value: unknown }) => ({ docs: [...docs.entries()].filter(([path, data]) => path.startsWith(`${target.name}/`) && data.unitId === target.value).map(([, data]) => ({ data: () => data })) }),
      create: (ref: { path: string }, data: Data) => { if (docs.has(ref.path)) throw new Error('ALREADY_EXISTS'); docs.set(ref.path, structuredClone(data)) },
    }),
  }
  return { docs, files, db, save: vi.fn(), handler: null as null | ((request: unknown) => Promise<Record<string, unknown>>) }
})
vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db }))
vi.mock('firebase-admin/storage', () => ({ getStorage: () => ({ bucket: () => ({ name: 'test-bucket', file: (path: string) => ({ save: async (data: Buffer, options: Record<string, unknown>) => { fake.save(path); fake.files.set(path, { data, options }) } }) }) }) }))
vi.mock('firebase-functions/v2/https', () => ({
  HttpsError: class extends Error { code: string; constructor(code: string, message: string) { super(message); this.code = code } },
  onCall: (_options: unknown, handler: (request: unknown) => Promise<Record<string, unknown>>) => { fake.handler = handler; return handler },
}))
await import('./costSheetPdf')
const { priceVilla } = await import('./crm/pricingLib')
const { unitPricingInput } = await import('./crm/unitPricingInput')
const { sanitizeVillaTypes, villaTypeDefaults } = await import('./crm/villaTypesLib')

const RATES = {
  baseRate: 10000, constructionRate: 4000, clubhouse: 300000, infraRate: 400, bescomRate: 150, gstConstruction: 0.05, gstAdditional: 0.18, legal: 50000,
  maintenanceRate: 4, maintenanceMonths: 24, corpusRate: 40, gstMaintenance: 0.18, fallbackFactor: 2,
  far: [{ dimension: '30 X 50', facing: 'East', bua: 3000 }], sizes: [], plc: [{ type: 'East', rate: 500 }],
  premiums: [{ id: 'corner', label: 'Corner', basis: 'fixed', amount: 100000, taxable: true }],
  costSheetTemplate: { title: 'Offer', validityDays: 10 },
}
const TYPE = { id: 'v3', label: '3BHK', config: '3BHK', bua: 3200, carpet: 2000, specs: [], floorPlans: [], priceBasis: { baseRate: 11000 }, active: true }
const UNIT = { project: 'Palm Grove', unitNo: 'V-7', plotArea: 1500, facing: 'East', plc: 'East', villaTypeId: 'v3', premiumIds: ['corner'] }
const call = (unitId: unknown, email = 'exec@x.com', verified = true) => fake.handler!({ data: { unitId }, auth: { token: { email, email_verified: verified, name: 'Exec' } } })

beforeEach(() => {
  fake.docs.clear(); fake.files.clear(); fake.save.mockClear()
  fake.docs.set('allowlist/exec@x.com', { role: 'executive' })
  fake.docs.set('allowlist/acc@x.com', { role: 'accounts' })
  fake.docs.set('shared_documents/rates', { doc: { rates: RATES } })
  fake.docs.set('shared_documents/crm_settings', { doc: { villaTypes: [TYPE], permissions: { bookingRoles: ['executive'], pricingRoles: [] } } })
  fake.docs.set('crm_units/v-7', UNIT)
})

describe('issueCostSheet', () => {
  it('stores version 1 with the price snapshot, the PDF and a download URL; the total equals the client price', async () => {
    const [type] = sanitizeVillaTypes([TYPE])
    const client = priceVilla(unitPricingInput(UNIT, villaTypeDefaults(type)), RATES as never)!
    const result = await call('v-7')
    expect(result).toMatchObject({ id: 'v-7_v1', version: 1, path: 'cost-sheets/v-7/v1.pdf' })
    expect(String(result.url)).toMatch(/^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/test-bucket\/o\/cost-sheets%2Fv-7%2Fv1\.pdf\?alt=media&token=/)
    const stored = fake.docs.get('cost_sheets/v-7_v1') as { issuedBy: string; issuedAt: number; pdfPath: string; snapshot: { sheet: { grandTotal: number; premiums: unknown[] }; unitNo: string; villaTypeId: string } }
    expect(stored).toMatchObject({ unitId: 'v-7', version: 1, issuedBy: 'exec@x.com', pdfPath: 'cost-sheets/v-7/v1.pdf' })
    expect(stored.issuedAt).toBeGreaterThan(0)
    expect(stored.snapshot.sheet.grandTotal).toBe(client.grandTotal)
    expect(stored.snapshot).toMatchObject({ unitNo: 'V-7', villaTypeId: 'v3' })
    const file = fake.files.get('cost-sheets/v-7/v1.pdf')!
    expect(file.data.subarray(0, 4).toString()).toBe('%PDF')
    expect(file.options).toMatchObject({ contentType: 'application/pdf' })
  })
  it('re-issuing adds a version and leaves the old one untouched, even after the rates change', async () => {
    await call('v-7')
    const first = structuredClone(fake.docs.get('cost_sheets/v-7_v1'))
    fake.docs.set('shared_documents/rates', { doc: { rates: { ...RATES, legal: 99999 } } })
    const second = await call('v-7')
    expect(second).toMatchObject({ version: 2, path: 'cost-sheets/v-7/v2.pdf' })
    expect(fake.docs.get('cost_sheets/v-7_v1')).toEqual(first)
    expect((fake.docs.get('cost_sheets/v-7_v2') as { snapshot: { sheet: { grandTotal: number } } }).snapshot.sheet.grandTotal).not.toBe((first as { snapshot: { sheet: { grandTotal: number } } }).snapshot.sheet.grandTotal)
  })
  it('versions are per villa', async () => {
    fake.docs.set('crm_units/v-8', { ...UNIT, unitNo: 'V-8' })
    await call('v-7'); await call('v-7')
    expect(await call('v-8')).toMatchObject({ version: 1 })
  })
  it('refuses roles outside sales, unverified users, bad ids, unknown villas and missing rates', async () => {
    await expect(call('v-7', 'acc@x.com')).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(call('v-7', 'exec@x.com', false)).rejects.toMatchObject({ code: 'unauthenticated' })
    await expect(call('v-7', 'nobody@x.com')).rejects.toMatchObject({ code: 'permission-denied' })
    for (const bad of ['', 'a/b', undefined, 5]) await expect(call(bad)).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call('v-404')).rejects.toMatchObject({ code: 'not-found' })
    fake.docs.delete('shared_documents/rates')
    await expect(call('v-7')).rejects.toMatchObject({ code: 'failed-precondition' })
    expect([...fake.docs.keys()].filter(path => path.startsWith('cost_sheets/'))).toEqual([])
  })
  it('a villa that cannot be priced is refused without storing anything', async () => {
    fake.docs.set('crm_units/v-9', { project: 'P', unitNo: 'V-9', facing: 'East', plotArea: 'x' })
    await expect(call('v-9')).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(fake.save).not.toHaveBeenCalled()
  })
})
