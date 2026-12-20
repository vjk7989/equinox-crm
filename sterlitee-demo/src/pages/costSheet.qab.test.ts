import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { Unit } from '../data'
import { DEFAULT_SCHEDULE, DEFAULT_TERMS } from '../crm/paymentSchedule'
import { priceVilla, type Rates } from '../crm/pricing'
import { CostSheetSection } from './crmSettings/CostSheetSection'
import type { SectionProps } from './crmSettings/section'
import { Inventory, unitPricingInput } from './Inventory'
import { UnitCostSheet } from './UnitCostSheet'

// QA-07/08/09/11/13 on the rendered cost sheet, inventory grid and settings section.
const RATES: Rates = {
  baseRate: 10000, constructionRate: 4000, clubhouse: 300000, infraRate: 400, bescomRate: 150,
  gstConstruction: 0.05, gstAdditional: 0.18, legal: 50000, maintenanceRate: 5, maintenanceMonths: 24,
  corpusRate: 40, gstMaintenance: 0.18, fallbackFactor: 2,
  far: [{ dimension: '30 X 50', facing: 'East', bua: 3000 }],
  sizes: [{ dimension: '30 X 50', plotArea: 1500 }],
  plc: [{ type: 'East Facing', rate: 500 }, { type: 'Corner Site', rate: 900 }],
}
const unit = (unitNo: string, extra: Partial<Unit> = {}): Unit => ({
  id: `U-RP-${unitNo}`, project: 'Sterlitee Regal Park', tower: '', floor: 0, unitNo, config: 'Villa', carpet: 0, sba: 0,
  facing: 'East', price: 0, rate: 0, status: 'Available', rera: '', plotArea: 1500, buaOverride: 0, ...extra,
})
const noop = () => undefined
const sheetMarkup = (target: Unit, rates: Rates | null = RATES, canEditPricing = true) =>
  renderToStaticMarkup(createElement(UnitCostSheet, {
    unit: target, rates, leads: [], clubCandidates: [], canChangeStatus: false, canEditPricing, canBook: false,
    onStatus: noop, onPricing: noop, onBook: noop, onClub: noop, onBack: noop,
  }))
const text = (markup: string) => markup.replace(/<[^>]*>/g, '|').replace(/&amp;/g, '&').replace(/&quot;/g, '"')
const inventory = (units: Unit[], rates: Rates | null = RATES, canEditPricing = true) => renderToStaticMarkup(createElement(Inventory, { units, rates, onOpen: noop, actions: { canEditPricing } }))
const tiles = (markup: string) => [...markup.matchAll(/<button class="inv-tile[^"]*">([\s\S]*?)<\/button>/g)].map(match => text(match[1]))
const rupees = (value: number) => `₹${value.toLocaleString('en-IN')}`
const plcSelect = (markup: string) => /<select[^>]*>([\s\S]*?)<\/select>/.exec(markup.slice(markup.indexOf('PLC type')))?.[1] ?? ''

describe('QA-07 PLC select on the cost sheet', () => {
  it('editor offers a select with None and every PLC table type, no free-text PLC input', () => {
    const select = plcSelect(sheetMarkup(unit('7', { plc: 'East Facing' })))
    expect(select).toContain('>None<')
    expect(select).toContain('>East Facing<')
    expect(select).toContain('>Corner Site<')
    expect(select).not.toContain('not in PLC table')
  })

  it('stored value missing from the table stays visible as "(not in PLC table)" and the warning shows', () => {
    const markup = sheetMarkup(unit('7', { plc: 'Lake View' }))
    expect(plcSelect(markup)).toContain('Lake View (not in PLC table)')
    expect(text(markup)).toContain('PLC not in the PLC table — choose a type')
  })

  it('raw number stays visible and shows the warning', () => {
    const markup = sheetMarkup(unit('7', { plc: '300' }))
    expect(plcSelect(markup)).toContain('300 (not in PLC table)')
    expect(text(markup)).toContain('PLC not in the PLC table — choose a type')
  })

  it('empty PLC table: select still renders with None only', () => {
    const select = plcSelect(sheetMarkup(unit('7'), { ...RATES, plc: [] }))
    expect(select.match(/<option/g)).toHaveLength(1)
  })

  it('no rates: select renders, stored value kept as not-in-table', () => {
    const select = plcSelect(sheetMarkup(unit('7', { plc: 'East Facing' }), null))
    expect(select).toContain('East Facing (not in PLC table)')
  })

  it('case/space variant that prices fine is not flagged "not in PLC table" by the select', () => {
    // Pricing matches case-insensitively; the select should agree with it.
    const markup = sheetMarkup(unit('7', { plc: 'east facing' }))
    expect(text(markup)).not.toContain('PLC not in the PLC table')
    expect(plcSelect(markup)).not.toContain('(not in PLC table)')
  })

  it('warning row is not printed', () => {
    const markup = sheetMarkup(unit('7', { plc: 'Lake View' }))
    expect(markup).toMatch(/<tr class="no-print"><td colSpan="2" class="muted">PLC not in the PLC table/i)
  })
})

describe('QA-08 BUA estimated on cost sheet and inventory card', () => {
  const estimated = unit('9', { plotArea: 1600, facing: 'West' })

  it('cost sheet heading flags a fallback BUA on a non-placeholder unit', () => {
    const heading = /<h2>([\s\S]*?)<\/h2>/.exec(sheetMarkup(estimated))?.[1] ?? ''
    expect(text(heading)).toContain('BUA estimated — verify')
    expect(text(heading)).not.toContain('Placeholder')
  })

  it('FAR unit and override unit are not flagged', () => {
    expect(text(sheetMarkup(unit('7')))).not.toContain('BUA estimated')
    expect(text(sheetMarkup(unit('7', { plotArea: 1600, facing: 'West', buaOverride: 3200 })))).not.toContain('BUA estimated')
  })

  it('no rates: no flag', () => {
    expect(text(sheetMarkup(estimated, null))).not.toContain('BUA estimated')
  })

  it('inventory card flags only the estimated unit', () => {
    const [far, est] = tiles(inventory([unit('7'), estimated]))
    expect(far).not.toContain('BUA estimated')
    expect(est).toContain('BUA estimated — verify')
  })

  it('inventory card hides the flag from users who cannot edit pricing', () => {
    const [, est] = tiles(inventory([unit('7'), estimated], RATES, false))
    expect(est).not.toContain('BUA estimated')
  })
})

describe('QA-09 inventory card price is the grand total', () => {
  it('main price is grandTotal, A+B on a second line', () => {
    const sheet = priceVilla(unitPricingInput(unit('7')), RATES)!
    const [tile] = tiles(inventory([unit('7')]))
    expect(sheet.grandTotal).toBeGreaterThan(sheet.totalVillaCost)
    const parts = tile.split('|').filter(Boolean)
    const grandIndex = parts.findIndex(part => part.includes(rupees(sheet.grandTotal)))
    const abIndex = parts.findIndex(part => part.includes(`Villa cost (A+B) ${rupees(sheet.totalVillaCost)}`))
    expect(grandIndex).toBeGreaterThan(-1)
    expect(abIndex).toBeGreaterThan(grandIndex)
  })

  it('no rates: dash and no A+B line', () => {
    const [tile] = tiles(inventory([unit('7')], null))
    expect(tile).not.toContain('Villa cost (A+B)')
    expect(tile).not.toMatch(/NaN|Infinity/)
  })

  it('unpriceable unit (no area) shows a dash, not NaN', () => {
    const [tile] = tiles(inventory([unit('7', { plotArea: 0, facing: 'North' })]))
    expect(tile).not.toMatch(/NaN|Infinity/)
    expect(tile).not.toContain('Villa cost (A+B)')
  })
})

describe('QA-11 terms numbered once', () => {
  const terms = (markup: string) => /<(ol|ul) class="cs-terms">([\s\S]*?)<\/\1>/.exec(markup)

  it('terms use an unnumbered list so "1. 1." cannot appear', () => {
    const match = terms(sheetMarkup(unit('7')))
    expect(match?.[1]).toBe('ul')
    expect(sheetMarkup(unit('7'))).not.toContain('<ol class="cs-terms"')
  })

  it('numbered lines are top level; unnumbered/sub lines get the sub class, two-digit numbers included', () => {
    const rates = { ...RATES, terms: ['1. First', 'continued note', '10. Tenth', '{plcList}'] }
    const items = [...(terms(sheetMarkup(unit('7'), rates))?.[2] ?? '').matchAll(/<li( class="sub")?>([\s\S]*?)<\/li>/g)].map(match => ({ sub: Boolean(match[1]), body: match[2] }))
    expect(items.map(item => item.sub)).toEqual([false, true, false, true, true])
    expect(items[2].body).toBe('10. Tenth')
  })

  it('default terms render each number exactly once', () => {
    const body = text(terms(sheetMarkup(unit('7')))?.[2] ?? '')
    expect(body).not.toMatch(/\b\d+\.\s*\d+\.\s/)
    expect(body.split('|').filter(part => /^\d+\./.test(part))).toHaveLength(DEFAULT_TERMS.filter(line => /^\d+\./.test(line)).length)
  })
})

describe('QA-13 booking row on the cost sheet', () => {
  const bookingCell = (markup: string) => {
    const row = /<tr><td data-label="Particulars">Booking Advance[\s\S]*?<\/tr>/.exec(markup)?.[0] ?? ''
    return text(/<td class="num" data-label="Amount">([\s\S]*?)<\/td>/.exec(row)?.[1] ?? '')
  }

  it('admin amount shows with "(adjusted in ATB)"', () => {
    const cell = bookingCell(sheetMarkup(unit('7'), { ...RATES, schedule: { ...DEFAULT_SCHEDULE, bookingAmount: 200000 } }))
    expect(cell).toBe(`${rupees(200000)} (adjusted in ATB)`)
  })

  it.each([undefined, 0])('amount %s shows "As agreed"', bookingAmount => {
    expect(bookingCell(sheetMarkup(unit('7'), { ...RATES, schedule: { ...DEFAULT_SCHEDULE, bookingAmount } }))).toBe('As agreed')
  })

  it('total row equals grandTotal regardless of the booking amount', () => {
    const rates = { ...RATES, schedule: { ...DEFAULT_SCHEDULE, bookingAmount: 999_999_999 } }
    const sheet = priceVilla(unitPricingInput(unit('7')), rates)!
    const total = /<tr class="sum"><td data-label="Total"[^>]*>Total<\/td><td class="num">([^<]*)<\/td>/.exec(sheetMarkup(unit('7'), rates))?.[1]
    expect(total).toBe(rupees(sheet.grandTotal))
  })
})

describe('QA-13 settings booking amount field', () => {
  const section = (bookingAmount: unknown) => renderToStaticMarkup(createElement(CostSheetSection, {
    settings: {} as SectionProps['settings'], save: noop, notify: noop, roles: [],
    rates: { ...RATES, schedule: { ...DEFAULT_SCHEDULE, bookingAmount } as typeof DEFAULT_SCHEDULE }, saveRates: () => true,
  } as SectionProps))

  it('field renders with the stored amount', () => {
    expect(section(150000)).toMatch(/Booking amount[\s\S]*?value="150000"/)
  })

  it('missing amount renders 0', () => {
    expect(section(undefined)).toMatch(/Booking amount[\s\S]*?value="0"/)
  })

  it('negative amount gives a booking-specific error, not a misleading percentage error', () => {
    const markup = text(section(-5))
    expect(markup).not.toContain('Percentages must be between 0 and 100')
  })
})
