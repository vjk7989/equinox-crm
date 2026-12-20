import { beforeEach, describe, expect, it, vi } from 'vitest'

// C1.1 edge cases: the booking trigger must price a villa exactly like the client cost sheet, for every pricing path.
const fake = vi.hoisted(() => {
  type Data = Record<string, unknown>
  const docs = new Map<string, Data>()
  const ref = (path: string) => ({
    path,
    get: async () => ({ exists: docs.has(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) }),
    create: async (data: Data) => {
      if (docs.has(path)) throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 })
      docs.set(path, structuredClone(data))
    },
  })
  return { docs, db: { doc: ref, collection: (name: string) => ({ doc: (id: string) => ref(`${name}/${id}`) }), runTransaction: async (run: (tx: unknown) => Promise<void>) => run({ get: (r: { get: () => unknown }) => r.get(), set: (r: { path: string }, data: Data) => docs.set(r.path, structuredClone(data)), create: (r: { path: string }, data: Data) => docs.set(r.path, structuredClone(data)) }) }, handler: null as null | ((event: unknown) => Promise<void>) }
})

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => '__ts' } }))
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentWritten: (_path: string, handler: (event: unknown) => Promise<void>) => { fake.handler = handler; return handler } }))

await import('./dealTriggers')
const { priceVilla } = await import('./crm/pricingLib')
const { sanitizeRates } = await import('./crm/ratesLib')
const { unitPricingInput, unitPricingSourceOf } = await import('./crm/unitPricingInput')
const { sanitizeVillaTypes, villaTypeDefaults } = await import('./crm/villaTypesLib')

const RAW_RATES = {
  baseRate: 10000, constructionRate: 4000, clubhouse: 300000, infraRate: 400, bescomRate: 150, gstConstruction: 0.05, gstAdditional: 0.18, legal: 50000,
  maintenanceRate: 4, maintenanceMonths: 24, corpusRate: 40, gstMaintenance: 0.18, fallbackFactor: 2,
  far: [{ dimension: '30 X 50', facing: 'East', bua: 3000 }, { dimension: '40 X 60', facing: 'North', bua: 4321.987 }],
  sizes: [{ dimension: '30 X 50', plotArea: 1500 }, { dimension: '40 X 60', plotArea: 2400 }],
  plc: [{ type: 'East Facing', rate: 500 }, { type: 'Corner', rate: 333 }],
  premiums: [
    { id: 'corner', label: 'Corner', basis: 'plot-sqft', amount: 200, taxable: true },
    { id: 'park', label: 'Park facing', basis: 'fixed', amount: 175555, taxable: true, gstRate: 0.12 },
    { id: 'view', label: 'Lake view', basis: 'bua-sqft', amount: 33.33, taxable: false },
  ],
  charges: [
    { id: 'power', label: 'Power backup', basis: 'bua-sqft', amount: 50, taxable: true, gstRate: 0.12 },
    { id: 'club2', label: 'Club membership', basis: 'fixed', amount: 99999, taxable: false },
    { id: 'water', label: 'Water connection', basis: 'plot-sqft', amount: 7.77, taxable: true, gstRate: 0.28, appliesToAll: true },
  ],
}
const RATES = sanitizeRates(RAW_RATES)!

const TYPES_RAW = [
  { id: 'v3', label: '3BHK East', config: '3BHK', bua: 3200, carpet: 2000, specs: [], floorPlans: [], priceBasis: { baseRate: 11000, constructionRate: 4500 }, active: true },
  { id: 'vbua', label: 'Only BUA', config: '4BHK', bua: 3777.77, carpet: 0, specs: [], floorPlans: [], priceBasis: {}, active: true },
  { id: 'vbasis', label: 'Basis BUA', config: '4BHK', bua: 3000, carpet: 0, specs: [], floorPlans: [], priceBasis: { buaOverride: 2850.5, baseRate: 9876.5 }, active: true },
  { id: 'vold', label: 'Retired', config: '3BHK', bua: 2500, carpet: 0, specs: [], floorPlans: [], priceBasis: { baseRate: 15000, constructionRate: 6000 }, active: false },
]
const TYPES = sanitizeVillaTypes(TYPES_RAW)

type RawUnit = Record<string, unknown>
// The client prices the unit with sanitized rates (RATES_SPEC) and the type's defaults, active or not (UnitCostSheet, inventoryActions).
const clientSheet = (unit: RawUnit) => {
  const type = TYPES.find(item => item.id === unit.villaTypeId)
  return priceVilla(unitPricingInput(unitPricingSourceOf(unit), type ? villaTypeDefaults(type) : undefined), RATES)
}

const fire = (dealId: string, after: Record<string, unknown>) =>
  fake.handler!({ time: '2026-12-18T10:00:00.000Z', params: { dealId }, data: { before: { data: () => ({ stage: 'Negotiation', unitId: after.unitId }) }, after: { data: () => after } } })
const amounts = (dealId: string) =>
  [...fake.docs.entries()].filter(([path]) => path.startsWith(`crm_payments/${dealId}-m`)).sort(([a], [b]) => Number(a.split('-m')[1]) - Number(b.split('-m')[1])).map(([, data]) => data.amount as number)
const total = (values: number[]) => values.reduce((sum, value) => sum + value, 0)

beforeEach(() => {
  fake.docs.clear()
  fake.docs.set('shared_documents/rates', { doc: { rates: RAW_RATES } })
  fake.docs.set('shared_documents/crm_settings', { doc: { villaTypes: TYPES_RAW } })
})

const MATRIX: [string, RawUnit][] = [
  ['base rate override per sq ft', { plotArea: 1500, facing: 'East', plc: 'East Facing', baseRateOverride: { basis: 'sqft', value: 12345.67 } }],
  ['base rate override fixed', { plotArea: 1500, facing: 'East', baseRateOverride: { basis: 'fixed', value: 31234567.5 } }],
  ['construction override per sq ft', { plotArea: 1500, facing: 'East', constructionRateOverride: { basis: 'sqft', value: 5111.11 } }],
  ['construction override fixed', { plotArea: 1500, facing: 'East', constructionRateOverride: { basis: 'fixed', value: 15000001 } }],
  ['both overrides beat the type defaults', { plotArea: 1500, facing: 'East', villaTypeId: 'v3', baseRateOverride: { basis: 'fixed', value: 30000000 }, constructionRateOverride: { basis: 'sqft', value: 4999 } }],
  ['type defaults only (rates and bua)', { plotArea: 1500, facing: 'East', villaTypeId: 'v3' }],
  ['type with only a bua', { plotArea: 2400, facing: 'North', villaTypeId: 'vbua' }],
  ['type with a price-basis bua and base rate', { plotArea: 2400, facing: 'North', villaTypeId: 'vbasis', plc: 'Corner' }],
  ['malformed overrides fall back to the type', { plotArea: 1500, facing: 'East', villaTypeId: 'v3', baseRateOverride: { basis: 'percent', value: 10 }, constructionRateOverride: { basis: 'sqft', value: 0 } }],
  ['override value given as a string is ignored', { plotArea: 1500, facing: 'East', baseRateOverride: { basis: 'sqft', value: '12000' } }],
  ['premiums and charges, taxable with custom GST', { plotArea: 2400, facing: 'North', plc: 'Corner', premiumIds: ['corner', 'park', 'view'], chargeIds: ['power', 'club2'] }],
  ['taxable premium with the default GST only', { plotArea: 1500, facing: 'East', premiumIds: ['corner'] }],
  ['picked id that is not in the rate card', { plotArea: 1500, facing: 'East', premiumIds: ['gone'], chargeIds: ['nope'] }],
  ['missing plot area with a bua override and plot-based lines', { facing: 'East', buaOverride: 2600, plc: 'East Facing', premiumIds: ['corner', 'park'], chargeIds: ['power'] }],
  ['plot area stored as a string', { plotArea: '1500', facing: 'East', premiumIds: ['corner'] }],
  ['inactive type still prices from its defaults', { plotArea: 1500, facing: 'East', villaTypeId: 'vold', premiumIds: ['park'] }],
  ['unknown type id prices on the rate card', { plotArea: 1500, facing: 'East', villaTypeId: 'does-not-exist', chargeIds: ['power'] }],
  ['junk in the id lists is dropped', { plotArea: 1500, facing: 'East', premiumIds: ['corner', 7], chargeIds: 'power' }],
]

describe('C1.1 parity: client cost sheet vs server booking payments', () => {
  it.each(MATRIX)('%s: payments match the cost sheet rows to the rupee', async (_name, unit) => {
    fake.docs.set('crm_units/U1', unit)
    const sheet = clientSheet(unit)
    expect(sheet).not.toBeNull()
    await fire('RAW', { stage: 'Token Paid', unitId: 'U1' })
    const rows = sheet!.schedule.filter(row => !row.header && !row.memo && typeof row.amount === 'number' && row.amount > 0).map(row => row.amount as number)
    const paid = amounts('RAW')
    expect(paid).toEqual(rows)
    expect(paid.every(Number.isInteger)).toBe(true)
    expect(total(paid)).toBe(sheet!.grandTotal)
  })

  it.each(MATRIX)('%s: a deal at the total villa cost splits to that total exactly', async (_name, unit) => {
    fake.docs.set('crm_units/U1', unit)
    const sheet = clientSheet(unit)!
    await fire('TVC', { stage: 'Token Paid', unitId: 'U1', value: sheet.totalVillaCost })
    const paid = amounts('TVC')
    expect(paid.length).toBe(sheet.schedule.filter(row => !row.header && !row.memo && (row.amount ?? 0) > 0).length)
    expect(paid.every(amount => Number.isInteger(amount) && amount >= 0)).toBe(true)
    expect(total(paid)).toBe(sheet.totalVillaCost)
  })

  it('the matrix really exercises different prices (no case silently collapses to the rate card)', () => {
    const plain = clientSheet({ plotArea: 1500, facing: 'East' })!.grandTotal
    const changed = ['base rate override per sq ft', 'base rate override fixed', 'construction override per sq ft', 'construction override fixed', 'type defaults only (rates and bua)', 'premiums and charges, taxable with custom GST', 'inactive type still prices from its defaults']
    for (const name of changed) expect(clientSheet(MATRIX.find(([label]) => label === name)![1])!.grandTotal, name).not.toBe(plain)
    // These must price exactly as the plain rate card, since every extra is invalid or unknown.
    expect(clientSheet({ plotArea: 1500, facing: 'East', baseRateOverride: { basis: 'sqft', value: '12000' } })!.grandTotal).toBe(plain)
    expect(clientSheet({ plotArea: 1500, facing: 'East', villaTypeId: 'does-not-exist' })!.grandTotal).toBe(plain)
  })

  it('missing plot area is flagged and prices plot-based lines at zero on both sides', async () => {
    const unit = { facing: 'East', buaOverride: 2600, premiumIds: ['corner'] }
    const sheet = clientSheet(unit)!
    expect(sheet.warnings).toEqual(['plot-area-missing'])
    expect(sheet.plc).toBe(0)
    expect(sheet.infra).toBe(0)
    expect(sheet.premiums?.find(line => line.id === 'corner')?.amount).toBe(0)
  })

  it('custom GST on a taxable charge and a taxable premium is applied, the default GST otherwise', () => {
    const sheet = clientSheet({ plotArea: 2400, facing: 'North', premiumIds: ['corner', 'park', 'view'], chargeIds: ['power'] })!
    const premium = (id: string) => sheet.premiums!.find(line => line.id === id)!
    expect(premium('park').gst).toBe(Math.round(175555 * 0.12))
    expect(premium('corner').gst).toBe(Math.round(2400 * 200 * 0.18))
    expect(premium('view').gst).toBe(0)
    expect(sheet.gstPremiums).toBe(premium('park').gst + premium('corner').gst)
    expect(sheet.charges!.map(line => line.id).sort()).toEqual(['power', 'water'])
  })

  it('an invalid premium list is dropped on both sides, so the booking still matches', async () => {
    const raw = { ...RAW_RATES, premiums: [...RAW_RATES.premiums, { id: 'bad', label: 'Bad', basis: 'plot-sqft', amount: -5, taxable: true }] }
    fake.docs.set('shared_documents/rates', { doc: { rates: raw } })
    fake.docs.set('crm_units/U1', { plotArea: 1500, facing: 'East', premiumIds: ['corner'] })
    const sheet = priceVilla(unitPricingInput(unitPricingSourceOf({ plotArea: 1500, facing: 'East', premiumIds: ['corner'] })), sanitizeRates(raw)!)!
    expect(sheet.premiums).toBeUndefined()
    await fire('BAD', { stage: 'Token Paid', unitId: 'U1' })
    expect(total(amounts('BAD'))).toBe(sheet.grandTotal)
  })

  it('a villaTypes setting that is not an array books on the rate card', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { villaTypes: { v3: TYPES_RAW[0] } } })
    fake.docs.set('crm_units/U1', { plotArea: 1500, facing: 'East', villaTypeId: 'v3' })
    const plain = priceVilla(unitPricingInput(unitPricingSourceOf({ plotArea: 1500, facing: 'East' })), RATES)!
    await fire('NA', { stage: 'Token Paid', unitId: 'U1' })
    expect(total(amounts('NA'))).toBe(plain.grandTotal)
  })
})

describe('C1.1 unitPricingSourceOf with raw Firestore-like documents', () => {
  it('strings where numbers are expected: plotArea coerces, buaOverride is dropped', () => {
    const source = unitPricingSourceOf({ plotArea: '1500', facing: 'East', buaOverride: '2000' })
    expect(source.plotArea).toBe(1500)
    expect(source.buaOverride).toBeUndefined()
  })

  it('a non-numeric plotArea becomes NaN, which the engine flags as missing', () => {
    for (const plotArea of [undefined, 'abc', { value: 1500 }]) {
      const source = unitPricingSourceOf({ plotArea, facing: 'East', buaOverride: 2000 })
      expect(Number.isNaN(source.plotArea)).toBe(true)
      expect(priceVilla(unitPricingInput(source), RATES)!.warnings).toEqual(['plot-area-missing'])
    }
  })

  it('arrays, booleans and null are not accepted as a plot area', () => {
    // Number([1500]) is 1500, Number(true) is 1 and Number(null) is 0: junk must not become a real plot area.
    for (const plotArea of [[1500], true, null, '']) {
      const sheet = priceVilla(unitPricingInput(unitPricingSourceOf({ plotArea, facing: 'East', buaOverride: 2000 })), RATES)!
      expect(sheet.warnings, JSON.stringify(plotArea)).toEqual(['plot-area-missing'])
    }
  })

  it('non-string texts are dropped, never stringified', () => {
    const source = unitPricingSourceOf({ plotArea: 1500, facing: 'East', dimension: 5, plc: ['East Facing'], plot1: { no: 1 } })
    expect(source.dimension).toBeUndefined()
    expect(source.plc).toBeUndefined()
    expect(source.plot1).toBeUndefined()
  })

  it('an object or array facing does not become "[object Object]"', () => {
    expect(unitPricingSourceOf({ plotArea: 1500, facing: { name: 'East' } }).facing).not.toContain('[object')
    expect(unitPricingSourceOf({ plotArea: 1500, facing: ['East'] }).facing).not.toBe('East')
  })

  it('an empty document gives a source that prices to null or flags the plot area, without throwing', () => {
    const source = unitPricingSourceOf({})
    expect(source.facing).toBe('')
    expect(() => priceVilla(unitPricingInput(source), RATES)).not.toThrow()
  })

  it('nested junk and arrays in the override slots fall back to the rate card', () => {
    const plain = priceVilla({ plotArea: 1500, facing: 'East' }, RATES)!
    for (const junk of [['sqft', 12000], { basis: { deep: 'sqft' }, value: 12000 }, { basis: 'sqft', value: { n: 12000 } }, { basis: 'sqft', value: Number.POSITIVE_INFINITY }, { basis: 'fixed', value: -1 }, 'sqft:12000', 12000]) {
      const sheet = priceVilla(unitPricingInput(unitPricingSourceOf({ plotArea: 1500, facing: 'East', baseRateOverride: junk, constructionRateOverride: junk })), RATES)!
      expect(sheet.baseSalePrice, JSON.stringify(junk)).toBe(plain.baseSalePrice)
      expect(sheet.constructionCost, JSON.stringify(junk)).toBe(plain.constructionCost)
    }
  })

  it('id lists are cleaned item by item: trim, drop non-strings and blanks, dedupe, keep the first 50; prices match the clean list', () => {
    const source = (premiumIds: unknown) => unitPricingInput(unitPricingSourceOf({ plotArea: 1500, facing: 'East', premiumIds }))
    const ids = (premiumIds: unknown) => source(premiumIds).premiumIds
    expect(ids({ 0: 'corner' })).toBeUndefined()
    expect(ids('corner')).toBeUndefined()
    expect(ids(['corner', null])).toEqual(['corner'])
    expect(ids(['corner', ' '])).toEqual(['corner'])
    expect(ids(['corner', 7, ['x']])).toEqual(['corner'])
    expect(ids([' corner '])).toEqual(['corner'])
    expect(ids(['corner', 'corner', ' corner'])).toEqual(['corner'])
    const fifty = Array.from({ length: 50 }, (_, index) => `p${index}`)
    expect(ids(fifty)).toEqual(fifty)
    expect(ids([...fifty, 'p50'])).toEqual(fifty)
    // The client cleans the same way, so a junk list must price exactly like its clean form.
    const clean = priceVilla(source(['corner']), RATES)!
    for (const junk of [['corner', null], ['corner', ' '], [' corner '], ['corner', 7], ['corner', 'corner']]) {
      expect(priceVilla(source(junk), RATES)!.grandTotal, JSON.stringify(junk)).toBe(clean.grandTotal)
    }
    const withCornerLast = priceVilla(source([...fifty, 'corner']), RATES)!
    expect(withCornerLast.premiums, 'corner is the 51st id, so it is cut').toBeUndefined()
  })

  it('a duplicated premium id is priced once', () => {
    const once = priceVilla(unitPricingInput(unitPricingSourceOf({ plotArea: 1500, facing: 'East', premiumIds: ['corner'] })), RATES)!
    const twice = priceVilla(unitPricingInput(unitPricingSourceOf({ plotArea: 1500, facing: 'East', premiumIds: ['corner', 'corner'] })), RATES)!
    expect(twice.grandTotal).toBe(once.grandTotal)
  })
})
