import { describe, expect, it } from 'vitest'
import { DEFAULT_VILLA_TYPES, sanitizeVillaTypes, typesFromFar, villaTypeDefaults } from './villaTypesLib'

const base = { id: 'v3', label: '3BHK', config: '3 BHK', bua: 2000, carpet: 1500, specs: [], floorPlans: [], priceBasis: {}, active: true }

describe('sanitizeVillaTypes', () => {
  it('defaults to none and ignores junk', () => {
    expect(DEFAULT_VILLA_TYPES).toEqual([])
    expect(sanitizeVillaTypes(undefined)).toEqual([])
    expect(sanitizeVillaTypes([null, 5, { label: 'no id' }])).toEqual([])
  })
  it('keeps only plan paths under villa-types/<id>/ without ..', () => {
    const [type] = sanitizeVillaTypes([{ ...base, floorPlans: [
      { label: 'Ground', path: 'villa-types/v3/g.png', kind: 'image' },
      { label: 'Evil', path: 'villa-types/v3/../x.png', kind: 'image' },
      { label: 'Other', path: 'villa-types/v4/g.png', kind: 'image' },
      { label: 'Root', path: 'other/v3/g.png', kind: 'image' },
      { label: 'Brochure', path: 'villa-types/v3/b.pdf', kind: 'bogus' },
    ] }])
    expect(type.floorPlans).toEqual([{ label: 'Ground', path: 'villa-types/v3/g.png', kind: 'image' }, { label: 'Brochure', path: 'villa-types/v3/b.pdf', kind: 'pdf' }])
  })
  it('caps at 50, drops duplicate ids and bad numbers', () => {
    const many = Array.from({ length: 60 }, (_, i) => ({ ...base, id: `t${i}` }))
    expect(sanitizeVillaTypes(many)).toHaveLength(50)
    expect(sanitizeVillaTypes([base, base])).toHaveLength(1)
    expect(sanitizeVillaTypes([{ ...base, bua: -5, carpet: 'x', priceBasis: { baseRate: 0, constructionRate: 2500 } }])[0]).toMatchObject({ bua: 0, carpet: 0, priceBasis: { constructionRate: 2500 } })
  })
})

describe('villaTypeDefaults', () => {
  it('is empty without a type and prefers the price-basis BUA', () => {
    expect(villaTypeDefaults(null)).toEqual({})
    const [type] = sanitizeVillaTypes([{ ...base, plotArea: 1200, dimension: '30x40', facing: 'East', priceBasis: { buaOverride: 2100, baseRate: 5000 } }])
    expect(villaTypeDefaults(type)).toEqual({ plotArea: 1200, dimension: '30x40', facing: 'East', buaOverride: 2100, baseRate: 5000 })
    expect(villaTypeDefaults(sanitizeVillaTypes([base])[0])).toEqual({ buaOverride: 2000 })
  })
})

describe('typesFromFar', () => {
  it('drafts one type per FAR row with unique ids', () => {
    const types = typesFromFar({ far: [{ dimension: '30x40', facing: 'East', bua: 2000 }, { dimension: '30x40', facing: 'East', bua: 2100 }, { dimension: '40x60', facing: 'North', bua: 3000 }], sizes: [{ dimension: '30x40', plotArea: 1200 }] })
    expect(types.map(t => t.id)).toEqual(['30x40-East', '30x40-East-2', '40x60-North'])
    expect(types[0]).toMatchObject({ bua: 2000, plotArea: 1200, dimension: '30x40', facing: 'East', active: true })
    expect(typesFromFar(null)).toEqual([])
  })
})
