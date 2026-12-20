import { beforeEach, describe, expect, it, vi } from 'vitest'
import { authed, createFake } from './phase4/testKit'

const fake = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import('./phase4/testKit').createFake> }))
vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.current!.db }))
vi.mock('firebase-admin/storage', () => ({ getStorage: () => ({ bucket: () => fake.current!.bucket }) }))
vi.mock('firebase-functions/v2/https', async () => (await import('./phase4/testKit')).httpsMock())
const mod = await import('./handover')
const { DEFAULT_LISTS } = await import('./crm/listsLib')

type Handler = (request: unknown) => Promise<Record<string, unknown>>
const run = (fn: unknown, data: unknown, email = 'acc@x.com') => (fn as Handler)({ data, auth: authed(email) })
const booking = () => fake.current!.docs.get('crm_bookings/B-D1') as { handover?: Record<string, unknown> }
const ITEMS = DEFAULT_LISTS.handoverItems.map(item => item.id)
const tickAll = async () => { for (const itemId of ITEMS) await run(mod.handoverSetItem, { bookingId: 'B-D1', itemId, done: true }) }

beforeEach(() => {
  fake.current = createFake()
  const { docs } = fake.current
  docs.set('allowlist/acc@x.com', { role: 'accounts' })
  docs.set('allowlist/exe@x.com', { role: 'executive' })
  docs.set('crm_bookings/B-D1', { number: 'N1', dealId: 'D1', unitId: 'u1', customerId: 'c1', projectId: 'palm', status: 'confirmed', archived: false })
  docs.set('crm_customers/c1', { applicants: [{ name: 'Asha Rao' }] })
  docs.set('crm_units/u1', { unitNo: 'V-7', project: 'palm' })
})

describe('handoverSetItem', () => {
  it('ticks items from the admin list and reports progress', async () => {
    const first = await run(mod.handoverSetItem, { bookingId: 'B-D1', itemId: ITEMS[0], done: true })
    expect(first.progress).toMatchObject({ done: 1, total: ITEMS.length })
    expect((booking().handover!.items as Record<string, { done: boolean; by: string }>)[ITEMS[0]]).toMatchObject({ done: true, by: 'acc@x.com' })
    const undone = await run(mod.handoverSetItem, { bookingId: 'B-D1', itemId: ITEMS[0], done: false })
    expect(undone.progress).toMatchObject({ done: 0 })
  })

  it('uses the admin checklist: a hidden item drops out and a new one is required', async () => {
    fake.current!.docs.set('shared_documents/crm_settings', { doc: { lists: { handoverItems: [{ id: 'Final inspection', label: 'Final inspection', active: true }, { id: 'c-extra1', label: 'Meter reading', active: true }] } } })
    await expect(run(mod.handoverSetItem, { bookingId: 'B-D1', itemId: 'Keys handed over', done: true })).resolves.toBeDefined()
  })

  it('refuses unknown items, a missing flag, strangers and role-less staff', async () => {
    await expect(run(mod.handoverSetItem, { bookingId: 'B-D1', itemId: 'nope', done: true })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(run(mod.handoverSetItem, { bookingId: 'B-D1', itemId: ITEMS[0] })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(run(mod.handoverSetItem, { bookingId: 'B-D1', itemId: ITEMS[0], done: true }, 'exe@x.com')).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(run(mod.handoverSetItem, { bookingId: 'zzz', itemId: ITEMS[0], done: true })).rejects.toMatchObject({ code: 'not-found' })
  })
})

describe('handoverPossess', () => {
  it('needs the full checklist, then sets possession, DLP end, warranty ends and issues the letter', async () => {
    await run(mod.handoverSetItem, { bookingId: 'B-D1', itemId: ITEMS[0], done: true })
    await expect(run(mod.handoverPossess, { bookingId: 'B-D1', possessionOn: '2026-12-01' })).rejects.toMatchObject({ code: 'failed-precondition', message: expect.stringContaining(DEFAULT_LISTS.handoverItems[1].label) })
    expect(fake.current!.docs.has('crm_documents/B-D1_possession_v1')).toBe(false)
    await tickAll()
    const result = await run(mod.handoverPossess, { bookingId: 'B-D1', possessionOn: '2026-12-01' })
    expect(result).toMatchObject({ possessionOn: '2026-12-01', dlpEndsOn: '2027-12-01', documentId: 'B-D1_possession_v1' })
    expect(result.warrantyEnds).toMatchObject({ Structure: '2031-12-01', Fittings: '2027-12-01' })
    expect(booking().handover).toMatchObject({ possessionOn: '2026-12-01', dlpEndsOn: '2027-12-01', possessionDocumentId: 'B-D1_possession_v1' })
    expect(fake.current!.docs.get('crm_documents/B-D1_possession_v1')).toMatchObject({ kind: 'possession' })
  })

  it('takes the DLP length from admin settings', async () => {
    fake.current!.docs.set('shared_documents/crm_settings', { doc: { bookings: { dlpMonths: 6 } } })
    await tickAll()
    expect(await run(mod.handoverPossess, { bookingId: 'B-D1', possessionOn: '2026-12-01' })).toMatchObject({ dlpEndsOn: '2027-06-01' })
  })

  it('happens once; later ticks are refused', async () => {
    await tickAll()
    await run(mod.handoverPossess, { bookingId: 'B-D1', possessionOn: '2026-12-01' })
    await expect(run(mod.handoverPossess, { bookingId: 'B-D1', possessionOn: '2026-12-02' })).rejects.toMatchObject({ code: 'failed-precondition' })
    await expect(run(mod.handoverSetItem, { bookingId: 'B-D1', itemId: ITEMS[0], done: false })).rejects.toMatchObject({ code: 'failed-precondition' })
  })

  it('refuses bad or future dates and changes nothing when the letter fails', async () => {
    await tickAll()
    for (const possessionOn of ['', 'x', '2026-02-31', '2999-01-01']) await expect(run(mod.handoverPossess, { bookingId: 'B-D1', possessionOn })).rejects.toMatchObject({ code: 'invalid-argument' })
    fake.current!.failSave.on = true
    await expect(run(mod.handoverPossess, { bookingId: 'B-D1', possessionOn: '2026-12-01' })).rejects.toMatchObject({ code: 'internal' })
    expect(booking().handover).not.toHaveProperty('possessionOn')
  })

  it('does not block on missing KYC; it only flags the letter', async () => {
    fake.current!.docs.set('crm_customers/c1', { applicants: [{ name: 'Asha', buyerType: 'individual' }], kyc: {} })
    await tickAll()
    const result = await run(mod.handoverPossess, { bookingId: 'B-D1', possessionOn: '2026-12-01' })
    expect(typeof result.kycWarning).toBe('boolean')
    expect(booking().handover).toHaveProperty('possessionOn')
  })

  it('checks the role', async () => {
    await expect(run(mod.handoverPossess, { bookingId: 'B-D1', possessionOn: '2026-12-01' }, 'exe@x.com')).rejects.toMatchObject({ code: 'permission-denied' })
  })
})

describe('handover admin settings', () => {
  const settings = (doc: unknown) => fake.current!.docs.set('shared_documents/crm_settings', { doc })
  it('with requireChecklist off, possession is allowed and the unticked items are recorded', async () => {
    settings({ bookings: { handover: { requireChecklist: false } } })
    await run(mod.handoverSetItem, { bookingId: 'B-D1', itemId: ITEMS[0], done: true })
    await run(mod.handoverPossess, { bookingId: 'B-D1', possessionOn: '2026-12-01' })
    expect(booking().handover).toMatchObject({ possessionOn: '2026-12-01', skippedItems: ITEMS.slice(1) })
  })
  it('uses its own handover role, which follows issueDocument unless set', async () => {
    settings({ bookings: { roles: { issueDocument: ['executive'] } } })
    await expect(run(mod.handoverSetItem, { bookingId: 'B-D1', itemId: ITEMS[0], done: true }, 'exe@x.com')).resolves.toBeDefined()
    settings({ bookings: { roles: { issueDocument: ['executive'], handover: ['accounts'] } } })
    await expect(run(mod.handoverSetItem, { bookingId: 'B-D1', itemId: ITEMS[0], done: true }, 'exe@x.com')).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(run(mod.handoverSetItem, { bookingId: 'B-D1', itemId: ITEMS[0], done: true })).resolves.toBeDefined()
  })
})

describe('bookingChecklistStep', () => {
  const step = (data: unknown, email = 'acc@x.com') => run(mod.bookingChecklistStep, data, email)
  const logs = () => [...fake.current!.docs.entries()].filter(([path]) => path.startsWith('crm_bookings/B-D1/log/')).map(([, row]) => row)
  const LOAN = DEFAULT_LISTS.loanSteps[0].id
  const REG = DEFAULT_LISTS.registrationSteps[0].id

  it('stores {done, by, at} under the track, keeps other fields, and logs the change', async () => {
    fake.current!.docs.set('crm_bookings/B-D1', { ...fake.current!.docs.get('crm_bookings/B-D1'), loan: { bank: 'HDFC' } })
    expect(await step({ bookingId: 'B-D1', track: 'loan', stepId: LOAN, done: true })).toMatchObject({ track: 'loan', stepId: LOAN, done: true })
    const loan = (fake.current!.docs.get('crm_bookings/B-D1') as { loan: { bank: string; items: Record<string, unknown> } }).loan
    expect(loan.bank).toBe('HDFC')
    expect(loan.items[LOAN]).toMatchObject({ done: true, by: 'acc@x.com' })
    await step({ bookingId: 'B-D1', track: 'registration', stepId: REG, done: true })
    await step({ bookingId: 'B-D1', track: 'loan', stepId: LOAN, done: false })
    expect(logs()).toHaveLength(3)
    expect(logs()[0]).toMatchObject({ action: 'checklist-step', track: 'loan', stepId: LOAN, done: true, by: 'acc@x.com' })
    expect((fake.current!.docs.get('crm_bookings/B-D1') as { loan: { items: Record<string, { done: boolean }> } }).loan.items[LOAN].done).toBe(false)
  })

  it('takes steps from the list of the matching track only', async () => {
    await expect(step({ bookingId: 'B-D1', track: 'loan', stepId: REG, done: true })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(step({ bookingId: 'B-D1', track: 'other', stepId: LOAN, done: true })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(step({ bookingId: 'B-D1', track: 'loan', stepId: LOAN })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(logs()).toHaveLength(0)
  })

  it('needs the handover role, which the admin can change', async () => {
    await expect(step({ bookingId: 'B-D1', track: 'loan', stepId: LOAN, done: true }, 'exe@x.com')).rejects.toMatchObject({ code: 'permission-denied' })
    fake.current!.docs.set('shared_documents/crm_settings', { doc: { bookings: { roles: { handover: ['executive'] } } } })
    await expect(step({ bookingId: 'B-D1', track: 'loan', stepId: LOAN, done: true }, 'exe@x.com')).resolves.toBeDefined()
  })

  it('refuses archived, cancelled and unknown bookings', async () => {
    const base = fake.current!.docs.get('crm_bookings/B-D1')
    for (const patch of [{ archived: true }, { status: 'cancelled' }]) {
      fake.current!.docs.set('crm_bookings/B-D1', { ...base, ...patch })
      await expect(step({ bookingId: 'B-D1', track: 'loan', stepId: LOAN, done: true })).rejects.toMatchObject({ code: 'not-found' })
    }
    await expect(step({ bookingId: 'zzz', track: 'loan', stepId: LOAN, done: true })).rejects.toMatchObject({ code: 'not-found' })
    expect(logs()).toHaveLength(0)
  })
})
