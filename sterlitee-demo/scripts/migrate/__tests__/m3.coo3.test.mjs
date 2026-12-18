import { describe, expect, it } from 'vitest'
import { fromFields } from '../lib.mjs'
import { buildPlan, candidateLeads } from '../m3-units-deals.mjs'
import { freshDefaultLists, sanitizeLists } from '../../../functions/src/crm/listsLib'

// M3 edge cases: one legacy deal per sold unit without a deal, stage default, idempotency, delete refused when linked.
const NOW = new Date('2026-12-18T00:00:00Z')
const lists = sanitizeLists(undefined)
const unit = (id, data) => ({ id, data: { unitNo: id, status: 'Sold', plotArea: 1500, dimension: '30 X 50', facing: 'East', project: 'RP', ...data } })
const plan = (data, options = {}) => buildPlan({ units: [], leads: [], deals: [], activities: [], leadSettings: [], ...data }, { lists, now: NOW, ...options })
const dealWrites = writes => writes.filter(w => w.update?.name.includes('/crm_deals/') && !w.updateMask).map(w => fromFields(w.update.fields))

describe('M3 deals for sold units', () => {
  it('a Sold and a Booked unit without a deal each get one legacy, needsVerification deal at the rate-card price', () => {
    const result = plan({ units: [unit('7'), unit('8', { status: 'Booked' }), unit('9', { status: 'Available' })] }, { priceUnit: () => 9_000_000 })
    const deals = dealWrites(result.writes)
    expect(deals.map(d => d.unitId).sort()).toEqual(['7', '8'])
    for (const deal of deals) expect(deal).toMatchObject({ legacy: true, needsVerification: true, value: 9_000_000, leadId: '' })
    expect(result.report.applied.deals.every(d => d.priceSource === 'rate card')).toBe(true)
  })

  it('stage defaults to the first countsAsBooking stage', () => {
    const [deal] = dealWrites(plan({ units: [unit('7')] }).writes)
    expect(deal.stage).toBe(lists.dealStages.find(stage => stage.countsAsBooking).id)
  })

  it('stage default follows a custom stage order', () => {
    const custom = freshDefaultLists()
    custom.dealStages = [...custom.dealStages].reverse()
    const sanitised = sanitizeLists(custom)
    const [deal] = dealWrites(plan({ units: [unit('7')] }, { lists: sanitised }).writes)
    expect(deal.stage).toBe(sanitised.dealStages.find(stage => stage.countsAsBooking).id)
  })

  it('csv price and stage win over the rate card; csv lead fills customer and execEmail lower-cased', () => {
    const leads = [{ id: 'L1', data: { name: ' Asha ', phone: '9876543210', exec: 'Ravi', execEmail: 'Ravi@X.com', status: 'sm-sold' } }]
    const [deal] = dealWrites(plan({ units: [unit('7')], leads }, { priceUnit: () => 1, soldDeals: [{ unitNo: '7', leadId: 'L1', stage: 'Agreement', price: '12500000' }] }).writes)
    expect(deal).toMatchObject({ customer: 'Asha', execEmail: 'ravi@x.com', stage: 'Agreement', value: 12_500_000, leadId: 'L1', id: 'D-7-L1' })
  })

  it('unknown price: value 0, reported as missing price', () => {
    const result = plan({ units: [unit('7')] })
    expect(dealWrites(result.writes)[0].value).toBe(0)
    expect(result.report.soldMissingFields[0].missing).toContain('price')
  })

  it('unit with a deal (by unitId) or a valid dealId gets none', () => {
    const result = plan({ units: [unit('7'), unit('8', { dealId: 'D-x' })], deals: [{ id: 'D-a', data: { unitId: '7' } }, { id: 'D-x', data: { unitId: 'zzz' } }] })
    expect(dealWrites(result.writes)).toEqual([])
  })

  it('unit pointing at a deal that no longer exists gets a new deal', () => {
    expect(dealWrites(plan({ units: [unit('7', { dealId: 'D-gone' })] }).writes)).toHaveLength(1)
  })

  it('the unit is patched with the new dealId', () => {
    const result = plan({ units: [unit('7')] })
    const patch = result.writes.find(w => w.update?.name.endsWith('crm_units/7'))
    expect(patch.updateMask.fieldPaths).toEqual(['dealId'])
    expect(fromFields(patch.update.fields).dealId).toBe('D-7-unknown')
  })

  it('idempotent: a second run over the result writes nothing', () => {
    const units = [unit('7'), unit('8', { status: 'Booked' })]
    const first = plan({ units })
    const deals = dealWrites(first.writes).map(d => ({ id: d.id, data: d }))
    const patched = units.map(u => ({ id: u.id, data: { ...u.data, dealId: `D-${u.id}-unknown` } }))
    expect(plan({ units: patched, deals }).writes).toEqual([])
  })
})

describe('M3 delete refused when the unit has a deal', () => {
  it('delete of a unit with a deal (by unitId) is skipped', () => {
    const result = plan({ units: [unit('51/52')], deals: [{ id: 'D1', data: { unitId: '51/52' } }] }, { unitsFix: [{ unitNo: '51 / 52', action: 'delete' }] })
    expect(result.writes.some(w => w.delete)).toBe(false)
    expect(result.report.applied.skipped[0].reason).toMatch(/has a deal/)
  })

  it('delete of a unit with only a dealId is skipped', () => {
    const result = plan({ units: [unit('9', { status: 'Available', dealId: 'D9' })] }, { unitsFix: [{ unitNo: '9', action: 'delete' }] })
    expect(result.writes.some(w => w.delete)).toBe(false)
  })

  it('delete of a free unit is written', () => {
    const result = plan({ units: [unit('9', { status: 'Available' })] }, { unitsFix: [{ unitNo: '9', action: 'delete' }] })
    expect(result.writes.filter(w => w.delete)).toHaveLength(1)
  })

  it('a deleted Sold unit does not also get a deal', () => {
    const result = plan({ units: [unit('9')] }, { unitsFix: [{ unitNo: '9', action: 'delete' }] })
    expect(dealWrites(result.writes)).toEqual([])
  })

  it('merge-into moves the deals and fills only empty target fields', () => {
    const units = [unit('51', { status: 'Available', plotArea: 1492, facing: 'North' }), unit('51/52', { plotArea: 0, facing: 'East' })]
    const result = plan({ units, deals: [{ id: 'D1', data: { unitId: '51' } }] }, { unitsFix: [{ unitNo: '51', action: 'merge-into=51/52' }] })
    const target = fromFields(result.writes.find(w => w.update?.name.endsWith('crm_units/51/52') || w.update?.name.endsWith('crm_units/51%2F52'))?.update.fields ?? {})
    expect(target.plotArea).toBe(1492)
    expect(target.facing).toBeUndefined()
    const moved = result.writes.find(w => w.update?.name.endsWith('crm_deals/D1'))
    expect(fromFields(moved.update.fields).unitId).toBe('51/52')
  })

  it('merge into itself is refused', () => {
    const result = plan({ units: [unit('7')] }, { unitsFix: [{ unitNo: '7', action: 'merge-into=7' }] })
    expect(result.writes.some(w => w.delete)).toBe(false)
  })
})

describe('M3 candidateLeads', () => {
  const leads = [{ id: 'L1', data: { status: 'sm-sold', remarks: 'Booked villa 151' } }, { id: 'L2', data: { status: 'sm-sold', notes: 'took 51/52' } }]
  it('"51" does not match "151"', () => expect(candidateLeads({ unitNo: '51' }, leads, new Map(), s => s === 'sm-sold').map(c => c.leadId)).toEqual(['L2']))
  it('regex characters in unitNo are safe', () => expect(() => candidateLeads({ unitNo: '5(1' }, leads, new Map(), () => true)).not.toThrow())
})
