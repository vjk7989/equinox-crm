// P4-22b design-change edge cases: quote amounts, request -> quote -> respond order, double responses, ownership, atomic payment row.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { authed, createFake } from './phase4/testKit'

const fake = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import('./phase4/testKit').createFake> }))
vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.current!.db }))
vi.mock('firebase-admin/storage', () => ({ getStorage: () => ({ bucket: () => fake.current!.bucket }) }))
vi.mock('firebase-functions/v2/https', async () => (await import('./phase4/testKit')).httpsMock())
const mod = await import('./designChanges')

type Handler = (request: unknown) => Promise<Record<string, unknown>>
const run = (fn: unknown, data: unknown, auth: unknown = authed('acc@x.com')) => (fn as Handler)({ data, auth })
const portal = (id: unknown) => authed('buyer@x.com', { portalCustomerId: id })
const get = (path: string) => fake.current!.docs.get(path) as Record<string, unknown>
const payments = () => [...fake.current!.docs.keys()].filter(path => path.startsWith('crm_payments/'))

beforeEach(() => {
  fake.current = createFake()
  const { docs } = fake.current
  docs.set('allowlist/acc@x.com', { role: 'accounts' })
  docs.set('allowlist/exe@x.com', { role: 'executive' })
  docs.set('crm_bookings/B-D1', { number: 'N1', dealId: 'D1', unitId: 'u1', customerId: 'c1', projectId: 'palm', agreedValuePaise: 100, archived: false })
  docs.set('crm_bookings/B-D2', { number: 'N2', dealId: 'D2', customerId: 'c2', projectId: 'palm', archived: false })
  docs.set('crm_customers/c1', { applicants: [{ name: 'Asha Rao' }], execEmail: 'Owner@x.com' })
  docs.set('crm_units/u1', { unitNo: 'V-7', project: 'palm' })
})

const requested = async (bookingId = 'B-D1', auth: unknown = portal('c1')) => (await run(mod.designChangeRequest, { bookingId, request: 'Move the wall' }, auth)).id as string
const quoted = async (rupees = 150000) => { const id = await requested(); await run(mod.designChangeQuote, { id, quoteRupees: rupees }); return id }

describe('designChangeRequest', () => {
  it('a buyer cannot ask on another customer\'s booking', async () => {
    await expect(requested('B-D2', portal('c1'))).rejects.toMatchObject({ code: 'permission-denied' })
    expect([...fake.current!.docs.keys()].some(path => path.startsWith('crm_design_changes/'))).toBe(false)
  })
  it('a signed-in user with no claim and no allowlist entry is refused', async () => {
    await expect(requested('B-D1', authed('buyer@x.com'))).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it('staff can ask on any booking; the request is stored as requested', async () => {
    const id = await requested('B-D2', authed('exe@x.com'))
    expect(get(`crm_design_changes/${id}`)).toMatchObject({ status: 'requested', customerId: 'c2', requestedBy: 'exe@x.com' })
  })
  it('refuses traversal and blank input', async () => {
    await expect(run(mod.designChangeRequest, { bookingId: '../B-D1', request: 'x' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(run(mod.designChangeRequest, { bookingId: 'B-D1', request: '   ' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})

describe('designChangeQuote: amounts', () => {
  it.each([[1500.5], [0.01], [0], [-1], [-150000], [Number.NaN], [Number.POSITIVE_INFINITY], ['150000'], [null], [undefined]])('refuses %p', async quoteRupees => {
    const id = await requested()
    await expect(run(mod.designChangeQuote, { id, quoteRupees })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(get(`crm_design_changes/${id}`)).toMatchObject({ status: 'requested', quotePaise: null })
    expect(fake.current!.files.size).toBe(0)
  })

  it('1 rupee is the smallest quote and is stored as 100 paise', async () => {
    const id = await requested()
    expect(await run(mod.designChangeQuote, { id, quoteRupees: 1 })).toMatchObject({ quotePaise: 100 })
  })

  it('a large whole amount is exact in paise and in the payment row', async () => {
    const id = await quoted(12_34_56_789)
    expect(get(`crm_design_changes/${id}`)).toMatchObject({ quotePaise: 12_34_56_789_00 })
    await run(mod.designChangeRespond, { id, decision: 'approve' }, portal('c1'))
    expect(get(`crm_payments/DC-${id}`)).toMatchObject({ amount: 12_34_56_789 })
  })

  // BUG designChanges.ts:54: only Number.isSafeInteger(rupees) is checked, so a quote near MAX_SAFE_INTEGER rupees passes and
  // quotePaise (x100) is no longer a safe integer, losing precision in the row, the letter and the payment amount.
  // Fix: also require `Number.isSafeInteger(quotePaise)` (or cap the quote, e.g. rupees <= 1e12) and refuse with invalid-argument.
  it('a huge quote whose paise value is not a safe integer is refused', async () => {
    const id = await requested()
    await expect(run(mod.designChangeQuote, { id, quoteRupees: Number.MAX_SAFE_INTEGER })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})

describe('designChangeQuote: order and roles', () => {
  it('cannot quote twice', async () => {
    const id = await quoted()
    await expect(run(mod.designChangeQuote, { id, quoteRupees: 1 })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(get(`crm_design_changes/${id}`)).toMatchObject({ quotePaise: 15_000_000 })
  })

  it('a buyer cannot quote their own request', async () => {
    const id = await requested()
    await expect(run(mod.designChangeQuote, { id, quoteRupees: 1 }, portal('c1'))).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it('a failed quote letter leaves the request as requested with no quote', async () => {
    const id = await requested()
    fake.current!.failSave.on = true
    await expect(run(mod.designChangeQuote, { id, quoteRupees: 5000 })).rejects.toMatchObject({ code: 'internal' })
    expect(get(`crm_design_changes/${id}`)).toMatchObject({ status: 'requested', quotePaise: null })
    expect(get(`crm_design_changes/${id}`)).not.toHaveProperty('quoteDocumentId')
  })

  it('an unknown or archived design change is not found', async () => {
    await expect(run(mod.designChangeQuote, { id: 'nope', quoteRupees: 1 })).rejects.toMatchObject({ code: 'not-found' })
    const id = await requested()
    fake.current!.docs.set(`crm_design_changes/${id}`, { ...get(`crm_design_changes/${id}`), archived: true })
    await expect(run(mod.designChangeQuote, { id, quoteRupees: 1 })).rejects.toMatchObject({ code: 'not-found' })
  })
})

describe('designChangeRespond', () => {
  it('approving twice is refused and leaves one payment row', async () => {
    const id = await quoted()
    await run(mod.designChangeRespond, { id, decision: 'approve' }, portal('c1'))
    await expect(run(mod.designChangeRespond, { id, decision: 'approve' }, portal('c1'))).rejects.toMatchObject({ code: 'failed-precondition' })
    await expect(run(mod.designChangeRespond, { id, decision: 'reject' }, portal('c1'))).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(payments()).toEqual([`crm_payments/DC-${id}`])
    expect(get(`crm_design_changes/${id}`)).toMatchObject({ status: 'demanded' })
  })

  it('rejection is final: no approve, no second reject, no quote, no payment row', async () => {
    const id = await quoted()
    await run(mod.designChangeRespond, { id, decision: 'reject', note: 'Too costly' }, portal('c1'))
    await expect(run(mod.designChangeRespond, { id, decision: 'approve' }, portal('c1'))).rejects.toMatchObject({ code: 'failed-precondition' })
    await expect(run(mod.designChangeRespond, { id, decision: 'reject' })).rejects.toMatchObject({ code: 'failed-precondition' })
    await expect(run(mod.designChangeQuote, { id, quoteRupees: 1 })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(payments()).toEqual([])
    const row = get(`crm_design_changes/${id}`) as { status: string; history: Record<string, unknown>[] }
    expect(row.status).toBe('rejected')
    expect(row.history.at(-1)).toMatchObject({ action: 'rejected', note: 'Too costly' })
  })

  it('cannot respond before a quote', async () => {
    const id = await requested()
    await expect(run(mod.designChangeRespond, { id, decision: 'approve' }, portal('c1'))).rejects.toMatchObject({ code: 'failed-precondition' })
    await expect(run(mod.designChangeRespond, { id, decision: 'reject' }, portal('c1'))).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(payments()).toEqual([])
  })

  it('a buyer cannot respond for another customer', async () => {
    const id = await quoted()
    await expect(run(mod.designChangeRespond, { id, decision: 'approve' }, portal('c2'))).rejects.toMatchObject({ code: 'permission-denied' })
    expect(get(`crm_design_changes/${id}`)).toMatchObject({ status: 'quoted' })
  })

  it('staff without the confirm role cannot respond on the buyer\'s behalf', async () => {
    const id = await quoted()
    await expect(run(mod.designChangeRespond, { id, decision: 'approve' }, authed('exe@x.com'))).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it.each(['APPROVE', 'yes', '', null, true])('refuses decision %p', async decision => {
    const id = await quoted()
    await expect(run(mod.designChangeRespond, { id, decision }, portal('c1'))).rejects.toMatchObject({ code: 'invalid-argument' })
  })

  it('a stale DC-{id} payment row blocks approval and nothing changes', async () => {
    const id = await quoted()
    fake.current!.docs.set(`crm_payments/DC-${id}`, { amount: 1 })
    await expect(run(mod.designChangeRespond, { id, decision: 'approve' }, portal('c1'))).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(get(`crm_design_changes/${id}`)).toMatchObject({ status: 'quoted' })
    expect(get(`crm_payments/DC-${id}`)).toEqual({ amount: 1 })
  })

  it('approval writes the payment row and the status together: one rupee quotes give a one rupee row', async () => {
    const id = await quoted(1)
    const result = await run(mod.designChangeRespond, { id, decision: 'approve' }, portal('c1'))
    expect(result).toMatchObject({ status: 'demanded', paymentId: `DC-${id}` })
    expect(get(`crm_payments/DC-${id}`)).toMatchObject({ amount: 1, paid: 0, status: 'Due', track: 'atb', milestone: 'Design change', designChangeId: id })
    expect(get(`crm_design_changes/${id}`)).toMatchObject({ status: 'demanded', paymentId: `DC-${id}` })
  })

  it('refuses an id with a slash', async () => {
    await expect(run(mod.designChangeRespond, { id: 'a/b', decision: 'approve' }, portal('c1'))).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})
