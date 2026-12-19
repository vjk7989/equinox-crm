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

import { websiteLead } from './websiteLead'

// OA1.6 edge cases: origin fields only on a new lead, never overwritten by a repeat enquiry.
type Response = { statusCode: number; body: any }
const KEY = 'site-key-0123456789'
const NOW = new Date('2026-12-16T10:00:00.000Z')
const UTM = { utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'winter', utm_content: 'ad-7', utm_term: 'villa plots', landingPage: 'https://sterlitee.com/lp?utm_source=google', referrer: 'https://www.google.com/' }
const enquiry = (extra: Data = {}): Data => ({ name: 'Test Person', mobile: '+91 98765 00001', email: 'test@example.com', source: 'Book a visit', pageUrl: 'https://sterlitee.com/plots', ...extra })
const call = async (body: unknown): Promise<Response> => {
  const response: Response = { statusCode: 0, body: undefined }
  const res = { status: (code: number) => { response.statusCode = code; return res }, json: (payload: unknown) => { response.body = payload; return res } }
  const req = { method: 'POST', body, get: (name: string) => (name.toLowerCase() === 'x-webhook-key' ? KEY : undefined) }
  await (websiteLead as unknown as (req: unknown, res: unknown) => Promise<void>)(req, res)
  return response
}
const leads = () => [...fake.docs.entries()].filter(([path]) => path.startsWith('crm_leads/')).map(([, data]) => data)
const ORIGINAL = { firstSource: 'meta', firstSourceAt: '2026-01-01T00:00:00.000Z', medium: 'paid', campaign: 'launch', adName: 'v1', term: 'old', landingPage: 'https://sterlitee.com/first', referrer: 'https://facebook.com/' }

beforeEach(() => {
  fake.reset()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  fake.docs.set('integrations/website', { key: KEY, nextIndex: 0 })
  fake.docs.set('shared_documents/access', { doc: { users: [{ name: 'Ravi', email: 'ravi@sterlitee.com', status: 'Active' }] } })
  fake.docs.set('integrations/googleAds', { key: 'ads-key', assignees: ['Ravi'], nextIndex: 0 })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('new lead origin', () => {
  it('stamps every origin field, adName from utm_content, firstSourceAt as ISO of now', async () => {
    expect((await call(enquiry(UTM))).statusCode).toBe(200)
    expect(leads()[0]).toMatchObject({ firstSource: 'google', medium: 'cpc', campaign: 'winter', adName: 'ad-7', term: 'villa plots', landingPage: UTM.landingPage, referrer: UTM.referrer, firstSourceAt: NOW.toISOString() })
    expect(new Date(String(leads()[0].firstSourceAt)).toISOString()).toBe(leads()[0].firstSourceAt)
  })
  it('no UTM: firstSource Website, landing page falls back to pageUrl, empty fields absent', async () => {
    await call(enquiry())
    const lead = leads()[0]
    expect(lead).toMatchObject({ firstSource: 'Website', landingPage: 'https://sterlitee.com/plots' })
    for (const key of ['medium', 'campaign', 'adName', 'term', 'referrer']) expect(lead).not.toHaveProperty(key)
  })
  it('array utm_source from repeated params does not crash and falls back to Website', async () => {
    expect((await call(enquiry({ utm_source: ['google', 'meta'] }))).statusCode).toBe(200)
    expect(leads()[0].firstSource).toBe('Website')
  })
  it('a hostile landing page is not stored on the lead', async () => {
    await call(enquiry({ landingPage: 'javascript:alert(1)', referrer: 'javascript:alert(2)' }))
    expect(String(leads()[0].landingPage ?? '')).not.toMatch(/^\s*javascript:/i)
    expect(String(leads()[0].referrer ?? '')).not.toMatch(/^\s*javascript:/i)
  })
})

describe('repeat enquiry from the same phone', () => {
  for (const [label, seeded] of [['with attribution', ORIGINAL], ['without attribution', {}]] as const) {
    it(`does not write origin fields on the existing lead (${label})`, async () => {
      fake.docs.set('crm_leads/L-OLD', { id: 'L-OLD', name: 'Old', phone: '9876500001', phoneKey: '9876500001', status: 'pre-fresh', exec: 'Ravi', execEmail: 'ravi@sterlitee.com', ...seeded })
      const before = structuredClone(fake.docs.get('crm_leads/L-OLD'))
      const response = await call(enquiry(UTM))
      expect(response.body).toMatchObject({ ok: true, leadId: 'L-OLD' })
      expect(leads()).toHaveLength(1)
      expect(fake.docs.get('crm_leads/L-OLD')).toEqual({ ...before, registrations: [{ at: NOW.toISOString(), source: 'Website', campaign: 'winter', button: 'Book a visit' }] })
      expect(fake.writes.filter(write => write.path === 'crm_leads/L-OLD').flatMap(write => Object.keys(write.data))).toEqual(['registrations'])
    })
  }
  it('a repeat with a visit only changes status, origin untouched', async () => {
    fake.docs.set('crm_leads/L-OLD', { id: 'L-OLD', name: 'Old', phone: '9876500001', phoneKey: '9876500001', status: 'pre-fresh', exec: 'Ravi', execEmail: 'ravi@sterlitee.com', ...ORIGINAL })
    await call(enquiry({ ...UTM, visit: { date: '2026-12-17', time: '10:00' } }))
    const writes = fake.writes.filter(write => write.path === 'crm_leads/L-OLD')
    expect(writes.flatMap(write => Object.keys(write.data)).filter(key => key !== 'registrations')).toEqual(['status'])
    expect(fake.docs.get('crm_leads/L-OLD')).toMatchObject(ORIGINAL)
  })
  it('a repeat sent in another phone format is still a repeat', async () => {
    fake.docs.set('crm_leads/L-OLD', { id: 'L-OLD', name: 'Old', phone: '9876500001', phoneKey: '9876500001', status: 'pre-fresh', exec: 'Ravi', execEmail: 'ravi@sterlitee.com', ...ORIGINAL })
    await call(enquiry({ ...UTM, mobile: '098765 00001' }))
    expect(leads()).toHaveLength(1)
    expect(fake.docs.get('crm_leads/L-OLD')).toMatchObject(ORIGINAL)
  })
})
