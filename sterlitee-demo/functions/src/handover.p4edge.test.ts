// P4-22b handover edge cases: admin checklist, IST "future" boundary, repeat and concurrent possession, DLP and warranty maths.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
const handover = () => ((fake.current!.docs.get('crm_bookings/B-D1') as { handover?: Record<string, unknown> }).handover ?? {})
const ITEMS = DEFAULT_LISTS.handoverItems.map(item => item.id)
const tick = (itemId: string, done = true) => run(mod.handoverSetItem, { bookingId: 'B-D1', itemId, done })
const tickAll = async (ids = ITEMS) => { for (const itemId of ids) await tick(itemId) }
const possess = (possessionOn: string) => run(mod.handoverPossess, { bookingId: 'B-D1', possessionOn })
const settings = (doc: Record<string, unknown>) => fake.current!.docs.set('shared_documents/crm_settings', { doc })
const letters = () => [...fake.current!.docs.keys()].filter(path => path.startsWith('crm_documents/B-D1_possession_'))
const NOW = Date.parse('2026-12-20T06:00:00Z') // 11:30 IST, 20 Dec

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  fake.current = createFake()
  const { docs } = fake.current
  docs.set('allowlist/acc@x.com', { role: 'accounts' })
  docs.set('allowlist/exe@x.com', { role: 'executive' })
  docs.set('crm_bookings/B-D1', { number: 'N1', dealId: 'D1', unitId: 'u1', customerId: 'c1', projectId: 'palm', status: 'confirmed', archived: false })
  docs.set('crm_customers/c1', { applicants: [{ name: 'Asha Rao' }] })
  docs.set('crm_units/u1', { unitNo: 'V-7', project: 'palm' })
})
afterEach(() => { vi.useRealTimers() })

describe('handoverSetItem: items come from the admin list', () => {
  it.each(['Keys', 'keys handed over', 'c-nothere', '', '../x', '__proto__', 'constructor'])('refuses item %j not in the list', async itemId => {
    await expect(tick(itemId)).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(handover()).not.toHaveProperty('items')
  })

  it('refuses a non-boolean done', async () => {
    for (const done of ['true', 1, null, undefined]) await expect(run(mod.handoverSetItem, { bookingId: 'B-D1', itemId: ITEMS[0], done })).rejects.toMatchObject({ code: 'invalid-argument' })
  })

  it('an item the admin added must be ticked; once hidden it is refused and no longer required', async () => {
    const extra = { id: 'c-gasline', label: 'Gas line tested', active: true }
    settings({ lists: { handoverItems: [extra] } })
    await tickAll()
    await expect(possess('2026-12-01')).rejects.toMatchObject({ code: 'failed-precondition', message: expect.stringContaining('Gas line tested') })
    settings({ lists: { handoverItems: [{ ...extra, active: false }] } })
    await expect(tick('c-gasline')).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(possess('2026-12-01')).resolves.toMatchObject({ possessionOn: '2026-12-01' })
  })

  it('a cancelled, archived or unknown booking is not found', async () => {
    fake.current!.docs.set('crm_bookings/B-D1', { ...fake.current!.docs.get('crm_bookings/B-D1'), status: 'cancelled' })
    await expect(tick(ITEMS[0])).rejects.toMatchObject({ code: 'not-found' })
    await expect(run(mod.handoverSetItem, { bookingId: 'nope', itemId: ITEMS[0], done: true })).rejects.toMatchObject({ code: 'not-found' })
    await expect(run(mod.handoverSetItem, { bookingId: '../B-D1', itemId: ITEMS[0], done: true })).rejects.toMatchObject({ code: 'invalid-argument' })
  })

  it('role-less staff cannot tick', async () => {
    await expect(run(mod.handoverSetItem, { bookingId: 'B-D1', itemId: ITEMS[0], done: true }, 'exe@x.com')).rejects.toMatchObject({ code: 'permission-denied' })
  })
})

describe('handoverPossess: checklist gate', () => {
  it('one item short is refused and names only that item', async () => {
    await tickAll(ITEMS.slice(0, -1))
    const error = await possess('2026-12-01').catch(e => e as { code: string; message: string })
    expect(error).toMatchObject({ code: 'failed-precondition' })
    expect(error.message).toContain(DEFAULT_LISTS.handoverItems.at(-1)!.label)
    expect(error.message).not.toContain(DEFAULT_LISTS.handoverItems[0].label)
    expect(letters()).toHaveLength(0)
  })

  it('an item ticked then unticked blocks possession again', async () => {
    await tickAll()
    await tick(ITEMS[1], false)
    await expect(possess('2026-12-01')).rejects.toMatchObject({ code: 'failed-precondition' })
  })

  it('stale ticks for ids not in the list do not count toward completion', async () => {
    fake.current!.docs.set('crm_bookings/B-D1', { ...fake.current!.docs.get('crm_bookings/B-D1'), handover: { items: { 'c-old': { done: true }, Keys: { done: true } } } })
    await expect(possess('2026-12-01')).rejects.toMatchObject({ code: 'failed-precondition' })
  })
})

describe('handoverPossess: dates', () => {
  it('today in IST is allowed, tomorrow is refused', async () => {
    await tickAll()
    await expect(possess('2026-12-21')).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(possess('2026-12-20')).resolves.toMatchObject({ possessionOn: '2026-12-20' })
  })

  it('at 23:59 IST the next calendar day is still the future', async () => {
    await tickAll()
    vi.setSystemTime(Date.parse('2026-12-20T18:29:59Z'))
    await expect(possess('2026-12-21')).rejects.toMatchObject({ code: 'invalid-argument' })
  })

  it('at 00:00 IST (still 20 Dec in UTC) the IST date is allowed', async () => {
    await tickAll()
    vi.setSystemTime(Date.parse('2026-12-20T18:30:00Z'))
    await expect(possess('2026-12-21')).resolves.toMatchObject({ possessionOn: '2026-12-21' })
  })

  it.each(['2026-13-01', '2026-02-29', '20261201', '2026-12-1', '01-12-2026', 'null'])('refuses malformed date %j', async possessionOn => {
    await tickAll()
    await expect(possess(possessionOn)).rejects.toMatchObject({ code: 'invalid-argument' })
  })

  it('a non-string date is refused', async () => {
    await tickAll()
    await expect(run(mod.handoverPossess, { bookingId: 'B-D1', possessionOn: Date.parse('2026-12-01') })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})

describe('handoverPossess: once only', () => {
  it('a repeat possession is refused and the first one stays as recorded', async () => {
    await tickAll()
    const first = await possess('2026-12-01')
    await expect(possess('2026-12-01')).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(handover()).toMatchObject({ possessionOn: '2026-12-01', possessionDocumentId: first.documentId })
    expect(letters()).toHaveLength(1)
  })

  it('two concurrent possessions record exactly one', async () => {
    await tickAll()
    const settled = await Promise.allSettled([possess('2026-12-01'), possess('2026-12-02')])
    expect(settled.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    const recorded = handover()
    expect(fake.current!.docs.has(`crm_documents/${recorded.possessionDocumentId}`)).toBe(true)
  })

  // BUG handover.ts:192-197: the letter is issued before the transaction; when the transaction then refuses because a concurrent
  // possession won in between, the extra portal-visible possession letter (with the losing date) is left behind.
  // Fix: wrap the runTransaction in try/catch and on failure `await db.doc(`crm_documents/${letter.id}`).delete()` (as
  // issueDocumentInternal does on a failed save), then rethrow.
  it('a possession that loses the race after its letter is issued archives the extra letter instead of leaving it live', async () => {
    await tickAll()
    const bucket = fake.current!.bucket
    const realFile = bucket.file
    // The winner records possession while this call is saving its letter.
    bucket.file = (path: string) => ({ save: async (data: Buffer, options: Record<string, unknown>) => {
      await realFile(path).save(data, options)
      const booking = fake.current!.docs.get('crm_bookings/B-D1') as { handover?: Record<string, unknown> }
      fake.current!.docs.set('crm_bookings/B-D1', { ...booking, handover: { ...booking.handover, possessionOn: '2026-12-02', possessionDocumentId: 'winner' } })
    } })
    await expect(possess('2026-12-01')).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(handover()).toMatchObject({ possessionOn: '2026-12-02' })
    const extra = letters().map(path => fake.current!.docs.get(path) as Record<string, unknown>)
    expect(extra).toHaveLength(1)
    expect(extra[0]).toMatchObject({ archived: true, archivedReason: 'possession race', portalVisible: true })
  })

  it('a failed letter changes nothing, and a retry then succeeds', async () => {
    await tickAll()
    fake.current!.failSave.on = true
    await expect(possess('2026-12-01')).rejects.toMatchObject({ code: 'internal' })
    expect(handover()).not.toHaveProperty('possessionOn')
    fake.current!.failSave.on = false
    await expect(possess('2026-12-01')).resolves.toMatchObject({ possessionOn: '2026-12-01' })
  })
})

describe('handoverPossess: DLP and warranties', () => {
  it('DLP months of 0 ends the DLP on the possession day', async () => {
    settings({ bookings: { dlpMonths: 0 } })
    await tickAll()
    expect(await possess('2026-12-01')).toMatchObject({ dlpEndsOn: '2026-12-01' })
  })

  it('negative DLP months clamp to 0', async () => {
    settings({ bookings: { dlpMonths: -6 } })
    await tickAll()
    expect(await possess('2026-12-01')).toMatchObject({ dlpEndsOn: '2026-12-01' })
  })

  it('a DLP over 120 months is capped at 10 years', async () => {
    settings({ bookings: { dlpMonths: 999 } })
    await tickAll()
    expect(await possess('2026-12-01')).toMatchObject({ dlpEndsOn: '2036-12-01' })
  })

  it('month-end possession clamps the DLP end (31 Jan + 1 month = 29 Feb in a leap year)', async () => {
    settings({ bookings: { dlpMonths: 1 } })
    await tickAll()
    expect(await possess('2024-01-31')).toMatchObject({ dlpEndsOn: '2024-02-29' })
  })

  it('warranty months: 0 is left out, a missing count takes the list default, hidden warranties are left out', async () => {
    settings({ lists: { warranties: [
      { id: 'Structure', label: 'Structure', active: true, months: 0 },
      { id: 'Fittings', label: 'Fittings', active: false, months: 12 },
      { id: 'c-paintwork', label: 'Paintwork', active: true },
    ] } })
    await tickAll()
    const result = await possess('2026-12-01')
    const ends = result.warrantyEnds as Record<string, string>
    expect(ends).not.toHaveProperty('Structure')
    expect(ends).not.toHaveProperty('Fittings')
    expect(ends).toMatchObject({ Waterproofing: '2031-12-01', 'c-paintwork': '2027-12-01' })
    expect(handover().warrantyEnds).toEqual(ends)
  })

  it('the letter is issued with the possession facts and recorded on the booking', async () => {
    await tickAll()
    const result = await possess('2026-12-01')
    expect(result.documentId).toBe('B-D1_possession_v1')
    expect(handover()).toMatchObject({ possessionOn: '2026-12-01', dlpEndsOn: '2027-12-01', possessionDocumentId: 'B-D1_possession_v1', possessionBy: 'acc@x.com' })
    expect(fake.current!.docs.get('crm_documents/B-D1_possession_v1')).toMatchObject({ kind: 'possession', portalVisible: true })
  })

  it('a hidden possession template blocks possession without touching the booking', async () => {
    settings({ bookings: { templates: [{ id: 'possession', hidden: true }] } })
    await tickAll()
    await expect(possess('2026-12-01')).rejects.toMatchObject({ code: 'not-found' })
    expect(handover()).not.toHaveProperty('possessionOn')
  })
})
