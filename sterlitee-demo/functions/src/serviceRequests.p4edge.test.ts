// P4-22a edge cases: portal access, SLA settings and deadline boundaries, status list, closedAt, escalation retries.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { authed, createFake } from './phase4/testKit'

const fake = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import('./phase4/testKit').createFake> }))
vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.current!.db }))
vi.mock('firebase-admin/storage', () => ({ getStorage: () => ({ bucket: () => fake.current!.bucket }) }))
vi.mock('firebase-functions/v2/https', async () => (await import('./phase4/testKit')).httpsMock())
vi.mock('firebase-functions/v2/scheduler', async () => (await import('./phase4/testKit')).schedulerMock())
const mod = await import('./serviceRequests')

type Handler = (request: unknown) => Promise<Record<string, unknown>>
const create = (data: unknown, auth: unknown = authed('exe@x.com')) => (mod.serviceCreate as unknown as Handler)({ data, auth })
const update = (data: unknown, auth: unknown = authed('exe@x.com')) => (mod.serviceUpdate as unknown as Handler)({ data, auth })
const portal = (id: unknown, extra: Record<string, unknown> = {}) => authed('buyer@x.com', { portalCustomerId: id, ...extra })
const requests = () => [...fake.current!.docs.entries()].filter(([path]) => path.startsWith('crm_service_requests/'))
const notes = () => [...fake.current!.docs.entries()].filter(([path]) => path.startsWith('notifications/')).map(([, data]) => data)
const settings = (doc: Record<string, unknown>) => fake.current!.docs.set('shared_documents/crm_settings', { doc })
const category = (over: Record<string, unknown>) => ({ id: 'Plumbing', label: 'Plumbing', active: true, slaHours: 48, kind: 'complaint', escalateTo: '', ...over })
const NOW = Date.parse('2026-12-20T06:00:00Z')

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  fake.current = createFake()
  const { docs } = fake.current
  docs.set('allowlist/exe@x.com', { role: 'executive' })
  docs.set('crm_bookings/B-D1', { customerId: 'c1', projectId: 'palm', archived: false, handover: { dlpEndsOn: '2026-12-20' } })
  docs.set('crm_bookings/B-D2', { customerId: 'c2', projectId: 'palm', archived: false })
  docs.set('crm_customers/c1', { execEmail: 'owner@x.com' })
})
afterEach(() => { vi.useRealTimers() })

describe('serviceCreate: portal access', () => {
  it('a customer token for another customer\'s booking is refused and nothing is written', async () => {
    await expect(create({ bookingId: 'B-D2', category: 'Plumbing', description: 'x' }, portal('c1'))).rejects.toMatchObject({ code: 'permission-denied' })
    expect(requests()).toHaveLength(0)
  })

  it('a customer token on a booking with no customer is refused', async () => {
    fake.current!.docs.set('crm_bookings/B-D3', { customerId: '', projectId: 'palm', archived: false })
    await expect(create({ bookingId: 'B-D3', category: 'Plumbing', description: 'x' }, portal('c1'))).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it('a signed-in user with no claim and no allowlist entry is refused', async () => {
    await expect(create({ bookingId: 'B-D1', category: 'Plumbing', description: 'x' }, authed('buyer@x.com'))).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it('an empty or non-string claim is no claim: the caller must be staff', async () => {
    await expect(create({ bookingId: 'B-D1', category: 'Plumbing', description: 'x' }, portal(''))).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(create({ bookingId: 'B-D1', category: 'Plumbing', description: 'x' }, portal(['c1']))).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it('a portal claim with an unverified email or no email is refused', async () => {
    await expect(create({ bookingId: 'B-D1', category: 'Plumbing', description: 'x' }, portal('c1', { email_verified: false }))).rejects.toMatchObject({ code: 'unauthenticated' })
    await expect(create({ bookingId: 'B-D1', category: 'Plumbing', description: 'x' }, { token: { portalCustomerId: 'c1', email_verified: true } })).rejects.toMatchObject({ code: 'unauthenticated' })
  })

  it('no auth at all is refused', async () => {
    await expect(create({ bookingId: 'B-D1', category: 'Plumbing', description: 'x' }, null)).rejects.toMatchObject({ code: 'unauthenticated' })
  })

  it('a portal request is marked as such and the owner is the buyer\'s executive', async () => {
    const result = await create({ bookingId: 'B-D1', category: 'Plumbing', description: 'Tap' }, portal('c1'))
    expect(fake.current!.docs.get(`crm_service_requests/${result.id}`)).toMatchObject({ source: 'portal', createdBy: 'buyer@x.com', ownerEmail: 'owner@x.com' })
  })

  it('a traversal booking id is refused before any read', async () => {
    for (const bookingId of ['..', '../B-D1', 'B-D1/x']) await expect(create({ bookingId, category: 'Plumbing', description: 'x' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})

describe('serviceCreate: SLA from the admin list', () => {
  it('a 1 hour SLA sets the target exactly one hour on', async () => {
    settings({ lists: { serviceCategories: [category({ slaHours: 1 })] } })
    const result = await create({ bookingId: 'B-D1', category: 'Plumbing', description: 'x' })
    expect(result.targetAt).toBe(new Date(NOW + 3_600_000).toISOString())
  })

  it('a fractional SLA is rounded to whole hours by the list', async () => {
    settings({ lists: { serviceCategories: [category({ slaHours: 2.4 })] } })
    expect((await create({ bookingId: 'B-D1', category: 'Plumbing', description: 'x' })).targetAt).toBe(new Date(NOW + 2 * 3_600_000).toISOString())
  })

  it('a huge SLA is capped by the list at one year', async () => {
    settings({ lists: { serviceCategories: [category({ slaHours: 1e9 })] } })
    expect((await create({ bookingId: 'B-D1', category: 'Plumbing', description: 'x' })).targetAt).toBe(new Date(NOW + 8760 * 3_600_000).toISOString())
  })

  // BUG serviceRequests.ts:50: listsLib `count` (listsLib.ts:171) clamps a 0 or negative slaHours to 0, and computeTargetAt then throws a
  // plain Error, so the caller gets an opaque 'internal' instead of a clear refusal. Fix: before computeTargetAt,
  // `if (!(category.slaHours > 0)) throw new HttpsError('failed-precondition', 'This category has no SLA hours set')`
  // (or clamp slaHours to a minimum of 1 in listsLib FLAGS.serviceCategories).
  it('a category with 0 SLA hours is refused with a clear callable error', async () => {
    settings({ lists: { serviceCategories: [category({ slaHours: 0 })] } })
    await expect(create({ bookingId: 'B-D1', category: 'Plumbing', description: 'x' })).rejects.toMatchObject({ code: 'failed-precondition' })
  })

  it('a category with negative SLA hours is refused with a clear callable error', async () => {
    settings({ lists: { serviceCategories: [category({ slaHours: -5 })] } })
    await expect(create({ bookingId: 'B-D1', category: 'Plumbing', description: 'x' })).rejects.toMatchObject({ code: 'failed-precondition' })
  })

  it('a 0 SLA category never writes a request without a deadline', async () => {
    settings({ lists: { serviceCategories: [category({ slaHours: 0 })] } })
    await expect(create({ bookingId: 'B-D1', category: 'Plumbing', description: 'x' })).rejects.toBeTruthy()
    expect(requests()).toHaveLength(0)
  })

  it('a hidden category is refused; ids are matched exactly (case matters)', async () => {
    settings({ lists: { serviceCategories: [category({ active: false })] } })
    await expect(create({ bookingId: 'B-D1', category: 'Plumbing', description: 'x' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(create({ bookingId: 'B-D1', category: 'plumbing', description: 'x' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(create({ bookingId: 'B-D1', category: 'Electrical', description: 'x' })).resolves.toMatchObject({ status: 'Open' })
  })

  it('the first active open status is used when the admin hides "Open"', async () => {
    settings({ lists: { serviceStatuses: [{ id: 'Open', label: 'Open', active: false, closed: false }] } })
    expect((await create({ bookingId: 'B-D1', category: 'Plumbing', description: 'x' })).status).toBe('In progress')
  })

  it('a defect is under DLP on the last DLP day (IST) and not the day after', async () => {
    const inside = await create({ bookingId: 'B-D1', category: 'Structural defect', description: 'Crack' })
    expect(fake.current!.docs.get(`crm_service_requests/${inside.id}`)).toMatchObject({ kind: 'defect', underDlp: true })
    vi.setSystemTime(Date.parse('2026-12-20T18:30:00Z')) // 00:00 IST on 21 Dec
    const after = await create({ bookingId: 'B-D1', category: 'Structural defect', description: 'Crack' })
    expect(fake.current!.docs.get(`crm_service_requests/${after.id}`)).toMatchObject({ underDlp: false })
  })

  it('the srv series keeps counting across categories and kinds', async () => {
    const a = await create({ bookingId: 'B-D1', category: 'Plumbing', description: 'x' })
    const b = await create({ bookingId: 'B-D1', category: 'Structural defect', description: 'y' })
    expect([a.number, b.number]).toEqual(['SDL/SRV/2026-27/0001', 'SDL/SRV/2026-27/0002'])
  })
})

describe('serviceUpdate', () => {
  const seed = async () => (await create({ bookingId: 'B-D1', category: 'Plumbing', description: 'x' })).id as string

  it('a portal customer cannot update, even their own request', async () => {
    const id = await seed()
    await expect(update({ id, status: 'Closed' }, portal('c1'))).rejects.toMatchObject({ code: 'permission-denied' })
    expect(fake.current!.docs.get(`crm_service_requests/${id}`)).toMatchObject({ status: 'Open', closedAt: null })
  })

  it('a status not in the list, or hidden, is refused', async () => {
    const id = await seed()
    await expect(update({ id, status: 'Done' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(update({ id, status: 'resolved' })).rejects.toMatchObject({ code: 'invalid-argument' })
    settings({ lists: { serviceStatuses: [{ id: 'Resolved', label: 'Resolved', active: false, closed: true }] } })
    await expect(update({ id, status: 'Resolved' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })

  it('history only grows: earlier entries are kept verbatim', async () => {
    const id = await seed()
    const before = structuredClone((fake.current!.docs.get(`crm_service_requests/${id}`) as { history: unknown[] }).history)
    await update({ id, note: 'Called the buyer' })
    await update({ id, ownerEmail: 'Fixer@X.com' })
    const after = (fake.current!.docs.get(`crm_service_requests/${id}`) as { history: Record<string, unknown>[]; ownerEmail: string })
    expect(after.history.slice(0, 1)).toEqual(before)
    expect(after.history).toHaveLength(3)
    expect(after.history[2]).toMatchObject({ ownerEmail: 'fixer@x.com', by: 'exe@x.com' })
    expect(after.ownerEmail).toBe('fixer@x.com')
  })

  it('a note-only update leaves status and closedAt alone', async () => {
    const id = await seed()
    await update({ id, status: 'Resolved' })
    const closedAt = (fake.current!.docs.get(`crm_service_requests/${id}`) as Record<string, unknown>).closedAt
    expect(closedAt).toBeTruthy()
    vi.setSystemTime(NOW + 60_000)
    await update({ id, note: 'follow-up' })
    expect(fake.current!.docs.get(`crm_service_requests/${id}`)).toMatchObject({ status: 'Resolved', closedAt })
  })

  it('closedAt is set on a closed status, cleared on reopen, set again on closing again', async () => {
    const id = await seed()
    await update({ id, status: 'Closed' })
    expect((fake.current!.docs.get(`crm_service_requests/${id}`) as Record<string, unknown>).closedAt).toBe(new Date(NOW).toISOString())
    await update({ id, status: 'In progress' })
    expect(fake.current!.docs.get(`crm_service_requests/${id}`)).toMatchObject({ closedAt: null, status: 'In progress' })
    vi.setSystemTime(NOW + 3_600_000)
    await update({ id, status: 'Resolved' })
    expect((fake.current!.docs.get(`crm_service_requests/${id}`) as Record<string, unknown>).closedAt).toBe(new Date(NOW + 3_600_000).toISOString())
  })

  it('a custom closed status set by the admin also sets closedAt', async () => {
    const id = await seed()
    settings({ lists: { serviceStatuses: [{ id: 'c-withdrawn', label: 'Withdrawn', active: true, closed: true }] } })
    await update({ id, status: 'c-withdrawn' })
    expect((fake.current!.docs.get(`crm_service_requests/${id}`) as Record<string, unknown>).closedAt).toBeTruthy()
  })

  it('refuses an archived request and an id with a slash', async () => {
    const id = await seed()
    fake.current!.docs.set(`crm_service_requests/${id}`, { ...fake.current!.docs.get(`crm_service_requests/${id}`), archived: true })
    await expect(update({ id, note: 'x' })).rejects.toMatchObject({ code: 'failed-precondition' })
    await expect(update({ id: `${id}/../x`, note: 'x' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})

describe('runServiceEscalation', () => {
  const TARGET = '2026-12-20T06:00:00.000Z'
  const seed = (over: Record<string, unknown> = {}, id = 'S1') => fake.current!.docs.set(`crm_service_requests/${id}`, { number: 'SDL/SRV/2026-27/0001', category: 'Plumbing', status: 'Open', targetAt: TARGET, escalatedAt: null, history: [], ownerEmail: 'owner@x.com', archived: false, ...over })
  const admins = () => fake.current!.docs.set('shared_documents/access', { doc: { users: [{ email: 'admin@x.com', roleId: 'admin', status: 'Active' }, { email: 'ops@x.com', roleId: 'ops', status: 'Active' }] } })
  const escalate = (ms: number) => mod.runServiceEscalation(fake.current!.db as never, new Date(ms))
  const at = Date.parse(TARGET)

  beforeEach(() => { admins() })

  it('exactly at the SLA deadline nothing happens; one minute past it escalates', async () => {
    seed()
    expect(await escalate(at)).toBe(0)
    expect(notes()).toHaveLength(0)
    expect(await escalate(at + 60_000)).toBe(1)
    expect(fake.current!.docs.get('crm_service_requests/S1')).toMatchObject({ escalatedAt: new Date(at + 60_000).toISOString() })
  })

  it('escalates once: later runs do nothing', async () => {
    seed()
    await escalate(at + 60_000)
    const count = notes().length
    expect(await escalate(at + 3_600_000)).toBe(0)
    expect(notes()).toHaveLength(count)
  })

  it('escalateTo as a role reaches its active holders', async () => {
    settings({ lists: { serviceCategories: [category({ escalateTo: 'ops' })] } })
    seed()
    await escalate(at + 60_000)
    expect(notes().map(n => n.toEmail)).toEqual(['ops@x.com'])
  })

  it('an unknown escalateTo role falls back to admins', async () => {
    settings({ lists: { serviceCategories: [category({ escalateTo: 'no-such-role' })] } })
    seed()
    await escalate(at + 60_000)
    expect(notes().map(n => n.toEmail)).toEqual(['admin@x.com'])
  })

  // BUG serviceRequests.ts:116 via collectionAlerts.ts:34: an escalateTo like 'ops@' is taken as an address, so the admin
  // fallback never runs and the escalation goes to an undeliverable address. Fix: validate addresses in resolveRecipients (isValidEmail).
  it('an invalid escalateTo email falls back to admins', async () => {
    settings({ lists: { serviceCategories: [category({ escalateTo: 'ops@' })] } })
    seed()
    await escalate(at + 60_000)
    expect(notes().map(n => n.toEmail)).toEqual(['admin@x.com'])
  })

  it('a category the admin deleted or hid still escalates to admins', async () => {
    seed({ category: 'c-gone' })
    expect(await escalate(at + 60_000)).toBe(1)
    expect(notes().map(n => n.toEmail)).toEqual(['admin@x.com'])
  })

  it('a status not in the list counts as open and escalates; a closed status (even hidden) does not', async () => {
    seed({ status: 'c-legacy' }, 'S1')
    seed({ status: 'Resolved' }, 'S2')
    settings({ lists: { serviceStatuses: [{ id: 'Resolved', label: 'Resolved', active: false, closed: true }] } })
    expect(await escalate(at + 60_000)).toBe(1)
    expect(fake.current!.docs.get('crm_service_requests/S2')).toMatchObject({ escalatedAt: null })
  })

  it('a request with no or a garbage target is never escalated', async () => {
    seed({ targetAt: '' }, 'S1')
    seed({ targetAt: 'soon' }, 'S2')
    expect(await escalate(at + 86_400_000)).toBe(0)
  })

  it('archived requests are skipped', async () => {
    seed({ archived: true })
    expect(await escalate(at + 60_000)).toBe(0)
  })

  it('nobody to notify leaves it unmarked; it goes out on a later run once an admin exists', async () => {
    fake.current!.docs.set('shared_documents/access', { doc: { users: [] } })
    seed()
    expect(await escalate(at + 60_000)).toBe(0)
    expect(fake.current!.docs.get('crm_service_requests/S1')).toMatchObject({ escalatedAt: null })
    admins()
    expect(await escalate(at + 120_000)).toBe(1)
  })

  it('a rerun after a crash between alert and mark creates no duplicate notes', async () => {
    seed()
    await escalate(at + 60_000)
    const before = notes().length
    fake.current!.docs.set('crm_service_requests/S1', { ...fake.current!.docs.get('crm_service_requests/S1'), escalatedAt: null })
    await escalate(at + 120_000)
    expect(notes()).toHaveLength(before)
  })

  it('escalation mail respects quiet hours; the note uses kind service_escalated', async () => {
    seed()
    const night = Date.parse('2026-12-20T16:00:00Z') // 21:30 IST
    await escalate(night)
    const mail = [...fake.current!.docs.entries()].find(([path]) => path.startsWith('mail_outbox/'))![1]
    expect(mail.sendAfter).toBe(Date.parse('2026-12-21T03:30:00Z'))
    expect(notes()[0]).toMatchObject({ kind: 'service_escalated', serviceRequestId: 'S1' })
  })
})
