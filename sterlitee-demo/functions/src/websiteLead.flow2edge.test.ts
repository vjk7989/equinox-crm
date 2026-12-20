import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Data = Record<string, unknown>
type Ref = { path: string }

// Edge cases for B3 (token booking, reschedule, prefill GET), written from the plan's AC only. Harness copied from websiteLead.flow2.test.ts.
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
const rescheduled = () => activities().filter(write => write.data.body === 'Rescheduled via WhatsApp link')
const newVisits = () => [...fake.docs.entries()].filter(([path]) => path.startsWith('crm_visits/V-WS-')).map(([, data]) => data)

describe('token shape: exactly 22 base64url characters', () => {
  const PHONE_LEAD = () => lead('L-02', { phone: '9876500001' })
  it.each([
    ['21 characters', TOKEN.slice(0, 21)],
    ['23 characters', `${TOKEN}x`],
    ['22 with a +', 'AbCdEfGhIjKlMnOpQrSt+v'],
    ['22 with a /', 'AbCdEfGhIjKlMnOpQrSt/v'],
    ['22 with = padding', 'AbCdEfGhIjKlMnOpQrSt=='],
    ['surrounding spaces', ` ${TOKEN} `],
    ['empty string', ''],
    ['null', null],
    ['object', { $ne: null }],
  ])('%s is not a token: the phone match is used', async (_label, lt) => {
    seedLeads([lead('L-01', { bookingToken: typeof lt === 'string' && lt ? lt : TOKEN, phone: '9000000001' }), PHONE_LEAD()])
    const out = await call(enquiry({ mobile: '+91 98765 00001', lt, visit: VISIT }))
    expect(out.body).toMatchObject({ ok: true, leadId: 'L-02', visit: 'booked' })
  })
  it('a 22-character token using - and _ is accepted', async () => {
    const token = 'Ab-dEf_hIjKlMnOpQrSt-_'
    seedLeads([lead('L-01', { bookingToken: token, phone: '9000000001' }), PHONE_LEAD()])
    expect((await call(enquiry({ mobile: '+91 98765 00001', lt: token, visit: VISIT }))).body).toMatchObject({ leadId: 'L-01' })
  })
  it('a token differing only in case does not match (exact equality)', async () => {
    seedLeads([lead('L-01', { bookingToken: TOKEN, phone: '9000000001' }), PHONE_LEAD()])
    expect((await call(enquiry({ mobile: '+91 98765 00001', lt: TOKEN.toLowerCase(), visit: VISIT }))).body).toMatchObject({ leadId: 'L-02' })
  })
})

describe('token wins', () => {
  it('over both a phone and an email match, and only the token lead gets the registration', async () => {
    seedLeads([lead('L-01', { bookingToken: TOKEN, phone: '9000000001' }), lead('L-02', { phone: '9876500001' }), lead('L-03', { phone: '9000000003', email: 'test@example.com', emailKey: 'test@example.com' })])
    const out = await call(enquiry({ mobile: '+91 98765 00001', lt: TOKEN, visit: VISIT }))
    expect(out.body).toMatchObject({ leadId: 'L-01', visit: 'booked' })
    expect(fake.docs.get('crm_leads/L-01')).toHaveProperty('registrations')
    expect(fake.docs.get('crm_leads/L-02')).not.toHaveProperty('registrations')
    expect(fake.docs.get('crm_leads/L-03')).not.toHaveProperty('registrations')
  })
  it('a token enquiry without a visit attaches to the token lead and cancels nothing', async () => {
    seedLeads([lead('L-01', { bookingToken: TOKEN })])
    fake.docs.set('crm_visits/V-old', { leadId: 'L-01', status: 'Scheduled', when: '2026-12-20T05:00:00.000Z' })
    const out = await call(enquiry({ lt: TOKEN }))
    expect(out.body).toMatchObject({ ok: true, leadId: 'L-01' })
    expect(out.body.visit).toBeUndefined()
    expect(statusOf('V-old')).toBe('Scheduled')
    expect(rescheduled()).toHaveLength(0)
  })
  it('a stale token (lead had it, now another lead does) follows the current holder', async () => {
    seedLeads([lead('L-01', { phone: '9000000001' }), lead('L-05', { bookingToken: TOKEN, phone: '9000000005' })])
    expect((await call(enquiry({ lt: TOKEN, visit: VISIT }))).body).toMatchObject({ leadId: 'L-05' })
  })
})

describe('reschedule: only future Scheduled/Rescheduled visits of the token lead, never the new one', () => {
  beforeEach(() => seedLeads([lead('L-01', { bookingToken: TOKEN, phone: '9000000001' }), lead('L-02', { phone: '9876500001' })]))
  it('a visit exactly at now stays; one a millisecond later is cancelled', async () => {
    fake.docs.set('crm_visits/V-now', { leadId: 'L-01', status: 'Scheduled', when: NOW.toISOString() })
    fake.docs.set('crm_visits/V-next', { leadId: 'L-01', status: 'Scheduled', when: new Date(NOW.getTime() + 1).toISOString() })
    await call(enquiry({ lt: TOKEN, visit: VISIT }))
    expect([statusOf('V-now'), statusOf('V-next')]).toEqual(['Scheduled', 'Cancelled'])
  })
  it.each([['Done'], ['Cancelled'], ['No Show'], ['scheduled'], ['']])('status %j is left alone', async status => {
    fake.docs.set('crm_visits/V-x', { leadId: 'L-01', status, when: '2026-12-20T05:00:00.000Z' })
    await call(enquiry({ lt: TOKEN, visit: VISIT }))
    expect(statusOf('V-x')).toBe(status)
    expect(rescheduled()).toHaveLength(0)
  })
  it('an unparseable or missing when is left alone', async () => {
    fake.docs.set('crm_visits/V-bad', { leadId: 'L-01', status: 'Scheduled', when: 'soon' })
    fake.docs.set('crm_visits/V-none', { leadId: 'L-01', status: 'Scheduled' })
    await call(enquiry({ lt: TOKEN, visit: VISIT }))
    expect([statusOf('V-bad'), statusOf('V-none')]).toEqual(['Scheduled', 'Scheduled'])
  })
  it('the phone-matched lead keeps its visits when the token lead books', async () => {
    fake.docs.set('crm_visits/V-phone', { leadId: 'L-02', status: 'Scheduled', when: '2026-12-20T05:00:00.000Z' })
    await call(enquiry({ mobile: '+91 98765 00001', lt: TOKEN, visit: VISIT }))
    expect(statusOf('V-phone')).toBe('Scheduled')
  })
  it('with nothing to replace, no "Rescheduled" activity is written', async () => {
    await call(enquiry({ lt: TOKEN, visit: VISIT }))
    expect(rescheduled()).toHaveLength(0)
    expect(newVisits()).toHaveLength(1)
  })
  it('the new visit is never cancelled, even when it lands on the same slot as the old one', async () => {
    fake.docs.set('crm_visits/V-same', { leadId: 'L-01', status: 'Scheduled', when: WHEN })
    const out = await call(enquiry({ lt: TOKEN, visit: VISIT }))
    expect(statusOf('V-same')).toBe('Cancelled')
    expect(statusOf(out.body.visitId)).toBe('Scheduled')
    expect(rescheduled()).toHaveLength(1)
  })
  it('booking twice with the same token: the second booking cancels the first new visit', async () => {
    const first = await call(enquiry({ lt: TOKEN, visit: VISIT }))
    const second = await call(enquiry({ lt: TOKEN, visit: { date: '2026-12-18', time: '11:30' } }))
    expect(statusOf(first.body.visitId)).toBe('Cancelled')
    expect(statusOf(second.body.visitId)).toBe('Scheduled')
    expect(newVisits().filter(visit => visit.status === 'Scheduled')).toHaveLength(1)
  })
  it.each([
    ['a past slot', { date: '2026-12-10', time: '10:00' }],
    ['a slot inside the minimum lead time', { date: '2026-12-16', time: '16:00' }],
    ['a time that is not offered', { date: '2026-12-17', time: '09:15' }],
    ['beyond daysAhead', { date: '2027-03-01', time: '10:00' }],
  ])('the slot-unavailable path (%s) cancels nothing and books nothing', async (_label, visit) => {
    fake.docs.set('crm_visits/V-old', { leadId: 'L-01', status: 'Rescheduled', when: '2026-12-20T05:00:00.000Z' })
    const out = await call(enquiry({ lt: TOKEN, visit }))
    expect(out.body).toMatchObject({ leadId: 'L-01', visit: 'unavailable' })
    expect(statusOf('V-old')).toBe('Rescheduled')
    expect(rescheduled()).toHaveLength(0)
    expect(newVisits()).toHaveLength(0)
  })
  it('a failed transaction changes nothing', async () => {
    fake.docs.set('crm_visits/V-old', { leadId: 'L-01', status: 'Scheduled', when: '2026-12-20T05:00:00.000Z' })
    fake.db.fail = new Error('ABORTED')
    expect((await call(enquiry({ lt: TOKEN, visit: VISIT }))).statusCode).toBe(500)
    expect(statusOf('V-old')).toBe('Scheduled')
  })
})

describe('prefill GET ?lt=', () => {
  it('returns exactly {name, phone}, nothing else from the lead', async () => {
    seedLeads([lead('L-01', { bookingToken: TOKEN, name: 'Asha', phone: '9876543210', email: 'a@b.c', waOptIn: true, exec: 'Ravi', budget: 9 })])
    const out = await callGet({ lt: TOKEN })
    expect(out.statusCode).toBe(200)
    expect(Object.keys(out.body).sort()).toEqual(['name', 'phone'])
  })
  it('missing name or phone come back as empty strings, never "undefined"', async () => {
    fake.docs.set('crm_leads/L-09', { id: 'L-09', bookingToken: TOKEN })
    expect((await callGet({ lt: TOKEN })).body).toEqual({ name: '', phone: '' })
  })
  it.each([['21 characters', TOKEN.slice(0, 21)], ['23 characters', `${TOKEN}A`], ['padded', ` ${TOKEN}`], ['lower-cased', TOKEN.toLowerCase()]])('returns 404 for %s', async (_label, lt) => {
    seedLeads([lead('L-01', { bookingToken: TOKEN })])
    const out = await callGet({ lt })
    expect(out.statusCode).toBe(404)
    expect(out.body).not.toHaveProperty('name')
  })
  it.each([['no key', null], ['empty key', ''], ['wrong key', 'x'.repeat(19)]])('%s gives 401 and leaks no lead data', async (_label, key) => {
    seedLeads([lead('L-01', { bookingToken: TOKEN })])
    const out = await callGet({ lt: TOKEN }, key)
    expect(out.statusCode).toBe(401)
    expect(out.body).toEqual({ message: 'Unauthorized' })
  })
  it('an unconfigured site key gives 503 before any lookup', async () => {
    fake.docs.delete('integrations/website')
    seedLeads([lead('L-01', { bookingToken: TOKEN })])
    expect((await callGet({ lt: TOKEN })).statusCode).toBe(503)
  })
  it('a GET never writes', async () => {
    seedLeads([lead('L-01', { bookingToken: TOKEN })])
    await callGet({ lt: TOKEN })
    await callGet({ lt: 'nope' })
    expect(fake.writes).toHaveLength(0)
  })
  it('a lead with no bookingToken is never matched by a blank-looking token', async () => {
    seedLeads([lead('L-01', { bookingToken: '' })])
    expect((await callGet({ lt: '' })).statusCode).toBe(404)
  })
})
