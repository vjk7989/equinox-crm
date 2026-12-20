import { beforeEach, describe, expect, it, vi } from 'vitest'
import { authed, createFake } from './phase4/testKit'

const fake = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import('./phase4/testKit').createFake> }))
vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.current!.db }))
vi.mock('firebase-admin/storage', () => ({ getStorage: () => ({ bucket: () => fake.current!.bucket }) }))
vi.mock('firebase-functions/v2/https', async () => (await import('./phase4/testKit')).httpsMock())
vi.mock('firebase-functions/v2/scheduler', async () => (await import('./phase4/testKit')).schedulerMock())
const mod = await import('./designChanges')

type Handler = (request: unknown) => Promise<Record<string, unknown>>
const run = (fn: unknown, data: unknown, auth = authed('acc@x.com')) => (fn as Handler)({ data, auth })
const portal = (id: string) => authed('buyer@x.com', { portalCustomerId: id })
const get = (path: string) => fake.current!.docs.get(path) as Record<string, unknown>

beforeEach(() => {
  fake.current = createFake()
  const { docs } = fake.current
  docs.set('allowlist/acc@x.com', { role: 'accounts' })
  docs.set('allowlist/exe@x.com', { role: 'executive' })
  docs.set('crm_bookings/B-D1', { number: 'N1', dealId: 'D1', unitId: 'u1', customerId: 'c1', projectId: 'palm', agreedValuePaise: 100, archived: false })
  docs.set('crm_customers/c1', { applicants: [{ name: 'Asha Rao' }], execEmail: 'Owner@x.com' })
  docs.set('crm_units/u1', { unitNo: 'V-7', project: 'palm' })
})

const requested = async () => (await run(mod.designChangeRequest, { bookingId: 'B-D1', request: 'Move the wall' }, portal('c1'))).id as string

describe('design change flow', () => {
  it('request -> quote document -> buyer approval -> Design change payment row on the atb track', async () => {
    const id = await requested()
    expect(get(`crm_design_changes/${id}`)).toMatchObject({ status: 'requested', customerId: 'c1', quotePaise: null, archived: false })
    const quote = await run(mod.designChangeQuote, { id, quoteRupees: 150000 })
    expect(quote).toMatchObject({ status: 'quoted', quotePaise: 15_000_000, documentId: 'B-D1_design-change-quote_v1' })
    expect(get('crm_documents/B-D1_design-change-quote_v1')).toMatchObject({ portalVisible: false })
    const approved = await run(mod.designChangeRespond, { id, decision: 'approve' }, portal('c1'))
    expect(approved).toMatchObject({ status: 'demanded', paymentId: `DC-${id}` })
    expect(get(`crm_payments/DC-${id}`)).toMatchObject({
      milestone: 'Design change', track: 'atb', amount: 150000, paid: 0, status: 'Due', dealId: 'D1', booking: 'V-7', customer: 'Asha Rao',
      execEmail: 'owner@x.com', bookingId: 'B-D1', customerId: 'c1', rowKey: 'design-change', needsCertification: false,
    })
    expect(get(`crm_design_changes/${id}`)).toMatchObject({ status: 'demanded', paymentId: `DC-${id}`, decidedBy: 'buyer@x.com' })
    expect((get(`crm_design_changes/${id}`).history as { action: string }[]).map(h => h.action)).toEqual(['requested', 'quoted', 'approved'])
  })

  it('a rejection adds no payment row and cannot be reversed', async () => {
    const id = await requested()
    await run(mod.designChangeQuote, { id, quoteRupees: 1000 })
    await run(mod.designChangeRespond, { id, decision: 'reject', note: 'too dear' }, portal('c1'))
    expect(get(`crm_design_changes/${id}`)).toMatchObject({ status: 'rejected' })
    expect(fake.current!.docs.has(`crm_payments/DC-${id}`)).toBe(false)
    await expect(run(mod.designChangeRespond, { id, decision: 'approve' }, portal('c1'))).rejects.toMatchObject({ code: 'failed-precondition' })
  })

  it('cannot approve twice or before a quote exists', async () => {
    const id = await requested()
    await expect(run(mod.designChangeRespond, { id, decision: 'approve' }, portal('c1'))).rejects.toMatchObject({ code: 'failed-precondition' })
    await run(mod.designChangeQuote, { id, quoteRupees: 1000 })
    await run(mod.designChangeRespond, { id, decision: 'approve' }, portal('c1'))
    await expect(run(mod.designChangeRespond, { id, decision: 'approve' }, portal('c1'))).rejects.toMatchObject({ code: 'failed-precondition' })
    await expect(run(mod.designChangeQuote, { id, quoteRupees: 2000 })).rejects.toMatchObject({ code: 'failed-precondition' })
  })

  it('checks roles and ownership', async () => {
    const id = await requested()
    await expect(run(mod.designChangeQuote, { id, quoteRupees: 1000 }, authed('exe@x.com'))).rejects.toMatchObject({ code: 'permission-denied' })
    await run(mod.designChangeQuote, { id, quoteRupees: 1000 })
    await expect(run(mod.designChangeRespond, { id, decision: 'approve' }, portal('c2'))).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(run(mod.designChangeRespond, { id, decision: 'approve' }, authed('exe@x.com'))).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(run(mod.designChangeRequest, { bookingId: 'B-D1', request: 'x' }, portal('c2'))).rejects.toMatchObject({ code: 'permission-denied' })
    // staff with the confirm role may record the buyer's decision for them
    await expect(run(mod.designChangeRespond, { id, decision: 'approve' }, authed('acc@x.com'))).resolves.toMatchObject({ status: 'demanded' })
  })

  it('refuses bad input: empty request, fractional or non-positive quote, unknown decision', async () => {
    await expect(run(mod.designChangeRequest, { bookingId: 'B-D1', request: ' ' })).rejects.toMatchObject({ code: 'invalid-argument' })
    const id = await requested()
    for (const quoteRupees of [0, -5, 10.5, '100', undefined]) await expect(run(mod.designChangeQuote, { id, quoteRupees })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(run(mod.designChangeRespond, { id, decision: 'maybe' }, portal('c1'))).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})

describe('execEmail stamping', () => {
  it('stamps the booking exec email on the design change and the payment row, and keeps it through every update', async () => {
    fake.current!.docs.set('crm_bookings/B-D1', { ...get('crm_bookings/B-D1'), execEmail: 'Exec@X.com' })
    const id = await requested()
    expect(get(`crm_design_changes/${id}`)).toMatchObject({ execEmail: 'exec@x.com' })
    await run(mod.designChangeQuote, { id, quoteRupees: 1000 })
    expect(get(`crm_design_changes/${id}`)).toMatchObject({ execEmail: 'exec@x.com' })
    await run(mod.designChangeRespond, { id, decision: 'approve' }, portal('c1'))
    expect(get(`crm_design_changes/${id}`)).toMatchObject({ execEmail: 'exec@x.com', status: 'demanded' })
    expect(get(`crm_payments/DC-${id}`)).toMatchObject({ execEmail: 'exec@x.com' })
  })
  it('falls back to the customer exec email', async () => {
    const id = await requested()
    expect(get(`crm_design_changes/${id}`)).toMatchObject({ execEmail: 'owner@x.com' })
  })
})
