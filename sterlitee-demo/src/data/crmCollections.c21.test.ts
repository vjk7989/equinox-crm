import { describe, expect, it, vi } from 'vitest'

vi.mock('firebase/firestore', () => ({ serverTimestamp: () => 'SERVER_TS' }))
vi.mock('../firebase', () => ({ db: {} }))

const { planChanges, rowsToDoc } = await import('./crmCollections')
const { RECORD_STORES } = await import('./records')

const unitRow = { project: 'Regal Park', unitNo: 'V-1', status: 'Available', plotArea: 100 }
const docOf = () => rowsToDoc('inventory', [{ id: 'v-1', data: unitRow }])

describe('C2.1 villa edits name the editor', () => {
  it('a unit update carries updatedBy for the price-history trigger', () => {
    const before = docOf()
    const plan = planChanges('inventory', before, RECORD_STORES.inventory.patch(before, 'v-1', { plotArea: 120, pricingReason: 'Survey' }), null, 'exec@example.com')
    expect(plan.updates[0].fields).toMatchObject({ plotArea: 120, pricingReason: 'Survey', updatedBy: 'exec@example.com' })
  })
  it('an unchanged unit writes nothing, not even updatedBy', () => {
    const before = docOf()
    expect(planChanges('inventory', before, before, null, 'exec@example.com').updates).toEqual([])
  })
})
