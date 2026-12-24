import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createFake } from './phase4/testKit'

const fake = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import('./phase4/testKit').createFake> }))
vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.current!.db }))
vi.mock('firebase-admin/storage', () => ({ getStorage: () => ({ bucket: () => fake.current!.bucket }) }))
vi.mock('firebase-functions/v2/https', async () => (await import('./phase4/testKit')).httpsMock())
vi.mock('firebase-functions/v2/scheduler', async () => (await import('./phase4/testKit')).schedulerMock())
const mod = await import('./collectionAlerts')

const MORNING = new Date('2026-12-20T04:30:00Z') // 10:00 IST
const NIGHT = new Date('2026-12-20T16:30:00Z') // 22:00 IST
const row = (over: Record<string, unknown> = {}) => ({ dealId: 'D1', booking: 'V-7', customer: 'Asha', milestone: 'Slab', due: '2026-12-10', amount: 500000, paid: 100000, status: 'Due', execEmail: 'exe@x.com', bookingId: 'B-D1', customerId: 'c1', projectId: 'palm', rowKey: 'slab', needsCertification: false, ...over })
const outbox = () => [...fake.current!.docs.entries()].filter(([path]) => path.startsWith('mail_outbox/')).map(([, data]) => data)
const notes = () => [...fake.current!.docs.entries()].filter(([path]) => path.startsWith('notifications/')).map(([, data]) => data)

beforeEach(() => {
  fake.current = createFake()
  fake.current.docs.set('crm_payments/D1-m1', row())
})

describe('quietSendAfter', () => {
  const quiet = { enabled: true, start: '21:00', end: '09:00', appliesTo: 'automated' as const }
  it('holds emails in 21:00-09:00 IST until 09:00 and lets daytime through', () => {
    expect(mod.quietSendAfter(MORNING.getTime(), quiet)).toBe(0)
    expect(mod.quietSendAfter(NIGHT.getTime(), quiet)).toBe(Date.parse('2026-12-21T03:30:00Z'))
    expect(mod.quietSendAfter(Date.parse('2026-12-20T20:00:00Z'), quiet)).toBe(Date.parse('2026-12-21T03:30:00Z')) // 01:30 IST
    expect(mod.quietSendAfter(NIGHT.getTime(), { ...quiet, enabled: false })).toBe(0)
  })
})

describe('runCollectionAlerts', () => {
  it.each([[{ due: '10 Dec 2026' }], [{ amount: 'lots' }], [{ paid: 'some' }], [{ paidPaise: null, paid: {} }]])('logs a damaged payment by id and does not alert it: %j', async over => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    fake.current!.docs.set('crm_payments/D1-m1', row(over))
    expect(await mod.runCollectionAlerts(fake.current!.db as never, MORNING)).toBe(0)
    expect(logged.mock.calls).toEqual([['damaged payment skipped', 'D1-m1']])
    logged.mockRestore()
  })

  it('holds back a row the admin says needs a certificate until it has one', async () => {
    fake.current!.docs.set('shared_documents/crm_settings', { doc: { bookings: { rowNeedsCertification: { slab: true } } } })
    expect(await mod.runCollectionAlerts(fake.current!.db as never, MORNING)).toBe(0)
    fake.current!.docs.set('milestone_certs/palm_slab', {})
    expect(await mod.runCollectionAlerts(fake.current!.db as never, MORNING)).toBe(1)
  })

  it('finds the certificate of a project whose id has a space or underscore', async () => {
    fake.current!.docs.set('crm_payments/D1-m1', row({ needsCertification: true, projectId: 'Regal Park_2' }))
    expect(await mod.runCollectionAlerts(fake.current!.db as never, MORNING)).toBe(0)
    fake.current!.docs.set('milestone_certs/Regal%20Park%5F2_slab', {})
    expect(await mod.runCollectionAlerts(fake.current!.db as never, MORNING)).toBe(1)
  })

  it('tells the deal owner and the admin recipients (address or role), in-app and by email', async () => {
    fake.current!.docs.set('shared_documents/crm_settings', { doc: { bookings: { overdueRecipients: ['boss@x.com', 'accounts'] } } })
    fake.current!.docs.set('shared_documents/access', { doc: { users: [{ email: 'acc@x.com', roleId: 'accounts', status: 'Active' }] } })
    expect(await mod.runCollectionAlerts(fake.current!.db as never, MORNING)).toBe(3)
    expect(notes().map(n => n.toEmail).sort()).toEqual(['acc@x.com', 'boss@x.com', 'exe@x.com'])
    expect(notes()[0]).toMatchObject({ kind: 'collection_overdue', read: false, paymentId: 'D1-m1' })
    expect(outbox().map(m => m.to).sort()).toEqual(['acc@x.com', 'boss@x.com', 'exe@x.com'])
    expect(outbox()[0]).toMatchObject({ category: 'utility', status: 'queued', sendAfter: 0, customerId: 'c1' })
    expect(String(outbox()[0].body)).toContain('Rs. 4,00,000')
  })

  it('alerts at most once per row per day, and again the next day', async () => {
    const db = fake.current!.db as never
    expect(await mod.runCollectionAlerts(db, MORNING)).toBe(1)
    expect(await mod.runCollectionAlerts(db, MORNING)).toBe(0)
    expect(outbox()).toHaveLength(1)
    expect(await mod.runCollectionAlerts(db, new Date(MORNING.getTime() + 86_400_000))).toBe(1)
  })

  it('delays the email, not the in-app note, during quiet hours', async () => {
    await mod.runCollectionAlerts(fake.current!.db as never, NIGHT)
    expect(outbox()[0].sendAfter).toBe(Date.parse('2026-12-21T03:30:00Z'))
    expect(notes()).toHaveLength(1)
  })

  it('follows the admin quiet-hours setting', async () => {
    fake.current!.docs.set('shared_documents/crm_settings', { doc: { whatsapp: { quietHours: { enabled: true, start: '10:00', end: '11:00' } } } })
    await mod.runCollectionAlerts(fake.current!.db as never, MORNING)
    expect(outbox()[0].sendAfter).toBe(Date.parse('2026-12-20T05:30:00Z'))
  })

  it('skips paid, future, undated, archived and fully paid rows', async () => {
    const { docs } = fake.current!
    docs.set('crm_payments/a', row({ status: 'Paid', paid: 500000 }))
    docs.set('crm_payments/b', row({ due: '2026-12-20' }))
    docs.set('crm_payments/c', row({ due: '' }))
    docs.set('crm_payments/d', row({ archived: true }))
    docs.set('crm_payments/e', row({ paid: 500000 }))
    expect(await mod.runCollectionAlerts(fake.current!.db as never, MORNING)).toBe(1)
  })

  it('skips an uncertified milestone row until it is certified', async () => {
    fake.current!.docs.set('crm_payments/D1-m1', row({ needsCertification: true }))
    expect(await mod.runCollectionAlerts(fake.current!.db as never, MORNING)).toBe(0)
    fake.current!.docs.set('milestone_certs/palm_slab', { certifiedAt: 1 })
    expect(await mod.runCollectionAlerts(fake.current!.db as never, MORNING)).toBe(1)
  })

  it('does nothing for a row nobody owns when no recipients are set', async () => {
    fake.current!.docs.set('crm_payments/D1-m1', row({ execEmail: '' }))
    expect(await mod.runCollectionAlerts(fake.current!.db as never, MORNING)).toBe(0)
  })
})

describe('cancelled bookings', () => {
  it('raise no overdue alert, until restored', async () => {
    const db = fake.current!.db as never
    fake.current!.docs.set('crm_payments/D1-m1', row({ bookingId: 'B1' }))
    for (const booking of [{ status: 'cancelled' }, { archived: true }]) {
      fake.current!.docs.set('crm_bookings/B1', booking)
      expect(await mod.runCollectionAlerts(db, MORNING)).toBe(0)
    }
    expect(outbox()).toHaveLength(0)
    fake.current!.docs.set('crm_bookings/B1', { status: 'confirmed', archived: false })
    expect(await mod.runCollectionAlerts(db, MORNING)).toBe(1)
  })
})

describe('charge names in alerts', () => {
  it('uses the admin label of the charge type as it is now', async () => {
    fake.current!.docs.set('shared_documents/crm_settings', { doc: { lists: { chargeTypes: [{ id: 'Legal', label: 'Advocate fee', active: true }] } } })
    fake.current!.docs.set('crm_payments/D1-m1', row({ kind: 'charge', chargeType: 'Legal', milestone: 'Legal' }))
    await mod.runCollectionAlerts(fake.current!.db as never, MORNING)
    expect(String(outbox()[0].body)).toContain('"Advocate fee"')
  })
})
