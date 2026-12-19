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
      const query = (filters: [string, unknown][]): { where: (field: string, op: string, value: unknown) => unknown; get: () => Promise<unknown> } => ({
        where: (field: string, _op: string, value: unknown) => query([...filters, [field, value]]),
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
import { websiteSlots } from './websiteSlots'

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

// GET handler for the marketing site's slot list.
const callSlots = async (options: { method?: string; key?: string | null } = {}): Promise<Response> => {
  const response: Response = { statusCode: 0, body: undefined }
  const res = { status: (code: number) => { response.statusCode = code; return res }, json: (payload: unknown) => { response.body = payload; return res } }
  const key = options.key === undefined ? KEY : options.key
  const headers: Record<string, string> = key === null ? {} : { 'x-webhook-key': key }
  await (websiteSlots as unknown as (req: unknown, res: unknown) => Promise<void>)({ method: options.method ?? 'GET', get: (name: string) => headers[name.toLowerCase()] }, res)
  return response
}
const VISIT = { date: '2026-12-17', time: '10:00' }
const WHEN = '2026-12-17T04:30:00.000Z'

describe('websiteSlots handler', () => {
  it.each(['POST', 'PUT', 'DELETE', 'OPTIONS'])('%s → 405 and nothing read', async method => {
    expect((await callSlots({ method })).statusCode).toBe(405)
    expect(fake.reads).toEqual([])
  })

  it.each([['no doc', null], ['empty key', { key: '' }], ['non-string key', { key: 1 }]])('%s → 503', async (_label, integration) => {
    if (integration === null) fake.docs.delete('integrations/website')
    else fake.docs.set('integrations/website', integration)
    expect((await callSlots()).statusCode).toBe(503)
  })

  it.each([['missing header', null], ['wrong key', 'nope'], ['empty header', ''], ['key with extra char', KEY + 'x']])('%s → 401 with no slots', async (_label, key) => {
    const response = await callSlots({ key })
    expect(response.statusCode).toBe(401)
    expect(response.body).not.toHaveProperty('slots')
  })

  it('right key → 200 {slots:[{date,times}]} using defaults when settings are missing', async () => {
    const response = await callSlots()
    expect(response.statusCode).toBe(200)
    expect(Object.keys(response.body)).toEqual(['slots'])
    expect(response.body.slots[0]).toEqual({ date: '2026-12-16', times: ['17:30', '18:00'] }) // 15:30 IST + 2h lead
    expect(response.body.slots[1].times).toHaveLength(17)
    expect(response.body.slots.at(-1).date).toBe('2027-01-15')
    for (const day of response.body.slots) {
      expect(day.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      for (const time of day.times) expect(time).toMatch(/^\d{2}:\d{2}$/)
    }
  })

  it('existing visits never reduce availability', async () => {
    const before = (await callSlots()).body.slots
    for (let i = 0; i < 20; i++) fake.docs.set(`crm_visits/V-${i}`, { when: WHEN, status: 'Scheduled' })
    expect((await call(enquiry({ visit: VISIT }))).body.visit).toBe('booked')
    expect((await callSlots()).body.slots).toEqual(before)
  })

  it('disabled slots → 200 with empty list', async () => {
    setWebsite({ visitSlots: { enabled: false } })
    expect(await callSlots()).toEqual({ statusCode: 200, body: { slots: [] } })
  })

  it('Firestore failure → 500, no slots leaked', async () => {
    vi.spyOn(fake.db, 'doc').mockImplementation(() => { throw new Error('down') })
    const response = await callSlots()
    expect(response.statusCode).toBe(500)
  })
})

describe('websiteLead visit booking edges', () => {
  it('lead and visit are written in one transaction with the same exec/execEmail', async () => {
    const spy = vi.spyOn(fake.db, 'runTransaction')
    const response = await call(enquiry({ visit: VISIT }))
    expect(spy).toHaveBeenCalledTimes(1)
    const [lead] = leads()
    const [visit] = visits()
    expect(lead).toMatchObject({ id: response.body.leadId, status: 'sm-sv-scheduled' })
    expect(visit).toMatchObject({ leadId: lead.id, exec: lead.exec, execEmail: lead.execEmail, when: WHEN, status: 'Scheduled' })
    expect(lead.exec).not.toBe('')
  })

  it('transaction failure → 500 and neither lead nor visit exists', async () => {
    fake.db.fail = new Error('contention')
    expect((await call(enquiry({ visit: VISIT }))).statusCode).toBe(500)
    expect(leads()).toEqual([])
    expect(visits()).toEqual([])
  })

  it('same slot booked by many people: every booking succeeds', async () => {
    const results = []
    for (let i = 0; i < 5; i++) results.push(await call(enquiry({ mobile: `98765000${10 + i}`, visit: VISIT })))
    expect(results.map(r => r.body.visit)).toEqual(Array(5).fill('booked'))
    expect(visits()).toHaveLength(5)
    expect(new Set(visits().map(v => v.when))).toEqual(new Set([WHEN]))
  })

  it('minLeadHours boundary: exactly 2h ahead books, 30 min less is unavailable', async () => {
    expect((await call(enquiry({ mobile: '9876500020', visit: { date: '2026-12-16', time: '17:30' } }))).body.visit).toBe('booked')
    expect((await call(enquiry({ mobile: '9876500021', visit: { date: '2026-12-16', time: '17:00' } }))).body.visit).toBe('unavailable')
  })

  it('daysAhead boundary: today+30 books, today+31 is unavailable', async () => {
    expect((await call(enquiry({ mobile: '9876500030', visit: { date: '2027-01-15', time: '10:00' } }))).body.visit).toBe('booked')
    expect((await call(enquiry({ mobile: '9876500031', visit: { date: '2027-01-16', time: '10:00' } }))).body.visit).toBe('unavailable')
  })

  it.each([
    ['past date', { date: '2026-12-15', time: '10:00' }],
    ['impossible date', { date: '2026-02-30', time: '10:00' }],
    ['off-grid time', { date: '2026-12-17', time: '10:15' }],
    ['time outside hours', { date: '2026-12-17', time: '19:00' }],
    ['malformed time', { date: '2026-12-17', time: '25:00' }],
    ['date only', { date: '2026-12-17' }],
    ['time only', { time: '10:00' }],
    ['empty object', {}],
    ['string', '2026-12-17 10:00'],
    ['numbers', { date: 20261217, time: 1000 }],
  ])('%s → lead saved, visit unavailable, no visit doc', async (_label, visit) => {
    const response = await call(enquiry({ visit }))
    expect(response.statusCode).toBe(200)
    expect(response.body).toMatchObject({ ok: true, visit: 'unavailable', leadId: expect.any(String) })
    expect(response.body).not.toHaveProperty('visitId')
    expect(leads()).toHaveLength(1)
    expect(leads()[0].status).toBe('pre-fresh')
    expect(visits()).toEqual([])
  })

  it('disabled weekday → unavailable', async () => {
    setWebsite({ visitSlots: { days: [0] } }) // 2026-12-17 is not a Sunday
    expect(new Date('2026-12-17T00:00:00Z').getUTCDay()).not.toBe(0)
    expect((await call(enquiry({ visit: VISIT }))).body.visit).toBe('unavailable')
    expect(visits()).toEqual([])
  })

  it('visit: null means no visit at all (no visit field in answer)', async () => {
    const response = await call(enquiry({ visit: null }))
    expect(JSON.parse(JSON.stringify(response.body))).not.toHaveProperty('visit')
    expect(leads()).toHaveLength(1)
  })

  it.each([['pre-hot', 'sm-sv-scheduled'], ['pre-fresh', 'sm-sv-scheduled'], ['sm-qualified', 'sm-qualified'], ['sm-sv-done', 'sm-sv-done'], [undefined, undefined]])('duplicate with status %s → %s, visit attached', async (status, expected) => {
    seedLeads([{ id: 'L-EXIST', name: 'Old Name', phone: '+919876500001', ...(status ? { status } : {}), exec: 'Kavya', execEmail: 'kavya@sterlitee.com' }])
    const response = await call(enquiry({ visit: VISIT }))
    expect(response.body).toMatchObject({ leadId: 'L-EXIST', visit: 'booked' })
    expect(leads()).toHaveLength(1)
    expect(leads()[0].status).toBe(expected)
    expect(visits()[0]).toMatchObject({ leadId: 'L-EXIST', exec: 'Kavya', execEmail: 'kavya@sterlitee.com', when: WHEN })
  })

  it('duplicate with an unavailable slot keeps its status and gets no visit', async () => {
    seedLeads([{ id: 'L-EXIST', name: 'Old Name', phone: '+919876500001', status: 'pre-hot', exec: 'Kavya' }])
    const response = await call(enquiry({ visit: { date: '2026-12-15', time: '10:00' } }))
    expect(response.body).toMatchObject({ leadId: 'L-EXIST', visit: 'unavailable' })
    expect(leads()[0].status).toBe('pre-hot')
    expect(visits()).toEqual([])
  })

  it('duplicate lead missing exec fields → visit exec is "" not "undefined"', async () => {
    seedLeads([{ id: 'L-EXIST', name: 'Old Name', phone: '+919876500001', status: 'pre-hot' }])
    await call(enquiry({ visit: VISIT }))
    expect(visits()[0]).toMatchObject({ exec: '', execEmail: '' })
  })

  it.each([
    ['brochure, no email key', { source: 'Download Brochure' }],
    ['brochure, empty email', { source: 'Download Brochure', email: '' }],
    ['visit, no email key', { visit: VISIT }],
    ['visit, null email', { visit: VISIT, email: null }],
  ])('%s → saved with email "" (not "undefined")', async (_label, extra) => {
    const { email: _drop, ...body } = enquiry()
    const response = await call({ ...body, ...extra })
    expect(response.statusCode).toBe(200)
    expect(leads()[0].email).toBe('')
  })

  it('a malformed email is still rejected for brochure and visit enquiries', async () => {
    expect((await call(enquiry({ source: 'Download Brochure', email: 'nope' }))).statusCode).toBe(400)
    expect((await call(enquiry({ visit: VISIT, email: 'nope' }))).statusCode).toBe(400)
    expect(leads()).toEqual([])
  })

  it('paused + keepUnassigned still books, visit unassigned like the lead', async () => {
    setWebsite({ enabled: false, pausedBehaviour: 'keepUnassigned' })
    const response = await call(enquiry({ visit: VISIT }))
    expect(response.body.visit).toBe('booked')
    expect(leads()[0].exec).toBe('')
    expect(visits()[0]).toMatchObject({ exec: leads()[0].exec, execEmail: leads()[0].execEmail })
  })
})
