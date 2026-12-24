import { beforeEach, describe, expect, it, vi } from 'vitest'
import { authed, createFake } from './phase4/testKit'

const fake = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import('./phase4/testKit').createFake> }))
vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.current!.db }))
vi.mock('firebase-admin/storage', () => ({ getStorage: () => ({ bucket: () => fake.current!.bucket }) }))
vi.mock('firebase-functions/v2/https', async () => (await import('./phase4/testKit')).httpsMock())
vi.mock('firebase-functions/v2/scheduler', async () => (await import('./phase4/testKit')).schedulerMock())
const mod = await import('./serviceRequests')

type Handler = (request: unknown) => Promise<Record<string, unknown>>
const create = (data: unknown, auth = authed('exe@x.com')) => (mod.serviceCreate as unknown as Handler)({ data, auth })
const update = (data: unknown, email = 'exe@x.com') => (mod.serviceUpdate as unknown as Handler)({ data, auth: authed(email) })
const portal = (id: string) => authed('buyer@x.com', { portalCustomerId: id })
const notes = () => [...fake.current!.docs.entries()].filter(([path]) => path.startsWith('notifications/')).map(([, data]) => data)

beforeEach(() => {
  fake.current = createFake()
  const { docs } = fake.current
  docs.set('allowlist/exe@x.com', { role: 'executive' })
  docs.set('crm_bookings/B-D1', { customerId: 'c1', projectId: 'palm', archived: false, handover: { dlpEndsOn: '2099-01-01' } })
  docs.set('crm_customers/c1', { execEmail: 'Owner@x.com' })
})

describe('serviceCreate', () => {
  it('numbers the request, sets the owner and the SLA target from the category', async () => {
    const result = await create({ bookingId: 'B-D1', category: 'Plumbing', description: 'Tap leaks' })
    expect(result.number).toMatch(/^SDL\/SRV\/\d{4}-\d{2}\/0001$/)
    const row = fake.current!.docs.get(`crm_service_requests/${result.id}`) as Record<string, unknown>
    expect(row).toMatchObject({ kind: 'complaint', category: 'Plumbing', ownerEmail: 'owner@x.com', status: 'Open', source: 'staff', escalatedAt: null, customerId: 'c1', archived: false })
    expect(Date.parse(String(row.targetAt)) - Date.parse(String(row.createdAt))).toBe(48 * 3_600_000)
    expect((row.history as unknown[]).length).toBe(1)
    expect((await create({ bookingId: 'B-D1', category: 'Plumbing', description: 'again' })).number).toMatch(/^SDL\/SRV\/\d{4}-\d{2}\/0002$/)
  })

  it('takes the SLA hours from admin settings and flags defects inside the DLP', async () => {
    fake.current!.docs.set('shared_documents/crm_settings', { doc: { lists: { serviceCategories: [{ id: 'Structural defect', label: 'Structural defect', active: true, slaHours: 10, kind: 'defect', escalateTo: '' }] } } })
    const result = await create({ bookingId: 'B-D1', category: 'Structural defect', description: 'Crack' })
    const row = fake.current!.docs.get(`crm_service_requests/${result.id}`) as Record<string, unknown>
    expect(row).toMatchObject({ kind: 'defect', underDlp: true })
    expect(Date.parse(String(row.targetAt)) - Date.parse(String(row.createdAt))).toBe(10 * 3_600_000)
  })

  it('lets a portal customer raise a request on their own booking only', async () => {
    const own = await create({ bookingId: 'B-D1', category: 'Electrical', description: 'No power' }, portal('c1'))
    expect(fake.current!.docs.get(`crm_service_requests/${own.id}`)).toMatchObject({ source: 'portal', createdBy: 'buyer@x.com' })
    await expect(create({ bookingId: 'B-D1', category: 'Electrical', description: 'x' }, portal('c2'))).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it('refuses strangers, unknown categories, empty text and unknown bookings', async () => {
    await expect(create({ bookingId: 'B-D1', category: 'Plumbing', description: 'x' }, authed('nobody@x.com'))).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(create({ bookingId: 'B-D1', category: 'Nope', description: 'x' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(create({ bookingId: 'B-D1', category: 'Plumbing', description: ' ' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(create({ bookingId: 'zzz', category: 'Plumbing', description: 'x' })).rejects.toMatchObject({ code: 'not-found' })
  })
})

describe('serviceUpdate', () => {
  it('keeps a history of every change and tracks closing and reopening', async () => {
    const { id } = await create({ bookingId: 'B-D1', category: 'Plumbing', description: 'Tap' })
    await update({ id, status: 'In progress', note: 'Plumber booked', ownerEmail: 'Fix@x.com' })
    await update({ id, status: 'Resolved' })
    const closed = fake.current!.docs.get(`crm_service_requests/${id}`) as { status: string; ownerEmail: string; closedAt: string | null; history: { action: string; status?: string; note?: string }[] }
    expect(closed).toMatchObject({ status: 'Resolved', ownerEmail: 'fix@x.com' })
    expect(closed.closedAt).toBeTruthy()
    expect(closed.history.map(h => h.status)).toEqual(['Open', 'In progress', 'Resolved'])
    expect(closed.history[1].note).toBe('Plumber booked')
    await update({ id, status: 'Open' })
    expect((fake.current!.docs.get(`crm_service_requests/${id}`) as { closedAt: unknown }).closedAt).toBeNull()
  })

  it('refuses unknown status, empty change, bad owner and unknown request', async () => {
    const { id } = await create({ bookingId: 'B-D1', category: 'Plumbing', description: 'Tap' })
    await expect(update({ id, status: 'Nope' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(update({ id })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(update({ id, ownerEmail: 'bad' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(update({ id: 'zzz', note: 'x' })).rejects.toMatchObject({ code: 'not-found' })
  })
})

describe('runServiceEscalation', () => {
  const FUTURE = new Date(Date.now() + 100 * 3_600_000)
  const open = async () => (await create({ bookingId: 'B-D1', category: 'Plumbing', description: 'Tap' })).id as string

  it('notifies the escalateTo target once, marks the request and logs it', async () => {
    fake.current!.docs.set('shared_documents/crm_settings', { doc: { lists: { serviceCategories: [{ id: 'Plumbing', label: 'Plumbing', active: true, slaHours: 48, kind: 'complaint', escalateTo: 'head@x.com' }] } } })
    const id = await open()
    const db = fake.current!.db as never
    expect(await mod.runServiceEscalation(db, new Date())).toBe(0)
    expect(await mod.runServiceEscalation(db, FUTURE)).toBe(1)
    expect(await mod.runServiceEscalation(db, FUTURE)).toBe(0)
    expect(notes()).toHaveLength(1)
    expect(notes()[0]).toMatchObject({ toEmail: 'head@x.com', kind: 'service_escalated' })
    const row = fake.current!.docs.get(`crm_service_requests/${id}`) as { escalatedAt: string; history: { action: string }[] }
    expect(row.escalatedAt).toBeTruthy()
    expect(row.history.at(-1)?.action).toBe('escalated')
  })

  it('falls back to admins, and never escalates closed requests', async () => {
    fake.current!.docs.set('shared_documents/access', { doc: { users: [{ email: 'adm@x.com', roleId: 'admin', status: 'Active' }] } })
    const id = await open()
    await update({ id, status: 'Closed' })
    expect(await mod.runServiceEscalation(fake.current!.db as never, FUTURE)).toBe(0)
    await update({ id, status: 'Open' })
    expect(await mod.runServiceEscalation(fake.current!.db as never, FUTURE)).toBe(1)
    expect(notes().map(n => n.toEmail)).toEqual(['adm@x.com'])
  })

  it('leaves the request unmarked when nobody can be told', async () => {
    const id = await open()
    expect(await mod.runServiceEscalation(fake.current!.db as never, FUTURE)).toBe(0)
    expect((fake.current!.docs.get(`crm_service_requests/${id}`) as { escalatedAt: unknown }).escalatedAt).toBeNull()
  })
})
