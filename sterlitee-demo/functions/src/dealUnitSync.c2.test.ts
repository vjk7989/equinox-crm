import { beforeEach, describe, expect, it, vi } from 'vitest'

// Same in-memory Firestore fake as dealUnitSync.test.ts, plus support for several units.
const fake = vi.hoisted(() => {
  type Data = Record<string, unknown>
  const docs = new Map<string, Data>()
  const updates: { path: string; patch: Data }[] = []
  const ref = (path: string) => ({
    get: async () => ({ data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) }),
    update: async (patch: Data) => {
      if (!docs.has(path)) throw new Error(`NOT_FOUND ${path}`)
      updates.push({ path, patch })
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
const { sanitizeLists } = await import('./crm/listsLib')

// fire() also mirrors the deal document into the fake store, as Firestore would before the trigger runs.
const fire = async (before: unknown, after: unknown, dealId = 'D1') => {
  if (after) fake.docs.set(`crm_deals/${dealId}`, structuredClone(after) as Record<string, unknown>)
  else fake.docs.delete(`crm_deals/${dealId}`)
  await fake.handler!({ params: { dealId }, data: { before: { data: () => before ?? undefined }, after: { data: () => after ?? undefined } } })
}
const deal = (stage: string, extra: Record<string, unknown> = {}) => ({ stage, unitId: 'U1', ...extra })
const unit = (id = 'U1') => fake.docs.get(`crm_units/${id}`)
const settings = (dealStages: unknown[], extra: Record<string, unknown> = {}) => fake.docs.set('shared_documents/crm_settings', { doc: { lists: { dealStages, ...extra } } })

beforeEach(() => {
  fake.docs.clear()
  fake.updates.length = 0
  fake.docs.set('crm_units/U1', { status: 'Available' })
  fake.docs.set('crm_units/U2', { status: 'Available' })
})

describe('stage -> villa status (AC: defaults)', () => {
  it('a deal created directly at Registration sells the villa', async () => {
    await fire(null, deal('Registration'))
    expect(unit()).toMatchObject({ status: 'Sold', dealId: 'D1', updatedBy: 'system:deal-sync', updated: '__ts' })
  })

  it.each(['Enquiry', 'Site Visit', 'Negotiation'])('created at %s leaves the villa untouched', async stage => {
    await fire(null, deal(stage))
    expect(fake.updates).toEqual([])
  })

  it('moving backwards Registration -> Token Paid puts the villa back to Booked', async () => {
    await fire(null, deal('Registration'))
    await fire(deal('Registration'), deal('Token Paid'))
    expect(unit()).toMatchObject({ status: 'Booked', dealId: 'D1' })
  })

  it('moving back to an unmapped stage (Registration -> Negotiation) leaves the villa as it was', async () => {
    await fire(null, deal('Registration'))
    fake.updates.length = 0
    await fire(deal('Registration'), deal('Negotiation'))
    expect(fake.updates).toEqual([])
    expect(unit()).toMatchObject({ status: 'Sold', dealId: 'D1' })
  })

  it('no settings document means the default mapping applies', async () => {
    await fire(deal('Agreement'), deal('Possession'))
    expect(unit()).toMatchObject({ status: 'Sold' })
  })
})

describe('idempotency (AC: no write when nothing differs)', () => {
  it('villa already at the target status and held by this deal: no write, even on a stage change', async () => {
    fake.docs.set('crm_units/U1', { status: 'Booked', dealId: 'D1' })
    await fire(deal('Token Paid'), deal('Agreement'))
    expect(fake.updates).toEqual([])
  })

  it('villa at the right status but with no dealId gets the dealId written', async () => {
    fake.docs.set('crm_units/U1', { status: 'Booked' })
    await fire(deal('Negotiation'), deal('Token Paid'))
    expect(unit()).toMatchObject({ status: 'Booked', dealId: 'D1' })
    expect(fake.updates).toHaveLength(1)
  })

  it('a lost deal edited again (still lost) does nothing', async () => {
    fake.docs.set('crm_units/U1', { status: 'Booked', dealId: 'D1' })
    await fire(deal('Token Paid', { status: 'Lost' }), deal('Token Paid', { status: 'Lost', note: 'x' }))
    expect(fake.updates).toEqual([])
  })

  it('deleting an already-lost deal does nothing more', async () => {
    fake.docs.set('crm_units/U1', { status: 'Available' })
    await fire(deal('Token Paid', { status: 'Lost' }), null)
    expect(fake.updates).toEqual([])
  })
})

describe('ownership (AC: never take over another deal\'s villa; take over one with no dealId)', () => {
  it('a villa with an empty-string dealId counts as free', async () => {
    fake.docs.set('crm_units/U1', { status: 'Available', dealId: '' })
    await fire(null, deal('Token Paid'))
    expect(unit()).toMatchObject({ status: 'Booked', dealId: 'D1' })
  })

  it('a second deal reaching Token Paid on a held villa does not write', async () => {
    fake.docs.set('crm_units/U1', { status: 'Booked', dealId: 'D1' })
    fake.docs.set('crm_deals/D1', deal('Token Paid'))
    await fire(deal('Negotiation'), deal('Token Paid'), 'D2')
    expect(fake.updates).toEqual([])
  })
})

describe('unitId edge cases', () => {
  it.each([['missing', {}], ['empty', { unitId: '' }], ['non-string', { unitId: 42 }]])('unitId %s: no read of a villa, no write, no throw', async (_name, extra) => {
    await expect(fire(null, { stage: 'Token Paid', ...extra })).resolves.toBeUndefined()
    expect(fake.updates).toEqual([])
  })

  it('a unitId that points at no villa does not throw or create one', async () => {
    await expect(fire(null, deal('Token Paid', { unitId: 'NOPE' }))).resolves.toBeUndefined()
    expect(fake.docs.has('crm_units/NOPE')).toBe(false)
  })

  it('a deleted deal whose villa no longer exists does not throw', async () => {
    await expect(fire(deal('Token Paid', { unitId: 'NOPE' }), null)).resolves.toBeUndefined()
  })

  it('moving a booked deal to another villa books the new villa', async () => {
    await fire(null, deal('Token Paid'))
    await fire(deal('Token Paid'), deal('Token Paid', { unitId: 'U2' }))
    expect(unit('U2')).toMatchObject({ status: 'Booked', dealId: 'D1' })
  })

  it('moving a booked deal to another villa releases the old one', async () => {
    await fire(null, deal('Token Paid'))
    await fire(deal('Token Paid'), deal('Token Paid', { unitId: 'U2' }))
    expect(unit('U1')).toMatchObject({ status: 'Available' })
    expect(unit('U1')).not.toHaveProperty('dealId')
  })

  it('clearing unitId on a booked deal releases the villa', async () => {
    await fire(null, deal('Token Paid'))
    await fire(deal('Token Paid'), deal('Token Paid', { unitId: '' }))
    expect(unit('U1')).toMatchObject({ status: 'Available' })
  })
})

describe('release (AC: Lost/Cancelled any case, deleted)', () => {
  beforeEach(() => fake.docs.set('crm_units/U1', { status: 'Sold', dealId: 'D1' }))

  it.each(['lost', 'LOST', 'Lost', 'cancelled', 'CANCELLED', 'Cancelled'])('status %s releases', async status => {
    await fire(deal('Registration'), deal('Registration', { status }))
    expect(unit()).toMatchObject({ status: 'Available', updatedBy: 'system:deal-sync' })
    expect(unit()).not.toHaveProperty('dealId')
  })

  it('status with surrounding spaces (" lost ") releases', async () => {
    await fire(deal('Registration'), deal('Registration', { status: ' lost ' }))
    expect(unit()).toMatchObject({ status: 'Available' })
  })

  it('other statuses (Won, Open, empty) do not release', async () => {
    for (const status of ['Won', 'Open', '']) await fire(deal('Registration'), deal('Registration', { status }))
    expect(fake.updates).toEqual([])
  })

  it('a released villa that is already Available with a stale dealId is left alone', async () => {
    fake.docs.set('crm_units/U1', { status: 'Available', dealId: 'D1' })
    await fire(deal('Token Paid'), null)
    expect(fake.updates).toEqual([])
  })

  it('a villa with no dealId (legacy) is not released by a deleted deal', async () => {
    fake.docs.set('crm_units/U1', { status: 'Sold' })
    await fire(deal('Registration'), null)
    expect(fake.updates).toEqual([])
  })

  it('another deal on the same villa that is itself lost does not block release', async () => {
    fake.docs.set('crm_deals/D2', deal('Token Paid', { status: 'cancelled' }))
    await fire(deal('Registration'), null)
    expect(unit()).toMatchObject({ status: 'Available' })
  })

  it('a deal revived from Lost back to Token Paid books the villa again', async () => {
    fake.docs.set('crm_units/U1', { status: 'Available' })
    await fire(deal('Token Paid', { status: 'Lost' }), deal('Token Paid', { status: 'Open' }))
    expect(unit()).toMatchObject({ status: 'Booked', dealId: 'D1' })
  })

  it('two deals on one villa, holder lost while the other is live: the villa passes to the live deal, unmapped stage keeps the status', async () => {
    fake.docs.set('crm_deals/D2', deal('Negotiation'))
    await fire(deal('Registration'), deal('Registration', { status: 'Lost' }))
    expect(unit()).toMatchObject({ status: 'Sold', dealId: 'D2', updatedBy: 'system:deal-sync' })
    await fire(deal('Negotiation'), deal('Agreement'), 'D2')
    expect(unit()).toMatchObject({ status: 'Booked', dealId: 'D2' })
  })

  it('holder deleted while another live deal is at Token Paid: villa passes with that stage\'s status', async () => {
    fake.docs.set('crm_deals/D2', deal('Token Paid'))
    await fire(deal('Registration'), null)
    expect(unit()).toMatchObject({ status: 'Booked', dealId: 'D2' })
  })

  it('holder cancelled: the heir is a live deal, never a lost one', async () => {
    fake.docs.set('crm_deals/D2', deal('Agreement', { status: 'Lost' }))
    fake.docs.set('crm_deals/D3', deal('Possession'))
    await fire(deal('Registration'), deal('Registration', { status: 'CANCELLED' }))
    expect(unit()).toMatchObject({ status: 'Sold', dealId: 'D3' })
  })

  it('release never sets anything except Available', async () => {
    await fire(deal('Registration'), null)
    const patch = fake.updates[0].patch
    expect(patch.status).toBe('Available')
    expect(patch.dealId).toBe('__delete')
  })
})

describe('admin mapping (AC: admin-editable)', () => {
  it('renaming a stage label keeps the mapping, because the deal stores the stage id', async () => {
    settings([{ id: 'Token Paid', label: 'Token received', unitStatus: 'Booked' }])
    await fire(deal('Negotiation'), deal('Token Paid'))
    expect(unit()).toMatchObject({ status: 'Booked' })
  })

  it('a deal storing the renamed label instead of the id is not matched', async () => {
    settings([{ id: 'Token Paid', label: 'Token received', unitStatus: 'Booked' }])
    await fire(deal('Negotiation'), deal('Token received'))
    expect(fake.updates).toEqual([])
  })

  it('a custom stage mapped to Hold sets Hold', async () => {
    settings([{ id: 'c-blocked', label: 'Blocked', unitStatus: 'Hold' }])
    await fire(null, deal('c-blocked'))
    expect(unit()).toMatchObject({ status: 'Hold', dealId: 'D1' })
  })

  it('a hidden (inactive) stage still applies its mapping', async () => {
    settings([{ id: 'Agreement', label: 'Agreement', active: false, unitStatus: 'Booked' }])
    await fire(deal('Token Paid'), deal('Agreement'))
    expect(unit()).toMatchObject({ status: 'Booked' })
  })

  it('a cleared mapping (stored \'\') leaves the villa untouched', async () => {
    settings([{ id: 'Possession', label: 'Possession', unitStatus: '' }])
    await fire(deal('Registration'), deal('Possession'))
    expect(fake.updates).toEqual([])
  })

  it('stored stages without unitStatus fall back to defaults', async () => {
    settings([{ id: 'Registration', label: 'Registration' }])
    await fire(deal('Agreement'), deal('Registration'))
    expect(unit()).toMatchObject({ status: 'Sold' })
  })

  it('a stage mapped to a hidden unit status still writes that status (sanitizer keeps it)', async () => {
    settings([{ id: 'Agreement', label: 'Agreement', unitStatus: 'Not released' }], { unitStatuses: [{ id: 'Not released', label: 'Not released', active: false }] })
    await fire(deal('Token Paid'), deal('Agreement'))
    expect(unit()).toMatchObject({ status: 'Not released', dealId: 'D1' })
  })

  it('a stage mapped to Available releases the villa: status Available, dealId cleared', async () => {
    settings([{ id: 'Agreement', label: 'Agreement', unitStatus: 'Available' }])
    fake.docs.set('crm_units/U1', { status: 'Booked', dealId: 'D1' })
    await fire(deal('Token Paid'), deal('Agreement'))
    expect(unit()).toMatchObject({ status: 'Available', updatedBy: 'system:deal-sync' })
    expect(unit()).not.toHaveProperty('dealId')
  })

  it('a stage mapped to Available on a villa already Available with no dealId does not write', async () => {
    settings([{ id: 'Agreement', label: 'Agreement', unitStatus: 'Available' }])
    await fire(deal('Token Paid'), deal('Agreement'))
    expect(fake.updates).toEqual([])
  })

  it('a stage mapped to Available never releases a villa held by another deal', async () => {
    settings([{ id: 'Agreement', label: 'Agreement', unitStatus: 'Available' }])
    fake.docs.set('crm_units/U1', { status: 'Booked', dealId: 'D2' })
    await fire(deal('Token Paid'), deal('Agreement'))
    expect(fake.updates).toEqual([])
  })
})

describe('sanitizer edges', () => {
  const map = (lists: unknown) => Object.fromEntries(sanitizeLists(lists).dealStages.map(stage => [stage.id, stage.unitStatus]))

  it.each([null, 'junk', [], { dealStages: 'junk' }])('damaged lists %j give the defaults', raw => {
    expect(map(raw)).toEqual({ Enquiry: '', 'Site Visit': '', Negotiation: '', 'Token Paid': 'Booked', Agreement: 'Booked', Registration: 'Sold', Possession: 'Sold' })
  })

  it('a non-string unitStatus on a built-in stage falls back to its default', () => {
    expect(map({ dealStages: [{ id: 'Agreement', label: 'Agreement', unitStatus: 5 }, { id: 'Possession', label: 'Possession', unitStatus: null }] })).toMatchObject({ Agreement: 'Booked', Possession: 'Sold' })
  })

  it('a custom stage without unitStatus is unchanged (\'\')', () => {
    expect(map({ dealStages: [{ id: 'c-blocked', label: 'Blocked' }] })['c-blocked']).toBe('')
  })

  it('status ids are case-sensitive: "booked" is unknown and clears', () => {
    expect(map({ dealStages: [{ id: 'Agreement', label: 'Agreement', unitStatus: 'booked' }] }).Agreement).toBe('')
  })

  it('a custom unit status can be targeted', () => {
    expect(map({ unitStatuses: [{ id: 'c-mortgage', label: 'Mortgage' }], dealStages: [{ id: 'c-blocked', label: 'Blocked', unitStatus: 'c-mortgage' }] })['c-blocked']).toBe('c-mortgage')
  })

  it('a mapping to a custom unit status that was deleted clears', () => {
    expect(map({ unitStatuses: [], dealStages: [{ id: 'c-blocked', label: 'Blocked', unitStatus: 'c-mortgage' }] })['c-blocked']).toBe('')
  })

  it('a hidden unit status stays a valid target', () => {
    expect(map({ unitStatuses: [{ id: 'Hold', label: 'Hold', active: false }], dealStages: [{ id: 'Agreement', label: 'Agreement', unitStatus: 'Hold' }] }).Agreement).toBe('Hold')
  })
})
