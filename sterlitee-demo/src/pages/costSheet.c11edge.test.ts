import { createElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

// C1.1 edge cases. react is wrapped so a component can be called as a plain function with chosen state
// (there is no DOM in this suite); outside callWith the real hooks run, so static rendering is unchanged.
const hooks = vi.hoisted(() => ({ manual: null as null | Record<number, unknown>, index: 0, context: undefined as unknown }))
vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>()
  const useState = (initial: unknown) => {
    if (!hooks.manual) return actual.useState(initial)
    const at = hooks.index++
    return [at in hooks.manual ? hooks.manual[at] : typeof initial === 'function' ? (initial as () => unknown)() : initial, () => undefined]
  }
  const useContext = (context: { _currentValue: unknown }) => (hooks.manual ? (hooks.context ?? context._currentValue) : actual.useContext(context as never))
  return { ...actual, default: { ...actual, useState, useContext }, useState, useContext }
})
vi.mock('firebase/storage', () => ({ getDownloadURL: vi.fn(), ref: vi.fn() }))
vi.mock('../firebase', () => ({ storage: {} }))

const { DEFAULT_CRM_SETTINGS, CrmSettingsContext } = await import('../crm/crmSettings')
const { sanitizeVillaTypes, villaTypeDefaults } = await import('../../functions/src/crm/villaTypesLib')
const { DEFAULT_LISTS, BOOKED_UNIT_STATUS } = await import('../../functions/src/crm/listsLib')
const { UnitCostSheet } = await import('./UnitCostSheet')
const { mergeRates } = await import('./Rates')
const { withEditedSchedule } = await import('./crmSettings/CostSheetSection')
const { DEFAULT_SCHEDULE, DEFAULT_TERMS, fillLabel, renderTerms } = await import('../crm/paymentSchedule')
const { DEFAULT_LABELS, labelOf, priceVilla } = await import('../crm/pricing')
const { sanitizeRates } = await import('../crm/rates')
const { unitPricingInput, unitPricingSourceOf } = await import('../crm/unitPricing')
const { RECORD_STORES } = await import('../data/records')
type Unit = import('../data').Unit
type Rates = import('../crm/pricing').Rates
type PricingPatch = import('../crm/unitPricing').PricingPatch

const RATES: Rates = {
  baseRate: 10000, constructionRate: 4000, clubhouse: 300000, infraRate: 400, bescomRate: 150,
  gstConstruction: 0.05, gstAdditional: 0.18, legal: 50000, maintenanceRate: 5, maintenanceMonths: 24,
  corpusRate: 40, gstMaintenance: 0.18, fallbackFactor: 2,
  far: [{ dimension: '30 X 50', facing: 'East', bua: 3000 }],
  sizes: [{ dimension: '30 X 50', plotArea: 1500 }],
  plc: [{ type: 'East Facing', rate: 500 }, { type: 'Corner', rate: 300 }],
  premiums: [{ id: 'corner', label: 'Corner premium', basis: 'plot-sqft', amount: 200, taxable: true, gstRate: 0.12 }],
  charges: [{ id: 'power', label: 'Power backup', basis: 'fixed', amount: 40000, taxable: true, gstRate: 0.28 }],
}
const TYPES = sanitizeVillaTypes([{ id: 'v3', label: '3BHK East', config: '3BHK', bua: 3200, carpet: 2000, specs: [], floorPlans: [], priceBasis: { baseRate: 11000 }, active: true }])
const unit = (extra: Partial<Unit> = {}): Unit => ({
  id: 'U1', project: 'Palm Grove', tower: '', floor: 0, unitNo: '7', config: 'Villa', carpet: 0, sba: 0,
  facing: 'East', price: 0, rate: 0, status: 'Available', rera: '', plotArea: 1500, buaOverride: 0, ...extra,
})
const noop = () => undefined
const props = (target: Unit, rates: Rates | null, extra: Record<string, unknown> = {}) =>
  ({ unit: target, rates, leads: [], clubCandidates: [], canChangeStatus: false, canEditPricing: true, canBook: true, onStatus: noop, onPricing: noop, onBook: noop, onClub: noop, onBack: noop, ...extra })
const render = (target: Unit, rates: Rates | null = RATES, extra: Record<string, unknown> = {}) =>
  renderToStaticMarkup(createElement(CrmSettingsContext.Provider, { value: { ...DEFAULT_CRM_SETTINGS, villaTypes: TYPES } }, createElement(UnitCostSheet, props(target, rates, extra) as never)))
const text = (markup: string) => markup.replace(/<[^>]*>/g, '|').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;/g, "'")

// Calls a component as a function with the given useState values (by call order) and the villa types in context.
function callWith<TProps>(component: (props: TProps) => ReactNode, componentProps: TProps, state: Record<number, unknown> = {}): ReactNode {
  hooks.manual = state; hooks.index = 0; hooks.context = { ...DEFAULT_CRM_SETTINGS, villaTypes: TYPES }
  try { return component(componentProps) } finally { hooks.manual = null; hooks.context = undefined }
}
function find(node: ReactNode, match: (element: ReactElement) => boolean): ReactElement | undefined {
  if (Array.isArray(node)) { for (const child of node) { const hit = find(child, match); if (hit) return hit } return undefined }
  if (!node || typeof node !== 'object' || !('props' in node)) return undefined
  const element = node as ReactElement<{ children?: ReactNode }>
  if (match(element)) return element
  return find(element.props.children, match)
}
const named = (name: string) => (element: ReactElement) => typeof element.type === 'function' && element.type.name === name

// PricingEditor useState order: 0 plotArea, 1 facing, 2 buaOverride, 3 dimension, 4 plc, 5 villaTypeId, 6 baseBasis, 7 baseValue, 8 buildBasis, 9 buildValue, 10 premiumIds, 11 chargeIds, 12 reason.
function editor(target: Unit, state: Record<number, unknown>) {
  const tree = callWith(UnitCostSheet as never, props(target, RATES) as never)
  const element = find(tree, named('PricingEditor')) as ReactElement<Record<string, unknown>>
  let saved: PricingPatch | undefined
  const out = callWith(element.type as (p: unknown) => ReactNode, { ...element.props, onPricing: (patch: PricingPatch) => { saved = patch } }, state)
  const button = find(out, item => item.type === 'button' && (item.props as { children?: unknown }).children === 'Save pricing') as ReactElement<{ disabled: boolean; onClick: () => void }>
  return { disabled: button.props.disabled, save: () => { button.props.onClick(); return saved! }, tree: out }
}

describe('C1.1 edge: pricing editor patch', () => {
  const SERVER_ONLY = ['block', 'restriction', 'ownerParty', 'ownerSharePct']
  const guarded = unit({ block: { by: 'a', until: 'x' }, restriction: { typeId: 'r' }, ownerParty: 'Landowner', ownerSharePct: 40 } as unknown as Partial<Unit>)

  it('never carries block, restriction, ownerParty or ownerSharePct, even when the unit has them', () => {
    const patch = editor(guarded, { 10: ['corner'], 12: 'Corner plot' }).save()
    for (const key of SERVER_ONLY) expect(Object.keys(patch)).not.toContain(key)
    const stored = RECORD_STORES.inventory.patch(RECORD_STORES.inventory.empty, 'U1', { ...patch, block: { by: 'x' }, ownerSharePct: 99 })
    for (const key of SERVER_ONLY) expect(Object.keys(stored.updated.U1 ?? {})).not.toContain(key)
  })

  it('a change to the picks alone needs a reason; blank or spaces are not a reason', () => {
    expect(editor(unit(), { 10: ['corner'] }).disabled).toBe(true)
    expect(editor(unit(), { 10: ['corner'], 12: '   ' }).disabled).toBe(true)
    expect(editor(unit(), { 11: ['power'] }).disabled).toBe(true)
    const ok = editor(unit(), { 10: ['corner'], 12: '  Corner plot  ' })
    expect(ok.disabled).toBe(false)
    expect(ok.save()).toMatchObject({ premiumIds: ['corner'], pricingReason: 'Corner plot' })
  })

  it('the same picks in another order are not a change and need no reason', () => {
    const picked = unit({ premiumIds: ['corner'], chargeIds: ['power'] } as Partial<Unit>)
    const same = editor(picked, { 10: ['corner'], 11: ['power'] })
    expect(same.disabled).toBe(false)
    expect(same.save()).not.toHaveProperty('premiumIds')
  })

  it('an override change needs a reason; an invalid override value blocks saving', () => {
    expect(editor(unit(), { 6: 'sqft', 7: '12000' }).disabled).toBe(true)
    expect(editor(unit(), { 6: 'sqft', 7: '12000', 12: 'Negotiated' }).save()).toMatchObject({ baseRateOverride: { basis: 'sqft', value: 12000 } })
    for (const value of ['', '0', '-5', 'abc']) expect(editor(unit(), { 6: 'fixed', 7: value, 12: 'x' }).disabled, value).toBe(true)
  })

  it('no reason is asked when nothing price-affecting changed', () => {
    const plain = editor(unit(), {})
    expect(plain.disabled).toBe(false)
    expect(plain.save()).not.toHaveProperty('pricingReason')
  })

  it('clearing an override sends it as cleared', () => {
    const overridden = unit({ baseRateOverride: { basis: 'sqft', value: 12000 } } as Partial<Unit>)
    const patch = editor(overridden, { 6: '', 7: '', 12: 'Back to the rate card' }).save()
    expect('baseRateOverride' in patch).toBe(true)
    expect(patch.baseRateOverride).toBeUndefined()
  })

  it('clearing an override really removes it from the stored unit (patchPricing path)', () => {
    const store = RECORD_STORES.inventory
    const doc = store.fromRemote({ added: [{ ...unit(), baseRateOverride: { basis: 'sqft', value: 12000 } }] })
    const patch = editor(store.merge(doc)[0] as unknown as Unit, { 6: '', 7: '', 12: 'Back to the rate card' }).save()
    const after = store.merge(store.patch(doc, 'U1', patch as Record<string, unknown>))[0] as unknown as Unit
    expect(after.baseRateOverride).toBeUndefined()
  })

  it('unticking every pick stores an empty list, not the old picks', () => {
    const store = RECORD_STORES.inventory
    const doc = store.fromRemote({ added: [{ ...unit(), premiumIds: ['corner'] }] })
    const patch = editor(store.merge(doc)[0] as unknown as Unit, { 10: [], 12: 'No corner' }).save()
    expect(patch.premiumIds).toEqual([])
    expect((store.merge(store.patch(doc, 'U1', patch as Record<string, unknown>))[0] as unknown as Unit).premiumIds ?? []).toEqual([])
  })

  it('the reason field is shown only when a reason is needed', () => {
    const label = (tree: ReactNode) => Boolean(find(tree, item => item.type === 'label' && JSON.stringify((item.props as { children?: unknown }).children ?? '').includes('Reason for the price change')))
    expect(label(editor(unit(), {}).tree)).toBe(false)
    expect(label(editor(unit(), { 10: ['corner'] }).tree)).toBe(true)
  })
})

describe('C1.1 edge: booking note uses status labels', () => {
  const note = (statuses: unknown, rates: Rates = RATES) => {
    const tree = callWith(UnitCostSheet as never, props(unit(), rates, statuses ? { statuses } : {}) as never, { 0: true })
    return (find(tree, named('BookModal'))!.props as { note: string }).note
  }
  it('fills {booked} with the admin label of the Booked status', () => {
    const statuses = DEFAULT_LISTS.unitStatuses.map(item => (item.id === BOOKED_UNIT_STATUS ? { ...item, label: 'Reserved' } : item))
    expect(note(statuses)).toContain('Reserved')
    expect(note(null)).toBe(`${fillLabel(DEFAULT_LABELS.bookingNote, { booked: 'Booked' })} ${DEFAULT_LABELS.bookingNoteLead}`)
  })
  it('a repeated {booked} is filled every time, a missing one is not required, an unknown token stays', () => {
    expect(note(null, { ...RATES, labels: { bookingNote: '{booked}/{booked}' } })).toMatch(/^Booked\/Booked /)
    expect(note(null, { ...RATES, labels: { bookingNote: 'Marks the villa sold' } })).toMatch(/^Marks the villa sold /)
    expect(note(null, { ...RATES, labels: { bookingNote: 'As {status}' } })).toMatch(/^As \{status\} /)
  })
})

describe('C1.1 edge: label tokens', () => {
  const rates = (labels: Rates['labels'], extra: Partial<Rates> = {}) => ({ ...RATES, labels, ...extra })
  const sheetOf = (value: Rates, months = value.maintenanceMonths) => priceVilla({ plotArea: 1500, facing: 'East' }, { ...value, maintenanceMonths: months })!

  it('{count} repeated or missing in the maintenance period', () => {
    expect(sheetOf(rates({ maintenancePeriodYears: '{count}+{count} yrs' })).maintenanceLabel).toBe('2+2 yrs')
    expect(sheetOf(rates({ maintenancePeriodYears: 'for the agreed period' })).maintenanceLabel).toBe('for the agreed period')
    expect(sheetOf(rates({ maintenancePeriodMonths: '{count} mo' }), 18).maintenanceLabel).toBe('18 mo')
    expect(sheetOf(rates({ maintenancePeriodYear: 'one {count}' }), 12).maintenanceLabel).toBe('one 1')
  })

  it('{words} {count} in the terms period, repeated, missing and past the word list', () => {
    const terms = ['Period: {maintenancePeriod}']
    expect(sheetOf(rates({ termsPeriodYears: '{words}/{words} {count}' }, { terms })).terms).toEqual(['Period: two/two 2'])
    expect(sheetOf(rates({ termsPeriodYears: 'n/a' }, { terms })).terms).toEqual(['Period: n/a'])
    expect(sheetOf(rates({}, { terms }), 132).terms).toEqual(['Period: 11 (11) years'])
    expect(sheetOf(rates({}, { terms }), 120).terms).toEqual(['Period: ten (10) years'])
  })

  it('{letter} {type} {rate} in the PLC line, repeated and missing', () => {
    const terms = ['PLC:', '{plcList}']
    expect(sheetOf(rates({ termsPlcLine: '{letter}{letter}) {type}' }, { terms })).terms).toEqual(['PLC:', 'aa) East Facing', 'bb) Corner'])
    expect(sheetOf(rates({ termsPlcLine: '{rate} / {rate}' }, { terms })).terms).toEqual(['PLC:', '500 / 500', '300 / 300'])
    expect(sheetOf(rates({ termsPlcLine: 'see table' }, { terms })).terms).toEqual(['PLC:', 'see table', 'see table'])
  })

  it('a literal { and unknown tokens are left as written', () => {
    expect(fillLabel('Total {incl. GST} {', { count: 1 })).toBe('Total {incl. GST} {')
    expect(fillLabel('{count', { count: 1 })).toBe('{count')
    expect(fillLabel('{counts} {count}', { count: 3 })).toBe('{counts} 3')
    expect(fillLabel('{}', { '': 'x' })).toBe('{}')
  })

  it('a value that looks like a token is not filled again', () => {
    const odd = { ...RATES, plc: [{ type: '{rate}', rate: 7 }], terms: ['{plcList}'] }
    expect(priceVilla({ plotArea: 1500, facing: 'East' }, odd)!.terms).toEqual(['     a. {rate}: ₹7/sft'])
  })

  it('HTML in labels, line names and the template is rendered as text', () => {
    const evil = '<img src=x onerror=alert(1)>'
    const markup = render(unit({ premiumIds: ['corner'] } as Partial<Unit>), {
      ...RATES, labels: { grandTotal: evil, sheetTitle: '<b>Quote</b>' }, premiums: [{ ...RATES.premiums![0], label: evil }], costSheetTemplate: { footer: '<script>x()</script>' },
    })
    expect(markup).not.toContain('<img')
    expect(markup).not.toContain('<script')
    expect(markup).not.toContain('<b>Quote')
    expect(markup).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(markup).toContain('&lt;script&gt;')
  })

  it('an empty or blank label falls back to the default text', () => {
    for (const blank of ['', '   ']) {
      expect(labelOf({ labels: { grandTotal: blank } }, 'grandTotal'), JSON.stringify(blank)).toBe(DEFAULT_LABELS.grandTotal)
    }
  })

  it('a blank label stored in the rates document is dropped on read, so the default shows', () => {
    const clean = sanitizeRates({ ...RATES, labels: { grandTotal: '', gstHeading: '   ', total: 'Sum' } })!
    expect(clean.labels).toEqual({ total: 'Sum' })
    const out = text(render(unit(), clean))
    expect(out).toContain(DEFAULT_LABELS.grandTotal)
    expect(out).toContain(DEFAULT_LABELS.gstHeading)
  })

  it('an empty label on the cost sheet shows the default, not an empty cell', () => {
    expect(text(render(unit(), { ...RATES, labels: { grandTotal: '' } }))).toContain(DEFAULT_LABELS.grandTotal)
  })
})

describe('C1.1 edge: default maintenance and terms text equal the old output', () => {
  const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']
  // The pre-C1.1 formulas, copied from the removed lines.
  const oldMaintenance = (months: number) => { const years = months / 12; return Number.isInteger(years) ? `for ${years} ${years === 1 ? 'year' : 'years'}` : `for ${months} months` }
  const oldTerms = (lines: string[], value: Rates) => {
    const years = value.maintenanceMonths / 12
    const period = Number.isInteger(years) ? `${WORDS[years] ?? years} (${years}) ${years === 1 ? 'year' : 'years'}` : `${value.maintenanceMonths} months`
    const plcLines = value.plc.map((item, index) => `     ${String.fromCharCode(97 + index)}. ${item.type}: ₹${item.rate}/sft`)
    return lines.flatMap(line => (line === '{plcList}' ? plcLines : line.split('{maintenanceRate}').join(value.maintenanceRate.toFixed(2)).split('{maintenancePeriod}').join(period).split('{constructionRate}').join(value.constructionRate.toLocaleString('en-US'))))
  }
  it.each([1, 11, 12, 13, 18, 24, 36, 120, 132, 144])('%i months', months => {
    const value = { ...RATES, maintenanceMonths: months }
    const sheet = priceVilla({ plotArea: 1500, facing: 'East' }, value)!
    expect(sheet.maintenanceLabel).toBe(oldMaintenance(months))
    expect(sheet.terms).toEqual(oldTerms(DEFAULT_TERMS, value))
    expect(renderTerms(DEFAULT_TERMS, value)).toEqual(oldTerms(DEFAULT_TERMS, value))
  })
  it('an empty PLC table renders no PLC lines, as before', () => {
    const value = { ...RATES, plc: [] }
    expect(priceVilla({ plotArea: 1500, facing: 'East' }, value)!.terms).toEqual(oldTerms(DEFAULT_TERMS, value))
  })
})

describe('C1.1 edge: cost sheet render', () => {
  const subLine = (markup: string) => text(markup.match(/<p class="sub">([\s\S]*?)<\/p>/)![1]).replace(/\|/g, '').trim()

  it('a unit without a project: the heading line has no "undefined" and no dangling separator', () => {
    for (const project of [undefined, '', null]) {
      const sub = subLine(render(unit({ project } as unknown as Partial<Unit>)))
      expect(sub, String(project)).not.toMatch(/undefined|null/)
      expect(sub.startsWith('·'), `sub line: "${sub}"`).toBe(false)
    }
  })

  it('a unit without a project: the WhatsApp share text has no "undefined" or "null"', () => {
    for (const project of [undefined, null]) {
      const href = decodeURIComponent(render(unit({ project } as unknown as Partial<Unit>)).match(/href="(https:\/\/wa\.me[^"]*)"/)![1])
      expect(href, String(project)).not.toMatch(/undefined|null/)
    }
  })

  it('an unknown villa type id shows no type label in the heading and does not crash', () => {
    const sub = subLine(render(unit({ villaTypeId: 'gone' } as Partial<Unit>)))
    expect(sub).not.toContain('3BHK East')
    expect(sub).not.toContain('undefined')
  })

  it('premium and charge rows, gstPremiums and the plot-area warning all render from rates', () => {
    const out = text(render(unit({ plotArea: Number.NaN, buaOverride: 2000, premiumIds: ['corner'], chargeIds: ['power'] } as Partial<Unit>)))
    expect(out).toContain('Corner premium')
    expect(out).toContain('Power backup')
    expect(out).toContain(DEFAULT_LABELS.gstPremiums)
    expect(out).toContain(DEFAULT_LABELS.warningPlotAreaMissing)
  })

  it('a premium whose id is no longer in the rate card is not shown', () => {
    expect(text(render(unit({ premiumIds: ['retired'] } as Partial<Unit>)))).not.toContain(DEFAULT_LABELS.gstPremiums)
  })
})

describe('C1.1 edge: client unit read path vs server unit read path', () => {
  // The client prices the unit after the records schema reads it; the trigger reads the same document through unitPricingSourceOf.
  const client = (raw: Record<string, unknown>) => {
    const store = RECORD_STORES.inventory
    const read = store.merge(store.fromRemote({ added: [{ id: 'U1', unitNo: '7', project: 'Palm Grove', status: 'Available', ...raw }] }))[0] as unknown as Unit
    const type = TYPES.find(item => item.id === read.villaTypeId)
    return priceVilla(unitPricingInput(read, type ? villaTypeDefaults(type) : undefined), RATES)
  }
  const server = (raw: Record<string, unknown>) => {
    const type = TYPES.find(item => item.id === raw.villaTypeId)
    return priceVilla(unitPricingInput(unitPricingSourceOf(raw), type ? villaTypeDefaults(type) : undefined), RATES)
  }
  it.each([
    ['clean unit with type, override and picks', { plotArea: 1500, facing: 'East', villaTypeId: 'v3', baseRateOverride: { basis: 'fixed', value: 30000000 }, premiumIds: ['corner'], chargeIds: ['power'] }],
    ['picks list with a non-string entry', { plotArea: 1500, facing: 'East', premiumIds: ['corner', 7] }],
    ['picks with spaces around an id', { plotArea: 1500, facing: 'East', premiumIds: [' corner '] }],
    ['51 picks', { plotArea: 1500, facing: 'East', premiumIds: ['corner', ...Array.from({ length: 50 }, (_, index) => `x${index}`)] }],
    ['plot area stored as a string', { plotArea: '1500', facing: 'East' }],
    ['bua override stored as a string', { plotArea: 1500, facing: 'East', buaOverride: '2000' }],
    ['override value zero', { plotArea: 1500, facing: 'East', villaTypeId: 'v3', baseRateOverride: { basis: 'sqft', value: 0 } }],
  ] as [string, Record<string, unknown>][])('%s: same grand total and schedule', (_name, raw) => {
    const a = client(raw), b = server(raw)
    expect(a?.grandTotal).toBe(b?.grandTotal)
    expect(a?.schedule.map(row => row.amount)).toEqual(b?.schedule.map(row => row.amount))
  })
})

describe('C1.1 edge: mergeRates', () => {
  const BASE: Rates = { ...RATES, schedule: DEFAULT_SCHEDULE, labels: { plc: 'PLC' } }

  it('a label edited here and another label edited elsewhere both survive', () => {
    const current = { ...BASE, labels: { plc: 'PLC', grandTotal: 'Payable' } }
    const latest = { ...BASE, labels: { plc: 'Location charge' } }
    const { merged } = mergeRates(BASE, current, latest)
    expect(merged.labels).toEqual({ plc: 'Location charge', grandTotal: 'Payable' })
  })

  it('labels edited only elsewhere survive an unrelated page change, with no conflict', () => {
    const latest = { ...BASE, labels: { plc: 'Location charge', total: 'Sum' } }
    const { merged, conflict } = mergeRates(BASE, { ...BASE, legal: 1 }, latest)
    expect(merged.labels).toEqual(latest.labels)
    expect(conflict).toBe(false)
  })

  it('the premiums list edited in both places takes the page list and reports a conflict', () => {
    const park = { id: 'park', label: 'Park', basis: 'fixed' as const, amount: 100000, taxable: false }
    const current = { ...BASE, premiums: [...BASE.premiums!, park] }
    const latest = { ...BASE, premiums: [{ ...BASE.premiums![0], amount: 300 }] }
    const { merged, conflict } = mergeRates(BASE, current, latest)
    expect(conflict).toBe(true)
    expect(merged.premiums).toEqual(current.premiums)
  })

  it('deleting a key that was changed elsewhere removes it and reports a conflict', () => {
    const base = { ...BASE, costSheetTemplate: { title: 'Offer' } }
    const current = { ...base, costSheetTemplate: undefined } as Rates
    const latest = { ...base, costSheetTemplate: { title: 'Offer v2' } }
    const { merged, conflict } = mergeRates(base, current, latest)
    expect(conflict).toBe(true)
    expect('costSheetTemplate' in merged).toBe(false)
  })

  it('deleting a key that is already gone elsewhere is not a conflict', () => {
    const base = { ...BASE, costSheetTemplate: { title: 'Offer' } }
    const { merged, conflict } = mergeRates(base, { ...base, costSheetTemplate: undefined } as Rates, BASE)
    expect(conflict).toBe(false)
    expect('costSheetTemplate' in merged).toBe(false)
  })

  it('a schedule edit lands even when the stored rates have no schedule', () => {
    const fixedRows = { ats: { particulars: 'ATS stage' } }
    const latest = { ...BASE }; delete (latest as Partial<Rates>).schedule
    const { merged } = mergeRates(BASE, { ...BASE, schedule: { ...DEFAULT_SCHEDULE, fixedRows } }, latest)
    expect(merged.schedule).toMatchObject({ fixedRows, atsLandPercent: DEFAULT_SCHEDULE.atsLandPercent })
  })

  it.each([null, undefined])('a %s latest does not throw and keeps the page change', latest => {
    const run = () => mergeRates(BASE, { ...BASE, baseRate: 11000, schedule: { ...DEFAULT_SCHEDULE, atsLandPercent: 30 } }, latest as unknown as Rates)
    expect(run).not.toThrow()
    expect(run().merged).toMatchObject({ baseRate: 11000, schedule: { atsLandPercent: 30 } })
  })
})

describe('C1.1 edge: withEditedSchedule', () => {
  const draft = (extra: Record<string, unknown> = {}) => ({ atsLandPercent: DEFAULT_SCHEDULE.atsLandPercent, construction: DEFAULT_SCHEDULE.construction.map(row => ({ ...row })), bookingAmount: 100000, terms: DEFAULT_TERMS.join('\n'), ...extra })
  const STORED: Rates = { ...RATES, labels: { plc: 'Location' }, costSheetTemplate: { title: 'Offer' }, schedule: { ...DEFAULT_SCHEDULE, fixedRows: { booking: { particulars: 'Token' } } } }

  it('keeps fixed rows and every other rates key', () => {
    const next = withEditedSchedule(STORED, draft({ atsLandPercent: 30 }))!
    expect(next.schedule).toMatchObject({ atsLandPercent: 30, bookingAmount: 100000, fixedRows: { booking: { particulars: 'Token' } } })
    expect(next.labels).toEqual(STORED.labels)
    expect(next.premiums).toEqual(STORED.premiums)
    expect(next.costSheetTemplate).toEqual(STORED.costSheetTemplate)
  })

  it('works when the stored rates have no schedule', () => {
    const bare = { ...RATES }
    const next = withEditedSchedule(bare, draft())!
    expect(next.schedule).toMatchObject({ atsLandPercent: DEFAULT_SCHEDULE.atsLandPercent })
    expect(next.schedule!.fixedRows).toBeUndefined()
    expect(next.premiums).toEqual(RATES.premiums)
  })

  it('invalid terms give null: empty, only blank lines, more than 40 lines', () => {
    expect(withEditedSchedule(STORED, draft({ terms: '' }))).toBeNull()
    expect(withEditedSchedule(STORED, draft({ terms: '\n  \n' }))).toBeNull()
    expect(withEditedSchedule(STORED, draft({ terms: Array.from({ length: 41 }, (_, index) => `line ${index}`).join('\n') }))).toBeNull()
    expect(withEditedSchedule(STORED, draft({ terms: Array.from({ length: 40 }, (_, index) => `line ${index}`).join('\n') }))).not.toBeNull()
  })

  it('percentages: 0 and 100 are accepted, just outside and non-numbers are not', () => {
    expect(withEditedSchedule(STORED, draft({ atsLandPercent: 0 }))).not.toBeNull()
    expect(withEditedSchedule(STORED, draft({ atsLandPercent: 100 }))).not.toBeNull()
    for (const atsLandPercent of [-0.01, 100.01, Number.NaN, Number.POSITIVE_INFINITY]) expect(withEditedSchedule(STORED, draft({ atsLandPercent })), String(atsLandPercent)).toBeNull()
    const rows = DEFAULT_SCHEDULE.construction.map((row, index) => (index === 0 ? { ...row, percent: 150 } : { ...row }))
    expect(withEditedSchedule(STORED, draft({ construction: rows }))).toBeNull()
  })

  it('a negative booking amount gives null and leaves nothing half-applied', () => {
    expect(withEditedSchedule(STORED, draft({ bookingAmount: -1 }))).toBeNull()
  })
})
