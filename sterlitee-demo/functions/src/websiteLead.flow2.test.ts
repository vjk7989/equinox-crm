import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Data = Record<string, unknown>
type Ref = { path: string }

// In-memory Firestore: transactions buffer writes and commit them only when the callback resolves.
const fake = vi.hoisted(() => {
  const docs = new Map<string, Data>()
  const writes: Array<{ op: 'set' | 'create' | 'update'; path: string; data: Data }> = []
  const reads: string[] = []
  let autoId = 0
  const snapshot = (path: string) => ({ exists: docs.has(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) })
  const db = {
    fail: null as null | Error,
    queryFail: null as null | Error,
    doc: (path: string): Ref & { get: () => Promise<ReturnType<typeof snapshot>> } => ({ path, get: async () => { reads.push(path); return snapshot(path) } }),
    collection: (name: string) => {
      // Minimal equality queries for the HR availability lookup.
      const query = (filters: [string, unknown][]): { where: (field: string, op: string, value: unknown) => unknown; limit: () => unknown; get: () => Promise<unknown> } => ({
        where: (field: string, _op: string, value: unknown) => query([...filters, [field, value]]),
        limit: () => query(filters),
        get: async () => {
          if (db.queryFail && name.startsWith('hr_')) throw db.queryFail
          const found = [...docs.entries()].filter(([path, data]) => path.startsWith(`${name}/`) && filters.every(([field, value]) => data[field] === value))
          return { docs: found.map(([path, data]) => ({ id: path.slice(name.length + 1), data: () => structuredClone(data) })) }
        },
      })
      return { doc: (id?: string) => ({ path: `${name}/${id ?? `auto-${++autoId}`}` }), ...query([]) }
    },
    runTransaction: async (work: (tx: unknown) => Promise<unknown>) => {
      if (db.fail) throw db.fail
      const pending: Array<() => void> = []
      const tx = {
        get: async (ref: Ref & { get?: () => Promise<unknown> }) => (ref.get && !ref.path ? ref.get() : snapshot(ref.path)),
        set: (ref: Ref, data: Data, options?: { merge?: boolean }) => {
          pending.push(() => {
            docs.set(ref.path, options?.merge ? { ...(docs.get(ref.path) ?? {}), ...data } : data)
            writes.push({ op: 'set', path: ref.path, data })
          })
        },
        update: (ref: Ref, data: Data) => {
          pending.push(() => {
            const current = docs.get(ref.path)
            if (!current) throw new Error('NOT_FOUND')
            const next: Data = { ...current }
            for (const [key, value] of Object.entries(data)) next[key] = value && typeof value === 'object' && '__union' in value ? [...((current[key] as unknown[]) ?? []), ...(value as { __union: unknown[] }).__union] : value
            docs.set(ref.path, next)
            writes.push({ op: 'update', path: ref.path, data })
          })
        },
        create: (ref: Ref, data: Data) => {
          pending.push(() => {
            if (docs.has(ref.path)) throw new Error('ALREADY_EXISTS')
            docs.set(ref.path, data)
            writes.push({ op: 'create', path: ref.path, data })
          })
        },
      }
      const result = await work(tx)
      pending.forEach(apply => apply())
      return result
    },
  }
  return { docs, writes, reads, db, reset: () => { docs.clear(); writes.length = 0; reads.length = 0; autoId = 0; db.fail = null; db.queryFail = null } }
})


vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => 'SERVER_TIME', arrayUnion: (...items: unknown[]) => ({ __union: items }) } }))
vi.mock('firebase-functions/v2/https', () => ({ onRequest: (handler: unknown) => handler }))
vi.mock('node:crypto', async importOriginal => {
  const real = await importOriginal<typeof import('node:crypto')>()
  return { ...real, default: real, timingSafeEqual: vi.fn(real.timingSafeEqual) }
})

import { timingSafeEqual } from 'node:crypto'
import { websiteLead } from './websiteLead'

type Response = { statusCode: number; body: any }
const KEY = 'site-key-0123456789'
const NOW = new Date('2026-12-16T10:00:00.000Z') // 15:30 IST
const TODAY = '2026-12-16'
const enquiry = (extra: Data = {}): Data => ({ name: 'Test Person', mobile: '+91 98765 00001', email: 'Test@Example.com', source: 'Book a visit', pageUrl: 'https://example.com/plots', message: 'Please call', utm_source: 'google', ...extra })
const call = async (body: unknown, options: { method?: string; key?: string | null } = {}): Promise<Response> => {
  const response: Response = { statusCode: 0, body: undefined }
  const res = { status: (code: number) => { response.statusCode = code; return res }, json: (payload: unknown) => { response.body = payload; return res } }
  const key = options.key === undefined ? KEY : options.key
  const headers: Record<string, string> = key === null ? {} : { 'x-webhook-key': key }
  const req = { method: options.method ?? 'POST', body, get: (name: string) => headers[name.toLowerCase()] }
  await (websiteLead as unknown as (req: unknown, res: unknown) => Promise<void>)(req, res)
  return response
}
const leads = () => [...fake.docs.entries()].filter(([path]) => path.startsWith('crm_leads/')).map(([, data]) => data)
const visits = () => [...fake.docs.entries()].filter(([path]) => path.startsWith('crm_visits/')).map(([, data]) => data)
const seedLeads = (added: Data[]) => added.forEach(lead => fake.docs.set(`crm_leads/${String(lead.id)}`, { ...lead, phoneKey: String(lead.phone ?? '').replace(/\D/g, '').slice(-10) }))
const activities = () => fake.writes.filter(write => write.path.startsWith('lead_activities/'))
const setWebsite = (website: unknown, googleAds?: unknown) => fake.docs.set('shared_documents/crm_settings', { doc: { website, ...(googleAds ? { googleAds } : {}) } })

beforeEach(() => {
  fake.reset()
  vi.mocked(timingSafeEqual).mockClear()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  fake.docs.set('integrations/website', { key: KEY, nextIndex: 0 })
  fake.docs.set('shared_documents/access', { doc: { users: ['Ravi', 'Meera', 'Kavya', 'Arjun'].map(name => ({ name, email: `${name.toLowerCase()}@sterlitee.com`, status: 'Active' })) } })
  fake.docs.set('integrations/googleAds', { key: 'ads-key', assignees: ['Ravi', 'Meera'], nextIndex: 5 })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})


const TOKEN = 'AbCdEfGhIjKlMnOpQrStUv'
const VISIT = { date: '2026-12-17', time: '10:00' }
const WHEN = '2026-12-17T04:30:00.000Z'
const lead = (id: string, extra: Data = {}) => ({ id, name: `Lead ${id}`, phone: `98765000${id.slice(-2)}`, status: 'pre-fresh', exec: 'Ravi', execEmail: 'ravi@sterlitee.com', ...extra })
const callGet = async (query: Data, key: string | null = KEY): Promise<Response> => {
  const response: Response = { statusCode: 0, body: undefined }
  const res = { status: (code: number) => { response.statusCode = code; return res }, json: (payload: unknown) => { response.body = payload; return res } }
  const headers: Record<string, string> = key === null ? {} : { 'x-webhook-key': key }
  await (websiteLead as unknown as (req: unknown, res: unknown) => Promise<void>)({ method: 'GET', query, get: (name: string) => headers[name.toLowerCase()] }, res)
  return response
}
const statusOf = (id: string) => (fake.docs.get(`crm_visits/${id}`) as Data).status

describe('booking by token', () => {
  it('attaches the visit to the token lead ahead of the phone match, without creating a lead', async () => {
    seedLeads([lead('L-01', { bookingToken: TOKEN, phone: '9000000001' }), lead('L-02', { phone: '9876500001' })])
    const out = await call(enquiry({ mobile: '+91 98765 00001', lt: TOKEN, visit: VISIT }))
    expect(out.body).toMatchObject({ ok: true, leadId: 'L-01', visit: 'booked' })
    expect(leads()).toHaveLength(2)
    expect(visits()).toHaveLength(1)
    expect(visits()[0]).toMatchObject({ leadId: 'L-01', status: 'Scheduled', when: WHEN })
    expect(fake.docs.get('crm_leads/L-01')).toMatchObject({ status: 'sm-sv-scheduled' })
    expect(fake.docs.get('crm_leads/L-02')).toMatchObject({ status: 'pre-fresh' })
  })
  it.each([['unknown token', 'ZzZzZzZzZzZzZzZzZzZzZz'], ['wrong length', 'short'], ['not a string', 12345], ['invalid characters', 'AbCdEfGhIjKlMnOpQrSt<>']])('a bad token (%s) falls back to the phone match', async (_label, lt) => {
    seedLeads([lead('L-01', { bookingToken: TOKEN, phone: '9000000001' }), lead('L-02', { phone: '9876500001' })])
    const out = await call(enquiry({ mobile: '+91 98765 00001', lt, visit: VISIT }))
    expect(out.body).toMatchObject({ ok: true, leadId: 'L-02', visit: 'booked' })
  })
  it('a bad token with no phone match creates a new lead as today', async () => {
    const out = await call(enquiry({ lt: TOKEN, visit: VISIT }))
    expect(out.body).toMatchObject({ ok: true, visit: 'booked' })
    expect(leads()).toHaveLength(1)
  })
  it('cancels the other future Scheduled and Rescheduled visits and logs one activity', async () => {
    seedLeads([lead('L-01', { bookingToken: TOKEN, status: 'sm-sv-scheduled' })])
    fake.docs.set('crm_visits/V-old1', { leadId: 'L-01', status: 'Scheduled', when: '2026-12-20T05:00:00.000Z' })
    fake.docs.set('crm_visits/V-old2', { leadId: 'L-01', status: 'Rescheduled', when: '2026-12-22T05:00:00.000Z' })
    fake.docs.set('crm_visits/V-done', { leadId: 'L-01', status: 'Done', when: '2026-12-22T05:00:00.000Z' })
    fake.docs.set('crm_visits/V-past', { leadId: 'L-01', status: 'Scheduled', when: '2026-12-10T05:00:00.000Z' })
    fake.docs.set('crm_visits/V-other', { leadId: 'L-99', status: 'Scheduled', when: '2026-12-20T05:00:00.000Z' })
    const out = await call(enquiry({ lt: TOKEN, visit: VISIT }))
    expect(out.body).toMatchObject({ leadId: 'L-01', visit: 'booked' })
    expect([statusOf('V-old1'), statusOf('V-old2'), statusOf('V-done'), statusOf('V-past'), statusOf('V-other')]).toEqual(['Cancelled', 'Cancelled', 'Done', 'Scheduled', 'Scheduled'])
    expect(activities().filter(write => write.data.body === 'Rescheduled via WhatsApp link')).toHaveLength(1)
    expect(visits().filter(visit => visit.status === 'Scheduled' && visit.leadId === 'L-01' && visit.when === WHEN)).toHaveLength(1)
  })
  it('does not cancel anything when the new slot is unavailable', async () => {
    seedLeads([lead('L-01', { bookingToken: TOKEN })])
    fake.docs.set('crm_visits/V-old1', { leadId: 'L-01', status: 'Scheduled', when: '2026-12-20T05:00:00.000Z' })
    const out = await call(enquiry({ lt: TOKEN, visit: { date: '2026-12-10', time: '10:00' } }))
    expect(out.body).toMatchObject({ leadId: 'L-01', visit: 'unavailable' })
    expect(statusOf('V-old1')).toBe('Scheduled')
  })
  it('a phone-matched booking without a token does not cancel existing visits', async () => {
    seedLeads([lead('L-02', { phone: '9876500001' })])
    fake.docs.set('crm_visits/V-old1', { leadId: 'L-02', status: 'Scheduled', when: '2026-12-20T05:00:00.000Z' })
    await call(enquiry({ mobile: '+91 98765 00001', visit: VISIT }))
    expect(statusOf('V-old1')).toBe('Scheduled')
  })
})

describe('prefill GET', () => {
  it('returns name and phone for a valid token', async () => {
    seedLeads([lead('L-01', { bookingToken: TOKEN, name: 'Asha Rao', phone: '9876543210', email: 'secret@example.com' })])
    const out = await callGet({ lt: TOKEN })
    expect(out).toEqual({ statusCode: 200, body: { name: 'Asha Rao', phone: '9876543210' } })
  })
  it.each([['unknown', 'ZzZzZzZzZzZzZzZzZzZzZz'], ['malformed', 'x'], ['missing', undefined], ['array', [TOKEN]]])('returns 404 for a %s token', async (_label, lt) => {
    seedLeads([lead('L-01', { bookingToken: TOKEN })])
    expect((await callGet({ lt })).statusCode).toBe(404)
  })
  it('needs the website key like POST, and does not log the token', async () => {
    seedLeads([lead('L-01', { bookingToken: TOKEN })])
    expect((await callGet({ lt: TOKEN }, null)).statusCode).toBe(401)
    expect((await callGet({ lt: TOKEN }, 'wrong-key-0123456789')).statusCode).toBe(401)
    await callGet({ lt: TOKEN })
    await callGet({ lt: 'ZzZzZzZzZzZzZzZzZzZzZz' })
    for (const spy of [console.warn, console.error, console.log]) expect(JSON.stringify(vi.mocked(spy).mock?.calls ?? [])).not.toContain(TOKEN)
  })
  it('other methods are still refused', async () => {
    expect((await call({}, { method: 'PUT' })).statusCode).toBe(405)
    expect((await call({}, { method: 'DELETE' })).statusCode).toBe(405)
  })
})
