import { beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => {
  type Data = Record<string, unknown>
  const docs = new Map<string, Data>()
  const updates: string[] = []
  const ref = (path: string) => ({
    get: async () => ({ data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) }),
    update: async (patch: Data) => {
      updates.push(path)
      const next = { ...docs.get(path) }
      for (const [key, value] of Object.entries(patch)) if (value === '__delete') delete next[key]; else next[key] = value
      docs.set(path, next)
    },
  })
  const collection = () => ({ where: (field: string, _op: string, value: unknown) => ({ get: async () => ({ docs: [...docs.entries()].filter(([path, data]) => path.startsWith('crm_deals/') && data[field] === value).map(([path, data]) => ({ id: path.split('/')[1], data: () => data })) }) }) })
  return { docs, updates, db: { doc: ref, collection }, handler: null as null | ((event: unknown) => Promise<void>) }
})

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => '__ts', delete: () => '__delete' } }))
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentWritten: (_path: string, handler: (event: unknown) => Promise<void>) => { fake.handler = handler; return handler } }))

await import('./dealUnitSync')

const fire = (before: unknown, after: unknown, dealId = 'D1') =>
  fake.handler!({ params: { dealId }, data: { before: { data: () => before ?? undefined }, after: { data: () => after ?? undefined } } })
const deal = (stage: string, extra: Record<string, unknown> = {}) => ({ stage, unitId: 'U1', ...extra })
const unit = () => fake.docs.get('crm_units/U1')

beforeEach(() => {
  fake.docs.clear()
  fake.updates.length = 0
  fake.docs.set('crm_units/U1', { status: 'Available' })
})

describe('dealUnitStatus', () => {
  it.each([['Token Paid', 'Booked'], ['Agreement', 'Booked'], ['Registration', 'Sold'], ['Possession', 'Sold']])('%s -> %s', async (stage, status) => {
    await fire(deal('Negotiation'), deal(stage))
    expect(unit()).toMatchObject({ status, dealId: 'D1', updatedBy: 'system:deal-sync' })
  })

  it('earlier stages leave the villa alone', async () => {
    await fire(null, deal('Site Visit'))
    expect(fake.updates).toEqual([])
  })

  it('is idempotent on replay and ignores edits that keep the stage', async () => {
    await fire(deal('Negotiation'), deal('Token Paid'))
    await fire(deal('Negotiation'), deal('Token Paid'))
    await fire(deal('Token Paid'), deal('Token Paid', { value: 5 }))
    expect(fake.updates.length).toBe(1)
  })

  it('never touches a villa held by another deal', async () => {
    fake.docs.set('crm_units/U1', { status: 'Booked', dealId: 'D2' })
    await fire(deal('Negotiation'), deal('Registration'))
    expect(fake.updates).toEqual([])
  })

  it('a legacy Sold villa with no dealId moves to Booked when its deal is at Token Paid', async () => {
    fake.docs.set('crm_units/U1', { status: 'Sold' })
    await fire(null, deal('Token Paid', { legacy: true }))
    expect(unit()).toMatchObject({ status: 'Booked', dealId: 'D1' })
  })

  it('the admin mapping is honoured, and an unknown status is ignored', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { lists: { dealStages: [{ id: 'Negotiation', label: 'Negotiation', unitStatus: 'Hold' }, { id: 'Agreement', label: 'Agreement', unitStatus: 'Nope' }] } } })
    await fire(deal('Enquiry'), deal('Negotiation'))
    expect(unit()).toMatchObject({ status: 'Hold' })
    fake.updates.length = 0
    await fire(deal('Negotiation'), deal('Agreement'))
    expect(fake.updates).toEqual([])
  })

  describe('release', () => {
    beforeEach(() => {
      fake.docs.set('crm_units/U1', { status: 'Booked', dealId: 'D1' })
      fake.docs.set('crm_deals/D1', deal('Token Paid', { status: 'Lost' }))
    })

    it('a lost deal releases its villa', async () => {
      await fire(deal('Token Paid'), deal('Token Paid', { status: 'Lost' }))
      expect(unit()).toEqual(expect.objectContaining({ status: 'Available', updatedBy: 'system:deal-sync' }))
      expect(unit()).not.toHaveProperty('dealId')
    })

    it('a deleted deal releases its villa; replay is a no-op', async () => {
      await fire(deal('Token Paid'), null)
      await fire(deal('Token Paid'), null)
      expect(fake.updates.length).toBe(1)
    })

    it('hands the villa to another active deal instead of releasing it', async () => {
      fake.docs.set('crm_deals/D2', deal('Enquiry'))
      await fire(deal('Token Paid'), deal('Token Paid', { status: 'Cancelled' }))
      expect(unit()).toMatchObject({ status: 'Booked', dealId: 'D2' })
    })

    it('does not release a villa that belongs to another deal', async () => {
      fake.docs.set('crm_units/U1', { status: 'Booked', dealId: 'D2' })
      await fire(deal('Token Paid'), null)
      expect(fake.updates).toEqual([])
    })
  })
})

describe('stage mapping sanitizing', () => {
  it('defaults map, an unknown status id becomes none, and a cleared mapping stays cleared', async () => {
    const { sanitizeLists } = await import('./crm/listsLib')
    const map = (lists: unknown) => Object.fromEntries(sanitizeLists(lists).dealStages.map(stage => [stage.id, stage.unitStatus]))
    expect(map(undefined)).toMatchObject({ Enquiry: '', 'Token Paid': 'Booked', Agreement: 'Booked', Registration: 'Sold', Possession: 'Sold' })
    expect(map({ dealStages: [{ id: 'Agreement', label: 'Agreement', unitStatus: 'Nope' }, { id: 'Possession', label: 'Possession', unitStatus: '' }] })).toMatchObject({ Agreement: '', Possession: '' })
  })
})
