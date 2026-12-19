import { describe, expect, it } from 'vitest'
import { DEFAULT_VILLA_TYPES, MAX_PLANS, MAX_SPECS, MAX_VILLA_TYPES, sanitizeVillaTypes, typesFromFar, villaTypeDefaults, type VillaType } from './villaTypesLib'

const base = { id: 'abc', label: 'Type', config: '', bua: 2000, carpet: 1500, specs: [], floorPlans: [], priceBasis: {}, active: true }
const one = (extra: Record<string, unknown>) => sanitizeVillaTypes([{ ...base, ...extra }])[0]
const paths = (list: unknown[]) => one({ floorPlans: list.map(path => ({ label: 'P', path, kind: 'image' })) })?.floorPlans.map(plan => plan.path) ?? []

describe('D0.1 sanitizeVillaTypes: floor-plan paths stay under villa-types/<own id>/', () => {
  it('keeps a plain file under its own folder', () => {
    expect(paths(['villa-types/abc/ground.png'])).toEqual(['villa-types/abc/ground.png'])
  })
  it("rejects another type's folder and a prefix-sharing id (abc vs abcd)", () => {
    expect(paths(['villa-types/other/g.png', 'villa-types/abcd/g.png', 'villa-types/ab/g.png', 'villa-types/abc', 'villa-types/abc/'])).toEqual([])
  })
  it('rejects "..", "//" and backslashes', () => {
    expect(paths(['villa-types/abc/../other/g.png', 'villa-types/abc/..', 'villa-types/abc//g.png', 'villa-types/abc/x\\..\\y.png', 'villa-types\\abc\\g.png'])).toEqual([])
  })
  it('rejects absolute URLs, gs:// and leading-slash paths', () => {
    expect(paths(['https://evil.example/villa-types/abc/g.png', 'gs://bucket/villa-types/abc/g.png', '/villa-types/abc/g.png', 'C:\\villa-types\\abc\\g.png'])).toEqual([])
  })
  it('rejects URL-encoded traversal (%2e%2e, %2f)', () => {
    expect(paths(['villa-types/abc/%2e%2e/other/g.png', 'villa-types/abc/%2E%2E%2Fother%2Fg.png'])).toEqual([])
  })
  it('rejects non-string paths and plan rows that are not objects', () => {
    const type = one({ floorPlans: [{ label: 'A', path: 42 }, { label: 'B', path: null }, { label: 'C' }, null, 'villa-types/abc/g.png', ['x']] })
    expect(type.floorPlans).toEqual([])
  })
  it('path length: 300 kept, 301 dropped', () => {
    const prefix = 'villa-types/abc/'
    const at = prefix + 'a'.repeat(300 - prefix.length - 4) + '.png'
    const over = prefix + 'a'.repeat(301 - prefix.length - 4) + '.png'
    expect(at.length).toBe(300)
    expect(paths([at, over])).toEqual([at])
  })
  it('trims surrounding whitespace on a path before checking it', () => {
    expect(paths(['  villa-types/abc/g.png  '])).toEqual(['villa-types/abc/g.png'])
  })
  it(`caps plans at MAX_PLANS (${MAX_PLANS})`, () => {
    expect(paths(Array.from({ length: MAX_PLANS + 5 }, (_, i) => `villa-types/abc/${i}.png`))).toHaveLength(MAX_PLANS)
  })
})

describe('D0.1 floor-plan kind and label', () => {
  const kind = (path: string, k?: unknown) => one({ floorPlans: [{ label: 'P', path, kind: k }] }).floorPlans[0]?.kind
  it('infers pdf from extension, case-insensitive', () => {
    expect(kind('villa-types/abc/a.PDF')).toBe('pdf')
    expect(kind('villa-types/abc/a.pdf')).toBe('pdf')
  })
  it('defaults to image for other / unknown kinds', () => {
    expect(kind('villa-types/abc/a.png')).toBe('image')
    expect(kind('villa-types/abc/a.png', 'video')).toBe('image')
  })
  it('explicit kind wins over the extension', () => {
    expect(kind('villa-types/abc/a.pdf', 'image')).toBe('image')
    expect(kind('villa-types/abc/a.png', 'pdf')).toBe('pdf')
  })
  it('a pdf with a query suffix is not treated as pdf by extension (documents behaviour)', () => {
    expect(kind('villa-types/abc/a.pdf?x=1')).toBe('image')
  })
  it('blank plan label falls back to "Plan"', () => {
    expect(one({ floorPlans: [{ label: '   ', path: 'villa-types/abc/a.png' }] }).floorPlans[0].label).toBe('Plan')
  })
})

describe('D0.1 ids, duplicates, caps', () => {
  it('non-array input returns DEFAULT_VILLA_TYPES (empty)', () => {
    for (const raw of [undefined, null, {}, 'x', 5]) expect(sanitizeVillaTypes(raw)).toEqual([])
    expect(DEFAULT_VILLA_TYPES).toEqual([])
  })
  it('rejects bad ids', () => {
    for (const id of ['', ' ', '-a', '_a', 'a b', 'a/b', 'a.b', '..', 'a\\b', 5, null]) expect(sanitizeVillaTypes([{ ...base, id }])).toEqual([])
  })
  it('id length: 40 chars accepted', () => {
    expect(sanitizeVillaTypes([{ ...base, id: 'a'.repeat(40) }])[0].id).toBe('a'.repeat(40))
  })
  it('id length: 41 chars is rejected, not silently truncated', () => {
    expect(sanitizeVillaTypes([{ ...base, id: 'a'.repeat(41) }])).toEqual([])
  })
  it('drops duplicate ids, first wins', () => {
    const list = sanitizeVillaTypes([{ ...base, label: 'First' }, { ...base, label: 'Second' }])
    expect(list.map(t => t.label)).toEqual(['First'])
  })
  it(`caps at ${MAX_VILLA_TYPES}; invalid rows do not count toward the cap`, () => {
    const raw = [null, { id: '' }, ...Array.from({ length: 60 }, (_, i) => ({ ...base, id: `t${i}` }))]
    const list = sanitizeVillaTypes(raw)
    expect(list).toHaveLength(MAX_VILLA_TYPES)
    expect(list[0].id).toBe('t0')
    expect(sanitizeVillaTypes(Array.from({ length: 49 }, (_, i) => ({ ...base, id: `t${i}` })))).toHaveLength(49)
  })
  it('keeps inactive types with active=false; missing active means true', () => {
    expect(one({ active: false }).active).toBe(false)
    const { active: _drop, ...noActive } = base
    expect(sanitizeVillaTypes([noActive])[0].active).toBe(true)
  })
  it('missing label falls back to the id', () => {
    expect(one({ label: undefined }).label).toBe('abc')
    expect(one({ label: '  ' }).label).toBe('abc')
  })
})

describe('D0.1 numbers and specs', () => {
  it('non-positive / NaN / Infinity / string numbers become 0 or are omitted', () => {
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, '2000', null]) {
      const type = one({ bua: bad, carpet: bad, plotArea: bad, priceBasis: { buaOverride: bad, baseRate: bad, constructionRate: bad } })
      expect(type.bua).toBe(0)
      expect(type.carpet).toBe(0)
      expect(type.plotArea).toBeUndefined()
      expect(type.priceBasis).toEqual({})
    }
  })
  it('keeps small positive values', () => {
    const type = one({ bua: 0.5, priceBasis: { baseRate: 1 } })
    expect(type.bua).toBe(0.5)
    expect(type.priceBasis).toEqual({ baseRate: 1 })
  })
  it('drops specs with a blank label and caps at MAX_SPECS', () => {
    const type = one({ specs: [{ label: ' ', value: 'x' }, { value: 'y' }, null, { label: 'Floor', value: 5 }, ...Array.from({ length: 70 }, (_, i) => ({ label: `s${i}`, value: 'v' }))] })
    expect(type.specs[0]).toEqual({ label: 'Floor', value: '' })
    expect(type.specs).toHaveLength(MAX_SPECS)
  })
})

describe('D0.1 villaTypeDefaults', () => {
  const t = (extra: Record<string, unknown>) => one(extra) as VillaType
  it('null/undefined type gives {}', () => {
    expect(villaTypeDefaults(null)).toEqual({})
    expect(villaTypeDefaults(undefined)).toEqual({})
  })
  it('buaOverride wins over bua', () => {
    expect(villaTypeDefaults(t({ bua: 2000, priceBasis: { buaOverride: 2100 } })).buaOverride).toBe(2100)
  })
  it('falls back to bua; omits bua when 0', () => {
    expect(villaTypeDefaults(t({ bua: 2000 })).buaOverride).toBe(2000)
    expect(villaTypeDefaults(t({ bua: 0 }))).not.toHaveProperty('buaOverride')
  })
  it('never invents baseRate / constructionRate', () => {
    const out = villaTypeDefaults(t({ bua: 2000 }))
    expect(out).not.toHaveProperty('baseRate')
    expect(out).not.toHaveProperty('constructionRate')
  })
  it('passes rate overrides, plotArea, facing, dimension through', () => {
    expect(villaTypeDefaults(t({ plotArea: 2400, facing: 'East', dimension: '40x60', priceBasis: { baseRate: 5000, constructionRate: 2500 } })))
      .toEqual({ plotArea: 2400, facing: 'East', dimension: '40x60', buaOverride: 2000, baseRate: 5000, constructionRate: 2500 })
  })
  it('an unsanitized zero buaOverride does not beat a real bua', () => {
    const raw = { ...base, priceBasis: { buaOverride: 0 } } as VillaType
    expect(villaTypeDefaults(raw).buaOverride).toBe(2000)
  })
})

describe('D0.1 typesFromFar', () => {
  it('empty / missing far gives []', () => {
    expect(typesFromFar(null)).toEqual([])
    expect(typesFromFar(undefined)).toEqual([])
    expect(typesFromFar({})).toEqual([])
    expect(typesFromFar({ far: [] })).toEqual([])
  })
  it('one draft per FAR row with plotArea from matching size', () => {
    const list = typesFromFar({ far: [{ dimension: '40x60', facing: 'East', bua: 2000 }, { dimension: '30x50', facing: 'West', bua: 1500 }], sizes: [{ dimension: '40x60', plotArea: 2400 }] })
    expect(list).toHaveLength(2)
    expect(list[0]).toMatchObject({ id: '40x60-East', label: '40x60 East', bua: 2000, plotArea: 2400, active: true, floorPlans: [], priceBasis: {} })
    expect(list[1].plotArea).toBeUndefined()
  })
  it('duplicate dimension+facing rows get unique ids, none lost', () => {
    const row = { dimension: '40x60', facing: 'East', bua: 2000 }
    const list = typesFromFar({ far: [row, row, row, { dimension: '40x60', facing: 'East-2', bua: 1 }] })
    expect(list).toHaveLength(4)
    expect(new Set(list.map(t => t.id)).size).toBe(4)
  })
  it('special characters slug to a valid id; all-symbol rows get "type"', () => {
    const list = typesFromFar({ far: [{ dimension: '40\' × 60"', facing: 'N/E', bua: 1 }, { dimension: '@@', facing: '!!', bua: 1 }] })
    expect(list.map(t => t.id)).toEqual(['40-60-N-E', 'type'])
  })
  it('very long dimension still yields valid, unique ids', () => {
    const d = 'x'.repeat(80)
    const list = typesFromFar({ far: [{ dimension: d, facing: 'E', bua: 1 }, { dimension: d, facing: 'E', bua: 1 }] })
    expect(list).toHaveLength(2)
    for (const t of list) expect(t.id.length).toBeLessThanOrEqual(40)
  })
  it('more than 50 FAR rows are capped at 50', () => {
    expect(typesFromFar({ far: Array.from({ length: 55 }, (_, i) => ({ dimension: `d${i}`, facing: 'E', bua: 1 })) })).toHaveLength(MAX_VILLA_TYPES)
  })
  it('garbage rows (null, missing fields) do not throw and do not produce "undefined" labels', () => {
    const far = [null, { bua: 1 }, { dimension: '40x60', facing: 'East', bua: 2000 }] as unknown as { dimension: string; facing: string; bua: number }[]
    const list = typesFromFar({ far })
    expect(list.some(t => t.label.includes('undefined'))).toBe(false)
    expect(list.map(t => t.id)).toContain('40x60-East')
  })
  it('non-array far does not throw', () => {
    expect(() => typesFromFar({ far: {} as unknown as [] })).not.toThrow()
  })
})
