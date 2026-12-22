import { describe, expect, it } from 'vitest'
import { DEFAULT_APPROVALS } from '../../functions/src/crm/approvalsLib'
import { DEFAULT_INVENTORY_CONTROLS } from '../../functions/src/crm/unitControlsLib'
import { DEFAULT_VILLA_TYPES, MAX_PLANS, MAX_SPECS, MAX_VILLA_TYPES } from '../../functions/src/crm/villaTypesLib'
import { CRM_SETTINGS_SPEC, DEFAULT_CRM_SETTINGS, sanitizeCrmSettings } from './crmSettings'

// Firestore stores JSON-like data; a save then a read must give the same settings back.
const roundTrip = (raw: unknown) => {
  const first = sanitizeCrmSettings(raw)
  const stored = JSON.parse(JSON.stringify(CRM_SETTINGS_SPEC.toRemote(first)))
  return { first, again: sanitizeCrmSettings(stored) }
}

describe('E1.1 empty doc behaves as before', () => {
  it('an empty doc equals the defaults for every key, old and new', () => {
    expect(sanitizeCrmSettings({})).toEqual(DEFAULT_CRM_SETTINGS)
  })

  it('adding the new keys does not change the older keys of a stored doc', () => {
    const stored = { validation: { phoneLength: 9, countryCode: '44' }, support: { email: 'a@b.com', phone: '1' } }
    const withGarbage = { ...stored, approvals: 'x', inventoryControls: 5, villaTypes: { a: 1 } }
    const { approvals: _a, inventoryControls: _i, villaTypes: _v, ...older } = sanitizeCrmSettings(withGarbage)
    const { approvals: _a2, inventoryControls: _i2, villaTypes: _v2, ...plain } = sanitizeCrmSettings(stored)
    expect(older).toEqual(plain)
  })

  it('two sanitised docs share no mutable default objects', () => {
    const one = sanitizeCrmSettings({})
    const two = sanitizeCrmSettings({})
    expect(one.approvals).not.toBe(two.approvals)
    expect(one.approvals.chains.discount).not.toBe(DEFAULT_APPROVALS.chains.discount)
    expect(one.inventoryControls.blockRoles).not.toBe(DEFAULT_INVENTORY_CONTROLS.blockRoles)
    expect(one.villaTypes).not.toBe(DEFAULT_VILLA_TYPES)
  })
})

describe('E1.1 approvals given garbage', () => {
  it('drops bad bands and approvers, keeps good ones sorted, falls back per type', () => {
    const settings = sanitizeCrmSettings({
      approvals: {
        chains: {
          discount: [
            { upTo: null, steps: [{ kind: 'role', role: ' Admin ' }] },
            { upTo: 100000, steps: [{ kind: 'person', email: ' Boss@X.COM ' }, { kind: 'person', email: '' }, { kind: 'robot' }, 'manager', null] },
            { upTo: -1, steps: [{ kind: 'role', role: 'manager' }] },
            { upTo: '5000', steps: [{ kind: 'role', role: 'manager' }] },
            { upTo: 10, steps: [] },
            { upTo: 20 },
            'band',
          ],
          'restriction-lift': 'admin',
          'owner-transfer': [],
          unknownType: [{ upTo: null, steps: [{ kind: 'role', role: 'admin' }] }],
        },
        discountLimits: { Executive: 1000, manager: -5, accounts: '100', admin: null, ['__proto__']: 1 },
        selfApprove: 'yes',
        adminOverride: 0,
      },
    }).approvals
    expect(settings.chains.discount).toEqual([
      { upTo: 100000, steps: [{ kind: 'person', email: 'boss@x.com' }] },
      { upTo: null, steps: [{ kind: 'role', role: 'admin' }] },
    ])
    expect(settings.chains['restriction-lift']).toEqual(DEFAULT_APPROVALS.chains['restriction-lift'])
    expect(settings.chains['owner-transfer']).toEqual(DEFAULT_APPROVALS.chains['owner-transfer'])
    expect(Object.keys(settings.chains).sort()).toEqual(['commission-payout', 'discount', 'meta-budget', 'mkt-reallocation', 'over-budget', 'owner-transfer', 'partner', 'receipt-cancel', 'refund', 'restriction-lift', 'vendor-payment'])
    expect(settings.discountLimits).toEqual({ ...DEFAULT_APPROVALS.discountLimits, executive: 1000, admin: null })
    expect(Object.prototype.hasOwnProperty.call(settings.discountLimits, '__proto__')).toBe(false)
    expect(settings.selfApprove).toBe(false)
    expect(settings.adminOverride).toBe(true)
  })

  it('boundary: upTo 0 is a valid band', () => {
    const chains = sanitizeCrmSettings({ approvals: { chains: { discount: [{ upTo: 0, steps: [{ kind: 'role', role: 'manager' }] }] } } }).approvals.chains
    expect(chains.discount).toEqual([{ upTo: 0, steps: [{ kind: 'role', role: 'manager' }] }])
  })

  it('round-trips the sanitised values', () => {
    const { first, again } = roundTrip({ approvals: { chains: { discount: [{ upTo: 5, steps: [{ kind: 'role', role: 'x' }] }, { upTo: null, steps: [{ kind: 'person', email: 'a@b.c' }] }] }, discountLimits: { admin: null, executive: 0 }, selfApprove: true, adminOverride: false } })
    expect(again.approvals).toEqual(first.approvals)
    expect(first.approvals).toMatchObject({ selfApprove: true, adminOverride: false })
  })
})

describe('E1.1 inventoryControls given garbage', () => {
  it('clamps numbers to their range and falls back on non-numbers', () => {
    const controls = sanitizeCrmSettings({ inventoryControls: { blockHours: -5, extendHours: 1e9, maxExtensions: 21, velocityPerMonth: '9', mapTrack: 'nope', blockRoles: 'admin' } }).inventoryControls
    expect(controls).toEqual({ ...DEFAULT_INVENTORY_CONTROLS, blockHours: 1, extendHours: 24 * 90, maxExtensions: 20 })
  })

  it('NaN and Infinity fall back to the defaults', () => {
    const controls = sanitizeCrmSettings({ inventoryControls: { blockHours: Number.NaN, extendHours: Number.POSITIVE_INFINITY } }).inventoryControls
    expect(controls.blockHours).toBe(DEFAULT_INVENTORY_CONTROLS.blockHours)
    expect(controls.extendHours).toBe(DEFAULT_INVENTORY_CONTROLS.extendHours)
  })

  it('boundaries on both sides of each limit', () => {
    const at = (blockHours: number, maxExtensions: number) => sanitizeCrmSettings({ inventoryControls: { blockHours, maxExtensions } }).inventoryControls
    expect(at(1, 0)).toMatchObject({ blockHours: 1, maxExtensions: 0 })
    expect(at(0, -1)).toMatchObject({ blockHours: 1, maxExtensions: 0 })
    expect(at(24 * 90, 20)).toMatchObject({ blockHours: 24 * 90, maxExtensions: 20 })
    expect(at(24 * 90 + 1, 21)).toMatchObject({ blockHours: 24 * 90, maxExtensions: 20 })
    expect(at(2.6, 1.4)).toMatchObject({ blockHours: 3, maxExtensions: 1 })
  })

  it('block roles: non-strings, blanks and repeats are dropped; an empty list stays empty; a valid track is kept', () => {
    expect(sanitizeCrmSettings({ inventoryControls: { blockRoles: [1, ' ', ' manager ', 'manager', null], mapTrack: 'construction' } }).inventoryControls).toMatchObject({ blockRoles: ['manager'], mapTrack: 'construction' })
    expect(sanitizeCrmSettings({ inventoryControls: { blockRoles: [] } }).inventoryControls.blockRoles).toEqual([])
  })

  it('round-trips the sanitised values', () => {
    const { first, again } = roundTrip({ inventoryControls: { blockHours: 72, extendHours: 12, maxExtensions: 3, blockRoles: ['admin'], velocityPerMonth: 0, mapTrack: 'registration' } })
    expect(first.inventoryControls).toEqual({ blockHours: 72, extendHours: 12, maxExtensions: 3, blockRoles: ['admin'], velocityPerMonth: 0, mapTrack: 'registration' })
    expect(again.inventoryControls).toEqual(first.inventoryControls)
  })
})

describe('E1.1 villaTypes given garbage', () => {
  const type = (extra: Record<string, unknown> = {}) => ({ id: 'typeA', label: 'Type A', active: true, ...extra })

  it('a non-array value gives the default empty list', () => {
    for (const villaTypes of [null, 'x', 5, { typeA: type() }]) expect(sanitizeCrmSettings({ villaTypes }).villaTypes).toEqual([])
  })

  it('drops bad ids and repeats, keeps the first', () => {
    const types = sanitizeCrmSettings({ villaTypes: [type({ label: 'One' }), type({ label: 'Two' }), type({ id: '../x' }), type({ id: '' }), type({ id: 'a'.repeat(41) }), 'x', null] }).villaTypes
    expect(types.map(item => [item.id, item.label])).toEqual([['typeA', 'One']])
  })

  it('caps the number of types, plans and specs', () => {
    const many = Array.from({ length: MAX_VILLA_TYPES + 1 }, (_, index) => type({ id: `t${index}` }))
    expect(sanitizeCrmSettings({ villaTypes: many }).villaTypes).toHaveLength(MAX_VILLA_TYPES)
    const plans = Array.from({ length: MAX_PLANS + 1 }, (_, index) => ({ label: `P${index}`, path: `villa-types/typeA/p${index}.png` }))
    const specs = Array.from({ length: MAX_SPECS + 1 }, (_, index) => ({ label: `S${index}`, value: 'v' }))
    const [only] = sanitizeCrmSettings({ villaTypes: [type({ floorPlans: plans, specs })] }).villaTypes
    expect(only.floorPlans).toHaveLength(MAX_PLANS)
    expect(only.specs).toHaveLength(MAX_SPECS)
  })

  it('rejects floor-plan paths outside the type folder, with traversal, encoding, backslashes or subfolders', () => {
    const bad = ['villa-types/other/a.png', 'villa-types/typeA/../b/a.png', 'villa-types/typeA/%2e%2e.png', 'villa-types\\typeA\\a.png', 'villa-types/typeA/sub/a.png', 'villa-types/typeA/', 'C:\\plans\\a.png']
    const [only] = sanitizeCrmSettings({ villaTypes: [type({ floorPlans: [...bad.map(path => ({ label: 'x', path })), { label: 'Ground', path: 'villa-types/typeA/g.pdf' }] })] }).villaTypes
    expect(only.floorPlans).toEqual([{ label: 'Ground', path: 'villa-types/typeA/g.pdf', kind: 'pdf' }])
  })

  it('drops non-positive numbers and keeps HTML labels as plain text', () => {
    const [only] = sanitizeCrmSettings({ villaTypes: [type({ label: '<b>A</b>', bua: -1, carpet: '100', plotArea: 0, priceBasis: { baseRate: -5, constructionRate: 2000, buaOverride: Number.NaN } })] }).villaTypes
    expect(only).toMatchObject({ label: '<b>A</b>', bua: 0, carpet: 0, priceBasis: { constructionRate: 2000 } })
    expect(only).not.toHaveProperty('plotArea')
  })

  it('round-trips the sanitised values', () => {
    const { first, again } = roundTrip({ villaTypes: [type({ config: '4BHK', bua: 3200, carpet: 2800, plotArea: 2400, facing: 'East', specs: [{ label: 'Floors', value: 'G+2' }], floorPlans: [{ label: 'Ground', path: 'villa-types/typeA/g.png' }], priceBasis: { baseRate: 5000 } }), type({ id: 'typeB', active: false })] })
    expect(first.villaTypes).toHaveLength(2)
    expect(again.villaTypes).toEqual(first.villaTypes)
  })
})

describe('E1.1 whole-doc round trip', () => {
  it('sanitising is idempotent and a save keeps all three keys', () => {
    const { first, again } = roundTrip({ approvals: { selfApprove: true }, inventoryControls: { blockHours: 5 }, villaTypes: [{ id: 'x1', label: 'X' }] })
    expect(sanitizeCrmSettings(first)).toEqual(first)
    expect({ approvals: again.approvals, inventoryControls: again.inventoryControls, villaTypes: again.villaTypes }).toEqual({ approvals: first.approvals, inventoryControls: first.inventoryControls, villaTypes: first.villaTypes })
  })
})
