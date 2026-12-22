// Every producer of mail to an address with no lead, run through the real processMail and render.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createFake } from './phase4/testKit'
import { authed } from './phase4/testKit'

const fake = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import('./phase4/testKit').createFake> }))
vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', async original => ({ ...(await original<object>()), getFirestore: () => fake.current!.db }))
vi.mock('firebase-admin/storage', () => ({ getStorage: () => ({ bucket: () => ({ file: () => ({ download: async () => [Buffer.from('pdf')] }) }) }) }))
vi.mock('firebase-admin/auth', () => ({
  getAuth: () => ({ getUserByEmail: async () => ({ uid: 'u1', customClaims: {} }), setCustomUserClaims: async () => undefined, generateSignInWithEmailLink: async () => 'https://x.test/?a=1&b=2' }),
}))
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (first: unknown, second?: unknown) => second ?? first }
})
vi.mock('firebase-functions/v2/scheduler', async () => (await import('./phase4/testKit')).schedulerMock())

const { runCollectionAlerts } = await import('./collectionAlerts')
const { runServiceEscalation } = await import('./serviceRequests')
const { sendReminders } = await import('./demands')
const { loadCollectionSettings } = await import('./receipts')
const { portalInvite } = await import('./portal')
const { processMail } = await import('./mailSend')
const { emailKey } = await import('./mailLib')

const NOW = Date.parse('2026-12-20T06:00:00Z')
const db = () => fake.current!.db as never
const set = (path: string, data: Record<string, unknown>) => void fake.current!.docs.set(path, data)
const mails = () => [...fake.current!.docs.keys()].filter(path => path.startsWith('mail_outbox/')).map(path => path.split('/')[1])

const PRODUCERS: [string, () => Promise<unknown>, string][] = [
  ['collection alert', () => {
    set('crm_payments/p1', { booking: 'V-7', customer: 'Asha', customerId: 'c1', milestone: 'Slab', due: '2026-12-10', amount: 500000, paid: 0, status: 'Due', execEmail: 'exe@x.com' })
    return runCollectionAlerts(db(), new Date(NOW))
  }, 'exe@x.com'],
  ['collection alert with no customer', () => {
    set('crm_payments/p1', { booking: 'V-7', milestone: 'Slab', due: '2026-12-10', amount: 500000, paid: 0, status: 'Due', execEmail: 'exe@x.com' })
    return runCollectionAlerts(db(), new Date(NOW))
  }, 'exe@x.com'],
  ['service escalation', () => {
    set('shared_documents/access', { doc: { users: [{ email: 'adm@x.com', roleId: 'admin', status: 'Active' }] } })
    set('crm_service_requests/s1', { number: 'SR-1', category: 'Plumbing', status: 'Open', targetAt: '2026-12-01T00:00:00Z', escalatedAt: null, customerId: '' })
    return runServiceEscalation(db(), new Date(NOW))
  }, 'adm@x.com'],
  ['demand reminder', async () => {
    set('crm_demands/d1', { number: 'DM-1', status: 'open', dueOn: '2026-12-20', paymentIds: ['p1'], amountPaise: 100, customerId: 'c1', pdfPath: 'x.pdf', reminders: [] })
    set('crm_payments/p1', { amount: 1000, paid: 0 })
    set('crm_customers/c1', { applicants: [{ name: 'Asha', email: 'asha@buyer.com' }] })
    return sendReminders(db(), await loadCollectionSettings(db()), NOW)
  }, 'asha@buyer.com'],
  ['portal invite', () => {
    set('allowlist/boss@x.com', { role: 'admin' })
    set('crm_customers/c1', { applicants: [{ name: 'Asha', email: 'asha@buyer.com' }] })
    return (portalInvite as unknown as (request: unknown) => Promise<unknown>)({ auth: authed('boss@x.com'), data: { customerId: 'c1' } })
  }, 'asha@buyer.com'],
]

beforeEach(() => {
  fake.current = createFake()
  set('shared_documents/crm_settings', { doc: { mail: { enabled: true, sender: 'info@sterlitee.com' }, bookings: { reminders: [0] } } })
})

const deliver = async () => {
  const send = vi.fn(async (..._args: unknown[]) => 'm1')
  const statuses: unknown[] = []
  // Far enough ahead that nothing is still waiting for quiet hours.
  for (const id of mails()) statuses.push(await processMail(db(), id, { now: Date.now() + 2 * 86_400_000, send: send as never }))
  return { send, statuses }
}

describe.each(PRODUCERS)('%s', (_name, produce, to) => {
  it('is sent', async () => {
    await produce()
    expect(mails().length).toBeGreaterThan(0)
    const { send, statuses } = await deliver()
    expect(statuses.every(status => status === 'sent')).toBe(true)
    expect(send.mock.calls.map(call => call[1])).toContain(to)
  })
  it('respects an opt-out of the address', async () => {
    await produce()
    set(`mail_optouts/${emailKey(to)}`, {})
    const { send, statuses } = await deliver()
    expect(statuses).toContain('held')
    expect(send.mock.calls.map(call => call[1])).not.toContain(to)
  })
})

describe('rows that already failed', () => {
  it('stay failed', async () => {
    set('mail_outbox/old', { to: 'exe@x.com', category: 'utility', subject: 's', body: 'b', context: {}, status: 'failed', reason: 'no_recipient', sendAfter: 0 })
    const { send, statuses } = await deliver()
    expect(statuses).toEqual([null])
    expect(send).not.toHaveBeenCalled()
  })
})
