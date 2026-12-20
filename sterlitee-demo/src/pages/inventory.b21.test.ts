// B2.1 edge cases: role matrix on the villa card, callable/server action parity, countdown, map colours, filters, heading, grid price parity, ledger unsubscribe, escaping.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Unit } from '../data'

// SSR has no clicks or effects, so React's useState/useEffect are wrapped: 'pass' forwards to React and can force initial
// values (view, tab, filters); 'manual' lets a hook run as a plain function and records its effects.
const hooks = vi.hoisted(() => ({
  mode: 'pass' as 'pass' | 'manual',
  byInit: new Map<unknown, unknown>(),
  afterTab: [] as unknown[],
  sinceTab: -1,
  effects: [] as (() => unknown)[],
}))
vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>()
  const useState = (init: unknown) => {
    if (hooks.mode === 'manual') return [typeof init === 'function' ? (init as () => unknown)() : init, () => undefined]
    // Inventory declares tab, then owner, type and tag filters; afterTab forces those three.
    if (init === 'villas') hooks.sinceTab = 0
    else if (hooks.sinceTab >= 0) hooks.sinceTab += 1
    const forcedFilter = hooks.sinceTab >= 1 && hooks.sinceTab <= hooks.afterTab.length ? hooks.afterTab[hooks.sinceTab - 1] : undefined
    const value = forcedFilter !== undefined ? forcedFilter : hooks.byInit.has(init) ? hooks.byInit.get(init) : init
    return actual.useState(value as never)
  }
  const useEffect = (effect: () => unknown, deps?: unknown[]) => (hooks.mode === 'manual' ? void hooks.effects.push(effect) : actual.useEffect(effect as never, deps))
  return { ...actual, default: { ...actual, useState, useEffect }, useState, useEffect }
})

vi.mock('../firebase', () => ({ storage: {}, db: {}, auth: { currentUser: { email: 'me@x.com' } }, functions: {} }))
vi.mock('firebase/storage', () => ({ getDownloadURL: vi.fn(), ref: vi.fn() }))
const callable = vi.hoisted(() => ({ calls: [] as { name: string; data: Record<string, unknown> }[] }))
vi.mock('firebase/functions', async importOriginal => ({
  ...(await importOriginal<object>()),
  httpsCallable: (_functions: unknown, name: string) => async (data: Record<string, unknown>) => {
    callable.calls.push({ name, data })
    return { data: { id: 'ap1', status: 'pending' } }
  },
}))
const store = vi.hoisted(() => ({ unsubscribe: (() => undefined) as () => void, onSnapshot: undefined as unknown as ReturnType<typeof import('vitest').vi.fn> }))
vi.mock('firebase/firestore', async importOriginal => {
  const { vi: v } = await import('vitest')
  store.unsubscribe = v.fn()
  store.onSnapshot = v.fn(() => store.unsubscribe)
  return { ...(await importOriginal<object>()), collection: v.fn(() => 'unit_events'), query: v.fn(() => 'q'), orderBy: v.fn(), limit: v.fn(), onSnapshot: store.onSnapshot }
})

const { Inventory } = await import('./Inventory')
const { VillaControls, timeLeft } = await import('./inventory/VillaControls')
const { useUnitEvents } = await import('./inventory/useUnitEvents')
const { restrictUnit, allocateUnit, blockUnit, extendBlock, releaseBlock } = await import('../crm/unitControlsClient')
const { submitApproval } = await import('../crm/approvalsClient')
const { DEFAULT_CRM_SETTINGS, CrmSettingsContext } = await import('../crm/crmSettings')
const { sanitizeLists } = await import('../../functions/src/crm/listsLib')
const { APPROVAL_TYPES } = await import('../../functions/src/crm/approvalsLib')
const { priceVilla } = await import('../crm/pricing')
const { unitPricingInput } = await import('../crm/unitPricing')
const { villaTypeDefaults } = await import('../../functions/src/crm/villaTypesLib')
const { inr } = await import('../data/util')
type Rates = import('../crm/pricing').Rates
type VillaType = import('../../functions/src/crm/villaTypesLib').VillaType
type CrmSettings = import('../crm/crmSettings').CrmSettings

const RATES = { baseRate: 10000, constructionRate: 4000, clubhouse: 300000, infraRate: 400, bescomRate: 150, gstConstruction: 0.05, gstAdditional: 0.18, legal: 50000, maintenanceRate: 4, maintenanceMonths: 24, corpusRate: 40, gstMaintenance: 0.18, fallbackFactor: 2, far: [{ dimension: '30 X 50', facing: 'East', bua: 3000 }], sizes: [{ dimension: '30 X 50', plotArea: 1500 }], plc: [],
  premiums: [{ id: 'corner', label: 'Corner', basis: 'fixed', amount: 200000, taxable: true }, { id: 'park', label: 'Park facing', basis: 'plot-sqft', amount: 150, taxable: false }],
  charges: [{ id: 'gen', label: 'Generator', basis: 'bua-sqft', amount: 80, taxable: true }] } as Rates
const unit = (no: string, extra: Record<string, unknown> = {}) => ({ id: `V-${no}`, project: 'Proj X', tower: '', floor: 0, unitNo: no, config: 'Villa', carpet: 0, sba: 0, facing: 'East', price: 0, rate: 0, status: 'Available', rera: '', plotArea: 1500, buaOverride: 0, ...extra }) as unknown as Unit
const settings = (patch: Partial<CrmSettings> = {}): CrmSettings => ({ ...DEFAULT_CRM_SETTINGS, ...patch })
const page = (units: Unit[], options: { crm?: CrmSettings; rates?: Rates | null; actions?: Record<string, unknown> } = {}) =>
  renderToStaticMarkup(createElement(CrmSettingsContext.Provider, { value: options.crm ?? settings() },
    createElement(Inventory, { units, rates: options.rates === undefined ? RATES : options.rates, onOpen: () => undefined, actions: options.actions })))
const lists = sanitizeLists({})
const card = (target: Unit, role: string, userEmail = 'me@x.com') => renderToStaticMarkup(createElement(VillaControls, {
  unit: target, userEmail, role, tags: lists.unitTags, tracks: [], restrictionTypes: lists.restrictionTypes, ownerParties: lists.ownerParties, type: undefined,
}))
// The Button component wraps its label in a span, so the label may sit inside <span class="ds-btn-label">.
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>(?:<span class="ds-btn-label">)?([^<]*)/g)].map(match => match[1]).filter(label => label !== 'Floor plan')
const HOUR = 3600000
const block = (by: string, until: unknown) => ({ status: 'Hold', block: { by, byName: by, at: 0, until, extensions: 0 } })
const RESTRICTED = { restriction: { typeId: 'Lien', reason: 'Bank charge', by: 'admin@x.com', at: 0 } }

beforeEach(() => {
  hooks.mode = 'pass'
  hooks.byInit = new Map()
  hooks.afterTab = []
  hooks.sinceTab = -1
  hooks.effects = []
  callable.calls = []
})

describe('villa card buttons by role (AC: Block/Extend/Release; admin-only Restrict and Set owner)', () => {
  const cases: { name: string; extra: Record<string, unknown>; executive: string[]; admin: string[] }[] = [
    { name: 'free villa', extra: {}, executive: ['Block'], admin: ['Block', 'Restrict', 'Set owner'] },
    { name: 'my own block', extra: block('me@x.com', Date.now() + 5 * HOUR), executive: ['Extend', 'Release'], admin: ['Extend', 'Release', 'Restrict', 'Set owner'] },
    { name: "someone else's block", extra: block('other@x.com', Date.now() + 5 * HOUR), executive: [], admin: ['Extend', 'Release', 'Restrict', 'Set owner'] },
    { name: 'expired block', extra: block('other@x.com', Date.now() - 1000), executive: ['Block'], admin: ['Block', 'Restrict', 'Set owner'] },
    { name: 'restricted villa', extra: RESTRICTED, executive: ['Request lift'], admin: ['Request lift', 'Set owner'] },
  ]
  for (const item of cases) {
    it(`executive, ${item.name}`, () => expect(buttons(card(unit('1', item.extra), 'executive'))).toEqual(item.executive))
    it(`admin, ${item.name}`, () => expect(buttons(card(unit('1', item.extra), 'admin'))).toEqual(item.admin))
  }
  it('an expired block shows no holder and no countdown', () => {
    const html = card(unit('1', block('other@x.com', Date.now() - 1000)), 'executive')
    expect(html).not.toContain('Blocked by')
  })
  it('matches the block holder regardless of case and surrounding spaces', () => {
    expect(buttons(card(unit('1', block('ME@X.com', Date.now() + HOUR)), 'executive', ' me@x.COM '))).toEqual(['Extend', 'Release'])
    expect(buttons(card(unit('1', block(' me@x.com ', Date.now() + HOUR)), 'executive', 'Me@X.Com'))).toEqual(['Extend', 'Release'])
  })
  it('a signed-out viewer never owns a block with a blank holder', () => {
    expect(buttons(card(unit('1', block('', Date.now() + HOUR)), 'executive', ''))).toEqual([])
  })
  it('an owned villa offers Request owner change to everyone and Set owner to no one', () => {
    const owned = unit('1', { ownerParty: 'Landowner' })
    expect(buttons(card(owned, 'executive'))).toEqual(['Block', 'Request owner change'])
    expect(buttons(card(owned, 'admin'))).toEqual(['Block', 'Request owner change', 'Restrict'])
  })
  it('role names are exact: "Admin" and "" are not admin', () => {
    expect(buttons(card(unit('1'), 'Admin'))).toEqual(['Block'])
    expect(buttons(card(unit('1'), ''))).toEqual(['Block'])
  })
  it('the page passes actions.role through to each card', () => {
    expect(page([unit('1')], { actions: { role: 'admin' } })).toContain('>Restrict<')
    expect(page([unit('1')])).not.toContain('>Restrict<')
  })
})

describe('client callables match the server unitControl actions', () => {
  const serverSource = readFileSync(fileURLToPath(new URL('../../functions/src/unitControls.ts', import.meta.url)), 'utf8')
  const serverActions = new Set([...serverSource.matchAll(/action === '([a-z-]+)'/g)].map(match => match[1]))
  it('every client action is handled by the server', async () => {
    await blockUnit('V-1'); await extendBlock('V-1'); await releaseBlock('V-1')
    await restrictUnit('V-1', 'Lien', 'Bank'); await allocateUnit('V-1', 'Landowner', 40)
    expect(callable.calls.every(call => call.name === 'unitControl')).toBe(true)
    const sent = callable.calls.map(call => call.data.action as string)
    expect(sent).toEqual(['block', 'extend', 'release', 'restrict', 'allocate'])
    for (const action of sent) expect(serverActions.has(action)).toBe(true)
  })
  it('restrict sends typeId and reason under the names the server reads', async () => {
    await restrictUnit('V-1', 'Lien', 'Bank')
    expect(callable.calls[0].data).toEqual({ action: 'restrict', unitId: 'V-1', typeId: 'Lien', reason: 'Bank' })
    expect(serverSource).toContain('data.typeId')
    expect(serverSource).toContain('data.reason')
  })
  it('allocate omits the share when none is given and sends ownerParty/ownerSharePct otherwise', async () => {
    await allocateUnit('V-1', 'Developer')
    await allocateUnit('V-1', 'Landowner', 0)
    expect(callable.calls[0].data).toEqual({ action: 'allocate', unitId: 'V-1', ownerParty: 'Developer' })
    expect(callable.calls[1].data).toEqual({ action: 'allocate', unitId: 'V-1', ownerParty: 'Landowner', ownerSharePct: 0 })
    expect(serverSource).toContain('data.ownerParty')
    expect(serverSource).toContain('data.ownerSharePct')
  })
})

describe('Request lift and Request owner change create approvals', () => {
  it('both approval types are accepted by the server', () => {
    expect(APPROVAL_TYPES).toContain('restriction-lift')
    expect(APPROVAL_TYPES).toContain('owner-transfer')
  })
  it('submitApproval sends the type and villa id to crmApprovalSubmit', async () => {
    await submitApproval('restriction-lift', 'V-1', 0, 'cleared')
    await submitApproval('owner-transfer', 'V-1', 0, '')
    expect(callable.calls).toEqual([
      { name: 'crmApprovalSubmit', data: { type: 'restriction-lift', subjectId: 'V-1', amount: 0, note: 'cleared' } },
      { name: 'crmApprovalSubmit', data: { type: 'owner-transfer', subjectId: 'V-1', amount: 0 } },
    ])
  })
})

describe('countdown text', () => {
  const now = 1_000_000_000_000
  it('under a minute still shows time left (the block has not ended)', () => {
    expect(timeLeft(now + 59_000, now)).not.toBe('')
    expect(timeLeft(now + 1, now)).not.toBe('')
  })
  it('exactly 0 and already passed are empty', () => {
    expect(timeLeft(now, now)).toBe('')
    expect(timeLeft(now - 1, now)).toBe('')
    expect(timeLeft(now - 3 * HOUR, now)).toBe('')
  })
  it('one minute boundary', () => {
    expect(timeLeft(now + 60_000, now)).toBe('1m')
    expect(timeLeft(now + 59 * 60_000, now)).toBe('59m')
    expect(timeLeft(now + 60 * 60_000, now)).toBe('1h 0m')
  })
  it('24 h boundary and beyond', () => {
    expect(timeLeft(now + 24 * HOUR - 60_000, now)).toBe('23h 59m')
    expect(timeLeft(now + 24 * HOUR, now)).toBe('1d 0h')
    expect(timeLeft(now + 49 * HOUR + 30 * 60_000, now)).toBe('2d 1h')
  })
  it('a garbage until gives empty text, never NaN or Infinity', () => {
    for (const until of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 'soon' as unknown as number, undefined as unknown as number, null as unknown as number]) {
      const text = timeLeft(until, now)
      expect(text, String(until)).not.toMatch(/NaN|Infinity/)
    }
  })
  it('the card never prints NaN for a garbage until', () => {
    for (const until of ['soon', null, {}, Number.NaN, '9999999999999']) {
      const html = card(unit('1', block('me@x.com', until)), 'executive')
      expect(html, String(until)).not.toMatch(/NaN|Infinity|undefined/)
    }
  })
  it('a numeric-string until in the future is treated as a live block on the card', () => {
    const html = card(unit('1', block('other@x.com', String(Date.now() + 2 * HOUR))), 'executive')
    expect(html).toContain('Blocked by other@x.com')
  })
})

describe('site map coloured by the chosen track (AC: map by admin track)', () => {
  const mapPage = (units: Unit[], crm: CrmSettings) => {
    hooks.byInit.set('grid', 'map')
    return page(units, { crm })
  }
  const fills = (html: string) => [...html.matchAll(/<rect[^>]*fill="([^"]+)"/g)].map(match => match[1])
  const controls = (mapTrack: string) => ({ ...DEFAULT_CRM_SETTINGS.inventoryControls, mapTrack }) as CrmSettings['inventoryControls']
  it('agreement track colours each villa by its agreement status', () => {
    const html = mapPage([unit('1', { agreementStatus: 'Signed', status: 'Booked' }), unit('2', { agreementStatus: 'Drafted' })], settings({ inventoryControls: controls('agreement') }))
    expect(fills(html)).toEqual(['#2e9f5b', '#d9a21b'])
  })
  it('construction and registration tracks read their own fields', () => {
    expect(fills(mapPage([unit('1', { constructionStatus: 'In progress', agreementStatus: 'Signed' })], settings({ inventoryControls: controls('construction') })))).toEqual(['#f97316'])
    expect(fills(mapPage([unit('1', { registrationStatus: 'Registered' })], settings({ inventoryControls: controls('registration') })))).toEqual(['#2e9f5b'])
  })
  it('sales and an unknown mapTrack fall back to unit status colours', () => {
    const units = [unit('1', { status: 'Booked', agreementStatus: 'Signed' })]
    expect(fills(mapPage(units, settings({ inventoryControls: controls('sales') })))).toEqual(['#d9534f'])
    expect(fills(mapPage(units, settings({ inventoryControls: controls('bogus') })))).toEqual(['#d9534f'])
    expect(fills(mapPage(units, settings({ inventoryControls: controls('') })))).toEqual(['#d9534f'])
  })
  it('a track value with no colour, an unlisted value, and a missing field use the neutral fallback', () => {
    const agreementStatuses = [{ id: 'Signed', label: 'Signed', active: true }, { id: 'Drafted', label: 'Drafted', active: true, color: 'not-a-colour' }]
    const crm = settings({ inventoryControls: controls('agreement'), lists: { ...DEFAULT_CRM_SETTINGS.lists, agreementStatuses } })
    const html = mapPage([unit('1', { agreementStatus: 'Signed' }), unit('2', { agreementStatus: 'Drafted' }), unit('3', { agreementStatus: 'Gone' }), unit('4')], crm)
    expect(fills(html)).toEqual(['#9aa3af', '#9aa3af', '#9aa3af', '#9aa3af'])
  })
  it('an empty track list still renders a map without throwing', () => {
    const crm = settings({ inventoryControls: controls('agreement'), lists: { ...DEFAULT_CRM_SETTINGS.lists, agreementStatuses: [] } })
    expect(fills(mapPage([unit('1', { agreementStatus: 'Signed' })], crm))).toEqual(['#9aa3af'])
  })
})

describe('owner, type and tag filters on the grid', () => {
  const ACTIVE_TYPE: VillaType = { id: 'T1', label: 'Type One', config: 'Villa', bua: 3200, carpet: 0, specs: [], floorPlans: [], priceBasis: {}, active: true }
  const OLD_TYPE: VillaType = { ...ACTIVE_TYPE, id: 'T0', label: 'Old Type', active: false }
  const tags = [{ id: 'corner', label: 'Corner', active: true }, { id: 'retired', label: 'Retired', active: false }]
  const rich = settings({ villaTypes: [ACTIVE_TYPE, OLD_TYPE], lists: { ...DEFAULT_CRM_SETTINGS.lists, unitTags: tags } })
  const units = [
    unit('1', { ownerParty: 'Landowner', villaTypeId: 'T1', custom: { tags: ['corner'] } }),
    unit('2', { ownerParty: 'Developer', villaTypeId: 'T1' }),
    unit('3', { ownerParty: 'Landowner', villaTypeId: 'T0', custom: { tags: ['corner'] } }),
    unit('4', { custom: { tags: 'corner' } }),
  ]
  const shownNos = (html: string) => [...html.matchAll(/<small>Villa<\/small><b>([^<]+)<\/b>/g)].map(match => match[1])
  const withFilters = (owner: string, type: string, tag: string) => {
    hooks.afterTab = [owner, type, tag]
    return page(units, { crm: rich })
  }
  it('hides all three filters when there are no owner parties, types or active tags', () => {
    const html = page([unit('1')], { crm: settings({ villaTypes: [], lists: { ...DEFAULT_CRM_SETTINGS.lists, unitTags: [{ id: 'x', label: 'X', active: false }] } }) })
    expect(html).not.toContain('>Owner party</label>')
    expect(html).not.toContain('>Villa type</label>')
    expect(html).not.toContain('>Tag</label>')
  })
  it('shows the filters when data exists, with inactive types and tags left out of the options', () => {
    const html = page(units, { crm: rich })
    expect(html).toContain('>Owner party</label>')
    expect(html).toContain('>Villa type</label>')
    expect(html).toContain('>Tag</label>')
    expect(html).toContain('>Type One<')
    expect(html).not.toContain('>Old Type<')
    expect(html).not.toContain('>Retired<')
  })
  it('no filter shows every villa', () => expect(shownNos(withFilters('', '', ''))).toEqual(['1', '2', '3', '4']))
  it('owner alone', () => expect(shownNos(withFilters('Landowner', '', ''))).toEqual(['1', '3']))
  it('type alone', () => expect(shownNos(withFilters('', 'T1', ''))).toEqual(['1', '2']))
  it('tag alone ignores a non-array tags field', () => expect(shownNos(withFilters('', '', 'corner'))).toEqual(['1', '3']))
  it('owner + type', () => expect(shownNos(withFilters('Landowner', 'T1', ''))).toEqual(['1']))
  it('owner + type + tag', () => expect(shownNos(withFilters('Landowner', 'T1', 'corner'))).toEqual(['1']))
  it('a combination that matches nothing shows the empty message', () => {
    const html = withFilters('Developer', '', 'corner')
    expect(shownNos(html)).toEqual([])
    expect(html).toContain('No villas match these filters.')
  })
})

describe('heading is not hard-coded', () => {
  it('no units and no projects renders an empty subtitle, not a built-in project name', () => {
    const html = page([], { crm: settings({ lists: { ...DEFAULT_CRM_SETTINGS.lists, projects: [] } }) })
    expect(html).toContain('<b>Inventory</b>')
    expect(html).toContain('<p></p>')
    expect(html).not.toContain('Sterlitee')
  })
  it('no units falls back to the first active project of the admin list', () => {
    const projects = [{ id: 'Old', label: 'Old Project', active: false }, { id: 'New', label: 'New Project', active: true }]
    expect(page([], { crm: settings({ lists: { ...DEFAULT_CRM_SETTINGS.lists, projects } }) })).toContain('<p>New Project</p>')
  })
  it('a first unit with a blank project uses the project the villas actually carry', () => {
    const html = page([unit('1', { project: '' }), unit('2', { project: 'Proj Y' })], { crm: settings() })
    expect(html).toContain('<p>Proj Y</p>')
  })
})

describe('grid price matches the cost sheet (unitPricingInput + pricingLib)', () => {
  const PRICED: VillaType = { id: 'TP', label: 'Priced', config: 'Villa', bua: 3400, carpet: 0, specs: [], floorPlans: [], priceBasis: { baseRate: 12000, constructionRate: 4500 }, active: true }
  const INACTIVE: VillaType = { ...PRICED, id: 'TI', label: 'Retired', priceBasis: { baseRate: 9000, buaOverride: 2800 }, active: false }
  const crm = settings({ villaTypes: [PRICED, INACTIVE] })
  const costSheetTotal = (target: Unit) => {
    const type = crm.villaTypes.find(item => item.id === target.villaTypeId)
    const sheet = priceVilla(unitPricingInput(target, type ? villaTypeDefaults(type) : undefined), RATES)
    return sheet ? inr(sheet.grandTotal) : '–'
  }
  const cardOf = (html: string, no: string) => html.split('class="inv-card"').find(part => part.includes(`<small>Villa</small><b>${no}</b>`)) ?? ''
  const units = [
    unit('1'),
    unit('2', { villaTypeId: 'TP' }),
    unit('3', { villaTypeId: 'TI' }),
    unit('4', { villaTypeId: 'missing' }),
    unit('5', { villaTypeId: 'TP', premiumIds: ['corner', 'park'], chargeIds: ['gen'] }),
    unit('6', { plotArea: '1500', premiumIds: ['park', 'park', ' ', 7] }),
    unit('7', { villaTypeId: 'TP', baseRateOverride: { basis: 'sqft', value: 15000 } }),
  ]
  const html = page(units, { crm })
  for (const target of units) {
    it(`villa ${target.unitNo} shows the cost-sheet grand total`, () => {
      const expected = costSheetTotal(target)
      expect(expected).not.toBe('–')
      expect(cardOf(html, target.unitNo)).toContain(`<span>${expected}</span>`)
    })
  }
  it('the villa type and premiums actually change the price (parity is not trivial)', () => {
    expect(costSheetTotal(units[1])).not.toBe(costSheetTotal(units[0]))
    expect(costSheetTotal(units[4])).not.toBe(costSheetTotal(units[1]))
    expect(costSheetTotal(units[3])).toBe(costSheetTotal(units[0]))
  })
  it('a string plotArea prices the same as the number', () => {
    expect(costSheetTotal(units[5])).toBe(costSheetTotal(unit('6', { premiumIds: ['park'] })))
  })
  it('no rates hides every price', () => {
    const none = page(units, { crm, rates: null })
    expect(cardOf(none, '2')).toContain('<span>–</span>')
  })
})

describe('Reports and Villa types tabs', () => {
  it('Villa types tab appears only with the assign hook', () => {
    expect(page([unit('1')], { actions: { assignVillaType: () => undefined } })).toContain('>Villa types<')
    expect(page([unit('1')])).not.toContain('>Villa types<')
  })
  it('the Reports tab hides the villa filters and grid', () => {
    hooks.byInit.set('villas', 'reports')
    const html = page([unit('1')])
    expect(html).not.toContain('aria-label="Availability"')
    expect(html).not.toContain('inv-card')
  })
})

describe('useUnitEvents listens only while the Reports tab is open', () => {
  beforeEach(() => {
    store.onSnapshot.mockClear()
    ;(store.unsubscribe as ReturnType<typeof vi.fn>).mockClear()
  })
  it('subscribes when active and the effect cleanup unsubscribes', () => {
    hooks.mode = 'manual'
    useUnitEvents(true)
    expect(hooks.effects).toHaveLength(1)
    const cleanup = hooks.effects[0]()
    expect(store.onSnapshot).toHaveBeenCalledTimes(1)
    expect(typeof cleanup).toBe('function')
    ;(cleanup as () => void)()
    expect(store.unsubscribe).toHaveBeenCalledTimes(1)
  })
  it('does not subscribe when inactive', () => {
    hooks.mode = 'manual'
    useUnitEvents(false)
    expect(hooks.effects[0]()).toBeUndefined()
    expect(store.onSnapshot).not.toHaveBeenCalled()
  })
  it('the villas tab never opens the ledger listener on render', () => {
    page([unit('1')])
    expect(store.onSnapshot).not.toHaveBeenCalled()
  })
})

describe('user text renders as text', () => {
  const evil = '<img src=x onerror=alert(1)>'
  it('restriction reason and unknown restriction type are escaped', () => {
    const html = card(unit('1', { restriction: { typeId: '<b>t</b>', reason: evil, by: 'x', at: 0 } }), 'admin')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('<b>t</b>')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
  })
  it('owner label from the admin list and an unlisted owner id are escaped', () => {
    const ownerParties = [{ id: 'LO', label: evil, active: true }]
    const listed = renderToStaticMarkup(createElement(VillaControls, { unit: unit('1', { ownerParty: 'LO' }), userEmail: '', role: 'admin', tags: [], tracks: [], restrictionTypes: [], ownerParties, type: undefined }))
    expect(listed).not.toContain('<img')
    expect(listed).toContain('Owner: &lt;img')
    expect(card(unit('1', { ownerParty: '<script>x</script>' }), 'executive')).not.toContain('<script>')
  })
  it('block holder name is escaped', () => {
    const html = card(unit('1', { status: 'Hold', block: { by: 'a@x.com', byName: evil, at: 0, until: Date.now() + HOUR, extensions: 0 } }), 'executive')
    expect(html).not.toContain('<img')
  })
})
