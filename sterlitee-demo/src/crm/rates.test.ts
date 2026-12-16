import { describe, expect, it } from 'vitest'
import type { Rates } from './pricing'
import { RATES_SPEC, sanitizeRates } from './rates'

// Made-up figures; the real price list never lives in the repo.
const valid = (): Rates => ({
  baseRate: 10000, constructionRate: 4000, clubhouse: 300000, infraRate: 400, bescomRate: 150,
  gstConstruction: 0.05, gstAdditional: 0.18, legal: 50000, maintenanceRate: 4, maintenanceMonths: 24,
  corpusRate: 40, gstMaintenance: 0.18, fallbackFactor: 2,
  far: [{ dimension: '30 X 50', facing: 'East', bua: 3000.5 }],
  sizes: [{ dimension: '30 X 50', plotArea: 1500 }],
  plc: [{ type: 'Corner Site', rate: 900 }],
})
const NUMBERS = ['baseRate', 'constructionRate', 'clubhouse', 'infraRate', 'bescomRate', 'gstConstruction', 'gstAdditional', 'legal', 'maintenanceRate', 'maintenanceMonths', 'corpusRate', 'gstMaintenance', 'fallbackFactor'] as const
const GST = ['gstConstruction', 'gstAdditional', 'gstMaintenance'] as const

describe('sanitizeRates (INV-6)', () => {
  it('returns a clean copy of valid rates', () => {
    expect(sanitizeRates(valid())).toEqual(valid())
  })

  it('trims row text and drops unknown fields', () => {
    const raw = { ...valid(), extra: 'x', far: [{ dimension: ' 30 X 50 ', facing: ' East ', bua: 3000.5, junk: 1 }], plc: [{ type: ' Corner Site ', rate: 900 }] }
    const clean = sanitizeRates(raw)
    expect(clean).not.toHaveProperty('extra')
    expect(clean?.far).toEqual([{ dimension: '30 X 50', facing: 'East', bua: 3000.5 }])
    expect(clean?.plc).toEqual([{ type: 'Corner Site', rate: 900 }])
  })

  it('accepts zero figures and empty tables', () => {
    expect(sanitizeRates({ ...valid(), clubhouse: 0, gstAdditional: 0, far: [], sizes: [], plc: [] })).not.toBeNull()
  })

  it.each([[null], [undefined], ['rates'], [[]], [42]])('rejects a non-object %j', raw => {
    expect(sanitizeRates(raw)).toBeNull()
  })

  it.each(NUMBERS)('rejects a negative, non-finite, string or missing %s', key => {
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, '100', undefined, null]) {
      expect(sanitizeRates({ ...valid(), [key]: bad }), `${key}=${String(bad)}`).toBeNull()
    }
  })

  it.each(GST)('rejects %s >= 1 and accepts just under 1', key => {
    expect(sanitizeRates({ ...valid(), [key]: 1 })).toBeNull()
    expect(sanitizeRates({ ...valid(), [key]: 18 })).toBeNull()
    expect(sanitizeRates({ ...valid(), [key]: 0.999 })).not.toBeNull()
  })

  it('requires maintenanceMonths to be a positive whole number', () => {
    for (const months of [0, 1.5, 23.999]) expect(sanitizeRates({ ...valid(), maintenanceMonths: months }), String(months)).toBeNull()
    for (const months of [1, 12, 24, 60]) expect(sanitizeRates({ ...valid(), maintenanceMonths: months })?.maintenanceMonths).toBe(months)
  })

  it.each(['far', 'sizes', 'plc'] as const)('rejects a missing or non-array %s table', key => {
    expect(sanitizeRates({ ...valid(), [key]: undefined })).toBeNull()
    expect(sanitizeRates({ ...valid(), [key]: {} })).toBeNull()
    expect(sanitizeRates({ ...valid(), [key]: [null] })).toBeNull()
  })

  it.each([
    ['far without facing', { far: [{ dimension: '30 X 50', facing: '', bua: 3000 }] }],
    ['far with blank dimension', { far: [{ dimension: '  ', facing: 'East', bua: 3000 }] }],
    ['far with negative bua', { far: [{ dimension: '30 X 50', facing: 'East', bua: -1 }] }],
    ['far with string bua', { far: [{ dimension: '30 X 50', facing: 'East', bua: '3000' }] }],
    ['size with NaN area', { sizes: [{ dimension: '30 X 50', plotArea: Number.NaN }] }],
    ['size without dimension', { sizes: [{ plotArea: 1500 }] }],
    ['plc without type', { plc: [{ type: '', rate: 900 }] }],
    ['plc with negative rate', { plc: [{ type: 'Corner', rate: -5 }] }],
    ['one bad row among good ones', { plc: [{ type: 'A', rate: 1 }, { type: 'B', rate: Number.POSITIVE_INFINITY }] }],
  ])('rejects %s', (_label, change) => {
    expect(sanitizeRates({ ...valid(), ...change })).toBeNull()
  })

  it('accepts 500 rows in a table and rejects 501', () => {
    const rows = (count: number) => Array.from({ length: count }, (_, index) => ({ type: `T${index}`, rate: index }))
    expect(sanitizeRates({ ...valid(), plc: rows(500) })).not.toBeNull()
    expect(sanitizeRates({ ...valid(), plc: rows(501) })).toBeNull()
  })
})

describe('RATES_SPEC (INV-6)', () => {
  it('starts with no rates', () => {
    expect(RATES_SPEC.empty).toEqual({ rates: null })
  })

  it.each([[null], [{}], [{ rates: 'x' }], [{ rates: { ...valid(), baseRate: -1 } }]])('reads %j as no rates', raw => {
    expect(RATES_SPEC.fromRemote(raw)).toEqual({ rates: null })
  })

  it('round-trips valid rates through toRemote/fromRemote', () => {
    const remote = RATES_SPEC.toRemote({ rates: valid() })
    expect(remote).toMatchObject({ version: 1, rates: valid() })
    expect(RATES_SPEC.fromRemote(remote)).toEqual({ rates: valid() })
  })
})
