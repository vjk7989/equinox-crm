import { describe, expect, it } from 'vitest'
import { DEFAULT_SCHEDULE } from './paymentLib'
import { DEFAULT_LABELS, LABEL_KEYS, excelRound, labelOf, priceVilla, type CostSheet, type PriceLine, type PricingInput, type Rates } from './pricingLib'
import { sanitizeRates } from './ratesLib'

// Made-up rates with round FAR areas so the expected figures can be written by hand.
const RATES: Rates = {
  baseRate: 10000, constructionRate: 4000, clubhouse: 300000, infraRate: 400, bescomRate: 150, gstConstruction: 0.05, gstAdditional: 0.18, legal: 50000,
  maintenanceRate: 4, maintenanceMonths: 24, corpusRate: 40, gstMaintenance: 0.18, fallbackFactor: 2,
  far: [{ dimension: '30 X 50', facing: 'East', bua: 3000 }, { dimension: '40 X 60', facing: 'East', bua: 4000 }],
  sizes: [{ dimension: '30 X 50', plotArea: 1500 }],
  plc: [{ type: 'East Facing', rate: 500 }],
}
const line = (extra: Partial<PriceLine> & { id: string }): PriceLine => ({ label: extra.id, basis: 'fixed', amount: 1000, taxable: false, ...extra })
const withLines = (premiums: PriceLine[] = [], charges: PriceLine[] = [], extra: Partial<Rates> = {}): Rates => ({ ...RATES, premiums, charges, ...extra })
const villa = (extra: Partial<PricingInput> = {}): PricingInput => ({ plotArea: 1500, facing: 'East', ...extra })
const sheet = (extra: Partial<PricingInput> = {}, rates: Rates = RATES): CostSheet => {
  const result = priceVilla(villa(extra), rates)
  if (!result) throw new Error('expected a cost sheet')
  return result
}
const raw = (extra: Record<string, unknown> = {}) => ({ ...RATES, ...extra })
const scheduleTotal = (result: CostSheet) => result.schedule.filter(row => !row.memo && row.amount !== null).reduce((total, row) => total + (row.amount as number), 0)
const goodSchedule = () => ({ atsLandPercent: DEFAULT_SCHEDULE.atsLandPercent, construction: DEFAULT_SCHEDULE.construction.map(row => ({ ...row })) })

describe('precedence for BUA', () => {
  it('villa BUA override beats the type BUA, which beats the FAR table', () => {
    expect(sheet({ buaOverride: 2500, typeDefaults: { buaOverride: 2800 } })).toMatchObject({ bua: 2500, basis: 'Override' })
    expect(sheet({ typeDefaults: { buaOverride: 2800 } })).toMatchObject({ bua: 2800, basis: 'Villa type' })
    expect(sheet()).toMatchObject({ bua: 3000, basis: 'FAR break-up' })
  })
  it('a villa BUA override of 0, negative or NaN falls through to the type BUA', () => {
    for (const bad of [0, -100, Number.NaN]) expect(sheet({ buaOverride: bad, typeDefaults: { buaOverride: 2800 } })).toMatchObject({ bua: 2800, basis: 'Villa type' })
  })
  it('a type BUA of 0, negative, NaN or string falls through to the FAR table', () => {
    for (const bad of [0, -1, Number.NaN, '2800' as unknown as number]) expect(sheet({ typeDefaults: { buaOverride: bad } })).toMatchObject({ bua: 3000, basis: 'FAR break-up' })
  })
  it('the villa dimension beats the type dimension for the FAR lookup', () => {
    expect(sheet({ dimension: '40 X 60', typeDefaults: { dimension: '30 X 50' } })).toMatchObject({ dimension: '40 X 60', bua: 4000 })
    expect(sheet({ typeDefaults: { dimension: '40 X 60' } })).toMatchObject({ dimension: '40 X 60', bua: 4000 })
  })
  it('a blank villa dimension does not hide the type dimension', () => {
    expect(sheet({ dimension: '   ', typeDefaults: { dimension: '40 X 60' } }).dimension).toBe('40 X 60')
  })
})

describe('precedence for rates', () => {
  it('villa sqft override, then type rate, then rate card for the base price', () => {
    expect(sheet({ baseRateOverride: { basis: 'sqft', value: 9000 }, typeDefaults: { baseRate: 11000 } }).baseSalePrice).toBe(27000000)
    expect(sheet({ typeDefaults: { baseRate: 11000 } }).baseSalePrice).toBe(33000000)
    expect(sheet().baseSalePrice).toBe(30000000)
  })
  it('a fixed override is a flat amount independent of BUA; a sqft override scales with BUA', () => {
    const fixed = { basis: 'fixed', value: 25000000 } as const
    expect(sheet({ baseRateOverride: fixed }).baseSalePrice).toBe(25000000)
    expect(sheet({ baseRateOverride: fixed, buaOverride: 5000 }).baseSalePrice).toBe(25000000)
    expect(sheet({ baseRateOverride: { basis: 'sqft', value: 9000 }, buaOverride: 5000 }).baseSalePrice).toBe(45000000)
  })
  it('a fixed construction override prices construction and the schedule still adds up', () => {
    const result = sheet({ constructionRateOverride: { basis: 'fixed', value: 10000001 } })
    expect(result.constructionCost).toBe(10000001)
    expect(result.gstConstruction).toBe(excelRound(10000001 * 0.05))
    expect(scheduleTotal(result)).toBe(result.grandTotal)
  })
  // Zero means "not set": the next level prices the villa (a free villa is a discount).
  it('a zero villa override falls through to the next level', () => {
    expect(sheet({ baseRateOverride: { basis: 'sqft', value: 0 }, typeDefaults: { baseRate: 11000 } }).baseSalePrice).toBe(33000000)
    expect(sheet({ baseRateOverride: { basis: 'fixed', value: 0 } }).baseSalePrice).toBe(30000000)
  })
  it('a zero type rate falls back to the rate card', () => {
    expect(sheet({ typeDefaults: { baseRate: 0 } }).baseSalePrice).toBe(30000000)
  })
  it('a negative, NaN, string or unknown-basis override is ignored', () => {
    const bad = [
      { basis: 'sqft', value: -1 },
      { basis: 'fixed', value: Number.NaN },
      { basis: 'sqft', value: '9000' },
      { basis: 'per-plot', value: 9000 },
      { basis: 'sqft', value: Number.POSITIVE_INFINITY },
    ]
    for (const override of bad) expect(sheet({ baseRateOverride: override as never, typeDefaults: { baseRate: 11000 } }).baseSalePrice).toBe(33000000)
  })
  it('a negative or string type rate is ignored and the rate card applies', () => {
    expect(sheet({ typeDefaults: { baseRate: -5 } }).baseSalePrice).toBe(30000000)
    expect(sheet({ typeDefaults: { constructionRate: '5000' as unknown as number } }).constructionCost).toBe(12000000)
  })
  it('a fractional sqft override is rounded to whole rupees', () => {
    expect(sheet({ baseRateOverride: { basis: 'sqft', value: 9999.9999 } }).baseSalePrice).toBe(excelRound(3000 * 9999.9999))
    expect(Number.isInteger(sheet({ baseRateOverride: { basis: 'fixed', value: 1234567.5 } }).baseSalePrice)).toBe(true)
  })
})

describe('premiums into A, charges into B', () => {
  const premiums = [line({ id: 'corner', basis: 'plot-sqft', amount: 200, taxable: true }), line({ id: 'garden', basis: 'fixed', amount: 150000, taxable: false })]
  const charges = [line({ id: 'water', basis: 'bua-sqft', amount: 50, taxable: true, gstRate: 0.12 }), line({ id: 'gas', basis: 'fixed', amount: 40000, taxable: true, gstRate: 0 })]
  const rates = withLines(premiums, charges)
  const result = sheet({ premiumIds: ['corner', 'garden'], chargeIds: ['water', 'gas'] }, rates)
  const plain = sheet()

  it('prices each line on its basis', () => {
    expect(result.premiums).toEqual([{ id: 'corner', label: 'corner', amount: 300000, gst: 54000 }, { id: 'garden', label: 'garden', amount: 150000, gst: 0 }])
    expect(result.charges).toEqual([{ id: 'water', label: 'water', amount: 150000, gst: 18000 }, { id: 'gas', label: 'gas', amount: 40000, gst: 0 }])
  })
  it('totals equal the sum of the lines', () => {
    expect(result.villaPricing).toBe(result.baseSalePrice + result.plc + 300000 + 150000)
    expect(result.additional).toBe(result.clubhouse + result.infra + result.bescom + 150000 + 40000)
    expect(result.gstAdditional).toBe(plain.gstAdditional + 18000)
    expect(result.gstPremiums).toBe(54000)
    expect(result.totalVillaCost).toBe(result.villaPricing + result.additional)
    expect(result.gstLegalTotal).toBe(result.gstConstruction + result.gstAdditional + (result.gstPremiums ?? 0) + result.legal)
    expect(result.grandTotal).toBe(result.totalVillaCost + result.gstLegalTotal + result.maintenanceTotal)
    expect(result.grandTotal - plain.grandTotal).toBe(300000 + 150000 + 150000 + 40000 + 54000 + 18000)
  })
  it('premiums and charges do not change construction, maintenance or the BUA', () => {
    expect(result).toMatchObject({ constructionCost: plain.constructionCost, gstConstruction: plain.gstConstruction, maintenanceTotal: plain.maintenanceTotal, bua: plain.bua })
  })
  it('the schedule still sums to the grand total', () => {
    expect(scheduleTotal(result)).toBe(result.grandTotal)
  })
  it('the schedule sums to the grand total with fractional per-sqft amounts and odd GST rates', () => {
    const odd = withLines([line({ id: 'p', basis: 'plot-sqft', amount: 12.345, taxable: true, gstRate: 0.0725 })], [line({ id: 'c', basis: 'bua-sqft', amount: 7.777, taxable: true })])
    const oddSheet = sheet({ premiumIds: ['p'], chargeIds: ['c'], buaOverride: 2999.99, plotArea: 1501 }, odd)
    expect(scheduleTotal(oddSheet)).toBe(oddSheet.grandTotal)
    for (const priced of [...oddSheet.premiums!, ...oddSheet.charges!]) {
      expect(Number.isInteger(priced.amount)).toBe(true)
      expect(Number.isInteger(priced.gst)).toBe(true)
    }
  })
  it('a taxable line with no gstRate uses gstAdditional; gstRate 0 gives no GST; a non-taxable line ignores gstRate', () => {
    const lines = [line({ id: 'a', amount: 100000, taxable: true }), line({ id: 'b', amount: 100000, taxable: true, gstRate: 0 }), line({ id: 'c', amount: 100000, taxable: false, gstRate: 0.12 })]
    const priced = sheet({ chargeIds: ['a', 'b', 'c'] }, withLines([], lines)).charges
    expect(priced?.map(item => item.gst)).toEqual([18000, 0, 0])
  })
  it('rounds line amounts and GST half away from zero', () => {
    const lines = [line({ id: 'half', basis: 'fixed', amount: 100.5, taxable: false }), line({ id: 'gst', basis: 'fixed', amount: 4, taxable: true, gstRate: 0.125 })]
    expect(sheet({ chargeIds: ['half', 'gst'] }, withLines([], lines)).charges).toEqual([
      { id: 'half', label: 'half', amount: 101, gst: 0 },
      { id: 'gst', label: 'gst', amount: 4, gst: 1 },
    ])
  })
})

describe('bases', () => {
  it('a plot-sqft premium on a villa with plot area 0 prices at 0 (BUA from the override)', () => {
    const rates = withLines([line({ id: 'p', basis: 'plot-sqft', amount: 200, taxable: true })])
    const result = sheet({ plotArea: 0, buaOverride: 2000, premiumIds: ['p'] }, rates)
    expect(result.premiums).toEqual([{ id: 'p', label: 'p', amount: 0, gst: 0 }])
    expect(scheduleTotal(result)).toBe(result.grandTotal)
  })
  it('a villa with no plot area at all gives no NaN anywhere in the sheet', () => {
    const rates = withLines([line({ id: 'p', basis: 'plot-sqft', amount: 200, taxable: true })])
    const result = priceVilla({ facing: 'East', buaOverride: 2000, premiumIds: ['p'] } as unknown as PricingInput, rates)
    if (result) {
      expect(Number.isFinite(result.grandTotal)).toBe(true)
      expect(result.premiums?.every(item => Number.isFinite(item.amount))).toBe(true)
    }
  })
  it('a bua-sqft charge uses the type BUA when the villa has none', () => {
    const rates = withLines([], [line({ id: 'c', basis: 'bua-sqft', amount: 10, taxable: false })])
    expect(sheet({ typeDefaults: { buaOverride: 2800 }, chargeIds: ['c'] }, rates).charges?.[0].amount).toBe(28000)
    expect(sheet({ buaOverride: 2500, typeDefaults: { buaOverride: 2800 }, chargeIds: ['c'] }, rates).charges?.[0].amount).toBe(25000)
  })
  it('a fixed line ignores both areas', () => {
    const rates = withLines([line({ id: 'f', basis: 'fixed', amount: 77777, taxable: false })])
    expect(sheet({ plotArea: 9999, buaOverride: 9999, premiumIds: ['f'] }, rates).premiums?.[0].amount).toBe(77777)
  })
})

describe('picking lines', () => {
  const rates = withLines([line({ id: 'all', appliesToAll: true }), line({ id: 'pick' })], [line({ id: 'pick' })])

  it('appliesToAll plus picked is counted once', () => {
    expect(sheet({ premiumIds: ['all', 'all'] }, rates).premiums?.map(item => item.id)).toEqual(['all'])
  })
  it('duplicate picked ids are counted once', () => {
    expect(sheet({ premiumIds: ['pick', 'pick'] }, rates).premiums?.map(item => item.id)).toEqual(['all', 'pick'])
  })
  it('unknown picked ids are ignored', () => {
    expect(sheet({ premiumIds: ['ghost'], chargeIds: ['ghost'] }, rates)).toMatchObject({ premiums: [{ id: 'all' }] })
    expect(sheet({ chargeIds: ['ghost'] }, rates).charges).toBeUndefined()
  })
  it('a premium id does not pick a charge with the same id', () => {
    const result = sheet({ premiumIds: ['pick'] }, rates)
    expect(result.premiums?.map(item => item.id)).toEqual(['all', 'pick'])
    expect(result.charges).toBeUndefined()
  })
  it('ids that are not an array pick nothing but appliesToAll lines still price', () => {
    expect(sheet({ premiumIds: 'pick' as unknown as string[] }, rates).premiums?.map(item => item.id)).toEqual(['all'])
    expect(sheet({ premiumIds: null as unknown as string[] }, rates).premiums?.map(item => item.id)).toEqual(['all'])
  })
})

describe('sanitizeRates: premiums and charges', () => {
  const good = { id: 'corner', label: 'Corner', basis: 'plot-sqft', amount: 200, taxable: true }
  const parse = (premiums: unknown, extra: Record<string, unknown> = {}) => sanitizeRates(raw({ premiums, ...extra }))

  it('keeps a valid list', () => {
    expect(parse([good])?.premiums).toEqual([good])
  })
  it.each([
    ['negative amount', { amount: -1 }],
    ['NaN amount', { amount: Number.NaN }],
    ['Infinity amount', { amount: Number.POSITIVE_INFINITY }],
    ['string amount', { amount: '200' }],
    ['unknown basis', { basis: 'sqft' }],
    ['blank id', { id: '  ' }],
    ['blank label', { label: '' }],
    ['string taxable', { taxable: 'yes' }],
    ['gstRate 1', { gstRate: 1 }],
    ['negative gstRate', { gstRate: -0.1 }],
    ['string gstRate', { gstRate: '0.18' }],
    ['string appliesToAll', { appliesToAll: 'true' }],
  ])('one line with %s drops the whole list but the rest of the rates survive', (_name, bad) => {
    const charges = [{ id: 'water', label: 'Water', basis: 'fixed', amount: 1000, taxable: false }]
    const result = parse([good, { ...good, id: 'other', ...bad }], { charges, labels: { plc: 'Location' }, schedule: goodSchedule() })
    expect(result).not.toBeNull()
    expect(result?.premiums).toBeUndefined()
    expect(result?.charges).toEqual(charges)
    expect(result?.labels).toEqual({ plc: 'Location' })
    expect(result?.schedule).toBeDefined()
    expect(result?.baseRate).toBe(RATES.baseRate)
    expect(result?.far).toEqual(RATES.far)
  })
  it('gstRate 0 and 0.999 are kept', () => {
    expect(parse([{ ...good, gstRate: 0 }, { ...good, id: 'b', gstRate: 0.999 }])?.premiums?.map(item => item.gstRate)).toEqual([0, 0.999])
  })
  it('duplicate ids, also after trimming, drop the list', () => {
    expect(parse([good, { ...good }])?.premiums).toBeUndefined()
    expect(parse([good, { ...good, id: ' corner ' }])?.premiums).toBeUndefined()
  })
  it('50 lines are kept and 51 drop the list', () => {
    const many = (count: number) => Array.from({ length: count }, (_, index) => ({ ...good, id: `p${index}` }))
    expect(parse(many(50))?.premiums).toHaveLength(50)
    expect(parse(many(51))?.premiums).toBeUndefined()
  })
  it('a non-array, a non-object line or an empty list leaves no key', () => {
    for (const bad of [{ 0: good }, 'corner', null, [], [good, null], [good, ['x']]]) {
      const result = parse(bad)
      expect(result).not.toBeNull()
      expect(result && 'premiums' in result).toBe(false)
    }
  })
  it('strips unknown keys, trims and clips texts, and omits appliesToAll false', () => {
    const parsed = parse([{ ...good, id: `  ${'x'.repeat(60)}  `, label: 'L'.repeat(100), appliesToAll: false, evil: '<script>' }])?.premiums?.[0]
    expect(parsed).toEqual({ id: 'x'.repeat(40), label: 'L'.repeat(80), basis: 'plot-sqft', amount: 200, taxable: true })
  })
  it('an amount of 0 is a valid line', () => {
    expect(parse([{ ...good, amount: 0 }])?.premiums?.[0].amount).toBe(0)
  })
})

describe('sanitizeRates: labels', () => {
  it('keeps every known label key', () => {
    const labels = Object.fromEntries(LABEL_KEYS.map(key => [key, `Custom ${key}`]))
    const result = sanitizeRates(raw({ labels }))
    for (const key of LABEL_KEYS) expect(labelOf(result, key)).toBe(`Custom ${key}`)
  })
  it('drops non-string, blank and unknown keys one by one and trims and clips the rest', () => {
    const result = sanitizeRates(raw({ labels: { plc: 42, grandTotal: '   ', villaPricing: { text: 'x' }, unknown: 'x', __proto__: 'x', bua: `  ${'b'.repeat(130)}  `, legal: ' Legal ' } }))
    expect(result?.labels).toEqual({ bua: 'b'.repeat(120), legal: 'Legal' })
    expect(labelOf(result, 'plc')).toBe(DEFAULT_LABELS.plc)
  })
  it('keeps HTML as plain text (escaping is the renderer’s job)', () => {
    expect(sanitizeRates(raw({ labels: { plc: '<img src=x onerror=alert(1)>' } }))?.labels).toEqual({ plc: '<img src=x onerror=alert(1)>' })
  })
  it('labels of only bad values, an array or a string leave no key and keep the rates', () => {
    for (const bad of [{ plc: 1 }, ['plc'], 'plc', null]) {
      const result = sanitizeRates(raw({ labels: bad }))
      expect(result).not.toBeNull()
      expect(result && 'labels' in result).toBe(false)
    }
  })
  it('the PLC label on the sheet uses labels.plc for both an empty and a typed PLC', () => {
    const rates = { ...RATES, labels: { plc: 'Location premium' } }
    expect(sheet({}, rates).plcLabel).toBe('Location premium')
    expect(sheet({ plc: 'East Facing' }, rates).plcLabel).toBe('Location premium – East Facing')
  })
})

describe('schedule.fixedRows', () => {
  it('drops unknown keys and non-object entries but keeps the schedule', () => {
    const result = sanitizeRates(raw({ schedule: { ...goodSchedule(), fixedRows: { booking: { timeline: '7 days' }, mystery: { timeline: 'x' }, ats: 'nope', saleDeed: { particulars: 5, timeline: '  ' } } } }))
    expect(result?.schedule?.fixedRows).toEqual({ booking: { timeline: '7 days' } })
    expect(result?.schedule?.construction).toHaveLength(DEFAULT_SCHEDULE.construction.length)
  })
  it('fixedRows as an array or a string leaves the schedule without fixedRows', () => {
    for (const bad of [[{ timeline: 'x' }], 'x']) {
      const result = sanitizeRates(raw({ schedule: { ...goodSchedule(), fixedRows: bad } }))
      expect(result?.schedule).toBeDefined()
      expect(result?.schedule && 'fixedRows' in result.schedule).toBe(false)
    }
  })
  it('changes only the text of the fixed rows, never the amounts', () => {
    const fixedRows = { booking: { particulars: 'Token', percentage: 'Token amt', timeline: 'Today' }, ats: { particulars: 'ATS', percentage: 'P', timeline: 'T' }, saleDeed: { particulars: 'Deed' }, atb: { particulars: 'Build' }, beforePossession: { timeline: 'Handover' } }
    const plain = sheet({}, { ...RATES, schedule: goodSchedule() })
    const custom = sheet({}, { ...RATES, schedule: { ...goodSchedule(), fixedRows } })
    expect(custom.schedule.map(row => row.amount)).toEqual(plain.schedule.map(row => row.amount))
    expect(custom.schedule[0]).toMatchObject({ particulars: 'Token', percentage: 'Token amt', timeline: 'Today' })
    expect(custom.schedule[2]).toMatchObject({ particulars: 'Deed', percentage: plain.schedule[2].percentage, timeline: plain.schedule[2].timeline })
    expect(custom.schedule[3]).toMatchObject({ particulars: 'Build', header: true })
    expect(custom.schedule.at(-1)).toMatchObject({ particulars: plain.schedule.at(-1)?.particulars, timeline: 'Handover' })
  })
  it('clips particulars to 120 and timeline to 60 characters', () => {
    const result = sanitizeRates(raw({ schedule: { ...goodSchedule(), fixedRows: { ats: { particulars: 'p'.repeat(200), timeline: 't'.repeat(200) } } } }))
    expect(result?.schedule?.fixedRows?.ats).toEqual({ particulars: 'p'.repeat(120), timeline: 't'.repeat(60) })
  })
})

describe('costSheetTemplate', () => {
  const days = (validityDays: unknown) => sanitizeRates(raw({ costSheetTemplate: { title: 'T', validityDays } }))?.costSheetTemplate?.validityDays
  it.each([[0, undefined], [1, 1], [3650, 3650], [3651, undefined], [1.5, undefined], [-1, undefined], ['30', undefined], [Number.NaN, undefined], [Number.POSITIVE_INFINITY, undefined]])(
    'validityDays %s gives %s',
    (input, expected) => expect(days(input)).toBe(expected),
  )
  it('a template with only a bad validityDays leaves no key and keeps the rates', () => {
    const result = sanitizeRates(raw({ costSheetTemplate: { validityDays: 0 } }))
    expect(result).not.toBeNull()
    expect(result && 'costSheetTemplate' in result).toBe(false)
  })
  it('trims and clips title to 120 and footer to 600, keeps HTML as text, drops unknown keys', () => {
    const result = sanitizeRates(raw({ costSheetTemplate: { title: ` ${'t'.repeat(150)} `, footer: '<b>f</b>'.repeat(100), validityDays: 30, colour: 'red' } }))
    expect(result?.costSheetTemplate).toEqual({ title: 't'.repeat(120), footer: '<b>f</b>'.repeat(100).slice(0, 600), validityDays: 30 })
  })
  it('a non-object template leaves no key and keeps the rates', () => {
    for (const bad of ['Quote', 7, ['t'], null]) {
      const result = sanitizeRates(raw({ costSheetTemplate: bad }))
      expect(result?.baseRate).toBe(RATES.baseRate)
      expect(result && 'costSheetTemplate' in result).toBe(false)
    }
  })
})

describe('backward compatibility and purity', () => {
  it('rates with none of the new keys sanitize to exactly the old keys', () => {
    expect(Object.keys(sanitizeRates(raw()) ?? {}).sort()).toEqual(Object.keys(RATES).sort())
  })
  it('empty premiums and charges price exactly as no premiums and charges', () => {
    const before = sheet({ premiumIds: [], chargeIds: [] })
    expect(sheet({ premiumIds: ['x'], chargeIds: ['y'] }, withLines([], []))).toEqual(before)
    expect('premiums' in before || 'charges' in before).toBe(false)
  })
  it('lines that are neither picked nor appliesToAll leave the sheet unchanged', () => {
    expect(sheet({}, withLines([line({ id: 'p', taxable: true })], [line({ id: 'c', taxable: true })]))).toEqual(sheet())
  })
  it('priceVilla does not mutate the rates or the input', () => {
    const rates = withLines([line({ id: 'p', basis: 'plot-sqft', taxable: true, appliesToAll: true })], [line({ id: 'c', basis: 'bua-sqft', taxable: true, gstRate: 0.12 })], { labels: { plc: 'L' }, schedule: { ...goodSchedule(), fixedRows: { booking: { timeline: 'x' } } }, costSheetTemplate: { title: 'T', validityDays: 10 } })
    const input = villa({ chargeIds: ['c'], premiumIds: ['p'], typeDefaults: { buaOverride: 2800, baseRate: 9000 }, baseRateOverride: { basis: 'fixed', value: 1 } })
    const ratesCopy = structuredClone(rates), inputCopy = structuredClone(input)
    priceVilla(input, rates)
    expect(rates).toEqual(ratesCopy)
    expect(input).toEqual(inputCopy)
  })
  it('sanitizeRates does not mutate its input and returns fresh line objects', () => {
    const input = raw({ premiums: [{ id: ' p ', label: ' L ', basis: 'fixed', amount: 5, taxable: false, extra: 1 }], labels: { plc: ' x ' } })
    const copy = structuredClone(input)
    const result = sanitizeRates(input)
    expect(input).toEqual(copy)
    expect(result?.premiums?.[0]).not.toBe((input.premiums as unknown[])[0])
  })
})
