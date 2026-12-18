import { describe, expect, it } from 'vitest'
import { fromFields } from '../lib.mjs'
import { buildPlan, candidateLeads, mockUnitFields, normaliseUnitNo, parseSoldDeals, parseUnitsFix } from '../m3-units-deals.mjs'

const NOW = new Date('2026-12-18T00:00:00Z')
const lists = {
  unitStatuses: [{ id: 'Available', locked: false }, { id: 'Booked', locked: true }, { id: 'Sold', locked: true }],
  dealStages: [{ id: 'Enquiry', countsAsBooking: false }, { id: 'Token Paid', countsAsBooking: true }, { id: 'Agreement', countsAsBooking: true }],
}
const doc = (id, data) => ({ id, data })
const baseData = (over = {}) => ({
  units: [
    doc('51', { unitNo: '51', status: 'Sold', project: 'RP', plotArea: 1500, dimension: '30 X 50', facing: 'East' }),
    doc('52', { unitNo: '52', status: 'Available', project: 'RP' }),
    doc('51-52', { unitNo: '51/52', status: 'Available', project: 'RP' }),
    doc('7', { unitNo: '7', status: 'Booked', project: 'RP' }),
    doc('8', { unitNo: '8', status: 'Sold', project: 'RP', plotArea: 1200, dimension: '30 X 40', facing: 'North', dealId: 'D-8-L2' }),
  ],
  leads: [
    doc('L1', { name: 'Asha', phone: '9876543210', exec: 'Ravi', execEmail: 'Ravi@X.com', status: 'sm-sold', remarks: 'Bought villa 51 last week' }),
    doc('L2', { name: 'Bala', status: 'sm-sold', remarks: '' }),
    doc('L3', { name: 'Chitra', status: 'pre-fresh', remarks: 'asked about 7' }),
    doc('L4', { name: 'Dev', status: 'sm-sold' }),
  ],
  deals: [doc('D-8-L2', { unitId: '8', stage: 'Token Paid' })],
  activities: [doc('A1', { lead_id: 'L4', body: 'Paid token for Villa 7' })],
  leadSettings: [{ id: 'sm-sold', label: 'Sold', isFinal: true }],
  ...over,
})
const priceUnit = unit => (unit.plotArea ? 9_000_000 : null)
const opts = (over = {}) => ({ lists, priceUnit, now: NOW, ...over })
const named = writes => Object.fromEntries(writes.map(w => [(w.update?.name ?? w.delete).split('/documents/')[1], w.update ? fromFields(w.update.fields) : 'DELETE']))

describe('helpers', () => {
  it('unit normalisation matches M0', () => expect(normaliseUnitNo('A 1/2 & B')).toBe('a1-2-b'))
  it('parses the optional CSVs, with quotes', () => {
    expect(parseUnitsFix('unitNo,dimension,facing,plotArea,action\n51,30 X 50,East,1500,keep\n"5,2",,,,delete\n')).toEqual([
      { unitNo: '51', dimension: '30 X 50', facing: 'East', plotArea: '1500', action: 'keep' },
      { unitNo: '5,2', dimension: '', facing: '', plotArea: '', action: 'delete' },
    ])
    expect(parseSoldDeals('unitNo,leadId,stage,price\n7,L3,Agreement,\n')[0]).toMatchObject({ unitNo: '7', leadId: 'L3', stage: 'Agreement' })
  })
  it('candidate leads need the whole unit number in their notes and a sold-like status', () => {
    const data = baseData()
    const sold = status => status === 'sm-sold'
    expect(candidateLeads({ unitNo: '51' }, data.leads, new Map(), sold).map(c => c.leadId)).toEqual(['L1'])
    expect(candidateLeads({ unitNo: '5' }, data.leads, new Map(), sold)).toEqual([])
    expect(candidateLeads({ unitNo: '7' }, data.leads, new Map([['L4', ['Paid token for Villa 7']]]), sold).map(c => c.leadId)).toEqual(['L4'])
  })
})

describe('dry-run report', () => {
  const { report } = buildPlan(baseData(), opts())
  it('reports the 51/52 duplicates with statuses and links', () => {
    const group = report.duplicates.find(item => item.token === '51')
    expect(group.units.map(unit => unit.unitNo).sort()).toEqual(['51', '51/52'])
    expect(report.duplicates.some(item => item.token === '52')).toBe(true)
  })
  it('reports sold units missing area, dimension, facing or price, and those without deals', () => {
    expect(report.soldMissingFields).toContainEqual({ id: '7', unitNo: '7', missing: ['plotArea', 'dimension', 'facing', 'price'] })
    expect(report.soldMissingFields.find(item => item.id === '51')).toBeUndefined()
    expect(report.soldWithoutDeal.map(item => item.unitNo).sort()).toEqual(['51', '7'])
  })
  it('lists candidate buyer leads per sold unit', () => {
    expect(report.candidates['51'].map(item => item.leadId)).toEqual(['L1'])
    expect(report.candidates['7'].map(item => item.leadId)).toEqual(['L4'])
  })
})

describe('apply plan', () => {
  it('creates a legacy deal per sold unit without one, priced from the rate card, and links the unit', () => {
    const { writes, report } = buildPlan(baseData(), opts())
    const docs = named(writes)
    expect(docs['crm_deals/D-51-unknown']).toMatchObject({ unitId: '51', value: 9_000_000, stage: 'Token Paid', needsVerification: true, legacy: true, leadId: '', execEmail: '' })
    expect(docs['crm_deals/D-7-unknown']).toMatchObject({ value: 0 })
    expect(docs['crm_units/51']).toEqual({ dealId: 'D-51-unknown' })
    expect(writes.find(w => w.update.name.endsWith('crm_units/51')).updateMask).toEqual({ fieldPaths: ['dealId'] })
    expect(report.applied.deals.find(d => d.dealId === 'D-7-unknown').priceSource).toBe('none')
    expect(docs['crm_deals/D-8-L2']).toBeUndefined()
  })

  it('uses the CSV lead, stage and price, and takes the lead\'s lower-case execEmail', () => {
    const { writes } = buildPlan(baseData(), opts({ soldDeals: [{ unitNo: '51', leadId: 'L1', stage: 'Agreement', price: '8500000' }] }))
    expect(named(writes)['crm_deals/D-51-L1']).toMatchObject({ customer: 'Asha', exec: 'Ravi', execEmail: 'ravi@x.com', stage: 'Agreement', value: 8_500_000, leadId: 'L1' })
  })

  it('is idempotent: once deals exist and units are linked, nothing is planned', () => {
    const first = buildPlan(baseData(), opts())
    const docs = named(first.writes)
    const data = baseData()
    data.deals.push(doc('D-51-unknown', docs['crm_deals/D-51-unknown']), doc('D-7-unknown', docs['crm_deals/D-7-unknown']))
    data.units.find(unit => unit.id === '51').data.dealId = 'D-51-unknown'
    data.units.find(unit => unit.id === '7').data.dealId = 'D-7-unknown'
    expect(buildPlan(data, opts()).writes).toEqual([])
  })

  it('units-fix.csv: keep patches only the given fields, delete and merge-into remove the extra unit', () => {
    const fix = parseUnitsFix('unitNo,dimension,facing,plotArea,action\n52,30 X 40,West,1200,keep\n51/52,,,,delete\n')
    const docs = named(buildPlan(baseData(), opts({ unitsFix: fix })).writes)
    expect(docs['crm_units/52']).toEqual({ dimension: '30 X 40', facing: 'West', plotArea: 1200 })
    expect(docs['crm_units/51-52']).toBe('DELETE')
    const merged = named(buildPlan(baseData({ deals: [doc('D-52-x', { unitId: '52' })] }), opts({ unitsFix: parseUnitsFix('unitNo,dimension,facing,plotArea,action\n52,,,,merge-into=51\n') })).writes)
    expect(merged['crm_units/52']).toBe('DELETE')
    expect(merged['crm_deals/D-52-x']).toEqual({ unitId: '51', unit: '51' })
  })

  it('refuses to delete a unit that has a deal', () => {
    const { report, writes } = buildPlan(baseData(), opts({ unitsFix: parseUnitsFix('unitNo,dimension,facing,plotArea,action\n8,,,,delete\n') }))
    expect(report.applied.skipped).toEqual([{ unitNo: '8', reason: 'has a deal; use merge-into' }])
    expect(named(writes)['crm_units/8']).toBeUndefined()
  })

  it('works with no inputs and no sold units', () => {
    const { report, writes } = buildPlan(baseData({ units: [doc('1', { unitNo: '1', status: 'Available' })] }), opts())
    expect(writes).toEqual([])
    expect(report.soldWithoutDeal).toEqual([])
  })
})

describe('--mock placeholders', () => {
  const data = () => baseData({ units: [
    doc('51', { unitNo: '51', status: 'Sold', plotArea: 1500, dimension: '30 X 50', facing: 'East' }),
    doc('60', { unitNo: '60', status: 'Available', plotArea: 1200, dimension: '30 X 40' }),
    doc('61', { unitNo: '61', status: 'Available', plotArea: 1200, dimension: '30 X 40' }),
    doc('62', { unitNo: '62', status: 'Available', plotArea: 1500, dimension: '30 X 50' }),
    doc('7', { unitNo: '7', status: 'Sold', project: 'RP' }),
  ], deals: [], leads: [] })
  const priced = unit => (Number(unit.plotArea) > 0 ? Number(unit.plotArea) * 6000 : null)

  it('fills a sold unit with the median area, its usual dimension and TBC facing, marked placeholder', () => {
    const docs = named(buildPlan(data(), opts({ mock: true, priceUnit: priced })).writes)
    expect(docs['crm_units/7']).toEqual({ plotArea: 1350, dimension: 'TBC', facing: 'TBC', placeholder: true, dealId: 'D-7-unknown' })
    expect(docs['crm_units/51'].placeholder).toBeUndefined()
  })

  it('takes the usual dimension of units with that area when there is one', () => {
    const units = data().units
    expect(mockUnitFields(units[4], units.slice(0, 3))).toEqual({ plotArea: 1200, dimension: '30 X 40', facing: 'TBC' })
  })

  it('creates a placeholder deal for an unknown buyer at the rate-card price of the filled unit', () => {
    const docs = named(buildPlan(data(), opts({ mock: true, priceUnit: priced })).writes)
    expect(docs['crm_deals/D-7-unknown']).toMatchObject({ customer: 'To be confirmed', phone: '', leadId: '', value: 1350 * 6000, stage: 'Token Paid', needsVerification: true, legacy: true, placeholder: true })
  })

  it('without --mock nothing is filled and the deal has no placeholder flag', () => {
    const docs = named(buildPlan(data(), opts({ priceUnit: priced })).writes)
    expect(docs['crm_units/7']).toEqual({ dealId: 'D-7-unknown' })
    expect(docs['crm_deals/D-7-unknown']).toMatchObject({ customer: '', value: 0 })
    expect(docs['crm_deals/D-7-unknown'].placeholder).toBeUndefined()
  })

  it('a buyer from the CSV is real data: not a placeholder deal', () => {
    const leads = [doc('L1', { name: 'Asha', phone: '9876543210' })]
    const docs = named(buildPlan({ ...data(), leads }, opts({ mock: true, priceUnit: priced, soldDeals: [{ unitNo: '7', leadId: 'L1' }] })).writes)
    expect(docs['crm_deals/D-7-L1']).toMatchObject({ customer: 'Asha' })
    expect(docs['crm_deals/D-7-L1'].placeholder).toBeUndefined()
  })
})
