import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Data = Record<string, unknown>
type Ref = { path: string }

// In-memory Firestore: transactions buffer writes and commit them only when the callback resolves.
const fake = vi.hoisted(() => {
  const docs = new Map<string, Data>()
  const writes: Array<{ op: 'set' | 'create'; path: string; data: Data }> = []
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
          if (db.queryFail) throw db.queryFail
          const found = [...docs.entries()].filter(([path, data]) => path.startsWith(`${name}/`) && filters.every(([field, value]) => data[field] === value))
          return { docs: found.map(([path, data]) => ({ id: path.slice(name.length + 1), data: () => structuredClone(data) })) }
        },
      })
      return { doc: () => ({ path: `${name}/auto-${++autoId}` }), ...query([]) }
    },
    runTransaction: async (work: (tx: unknown) => Promise<unknown>) => {
      if (db.fail) throw db.fail
      const pending: Array<() => void> = []
      const tx = {
        get: async (ref: Ref) => snapshot(ref.path),
        set: (ref: Ref, data: Data, options?: { merge?: boolean }) => {
          pending.push(() => {
            docs.set(ref.path, options?.merge ? { ...(docs.get(ref.path) ?? {}), ...data } : data)
            writes.push({ op: 'set', path: ref.path, data })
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


vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db }))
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
const leads = () => ((fake.docs.get('shared_documents/leads') as { doc?: { added?: Data[] } } | undefined)?.doc?.added ?? [])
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
  fake.docs.set('integrations/googleAds', { key: 'ads-key', assignees: ['Ravi', 'Meera'], nextIndex: 5 })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('request checks', () => {
  it.each(['GET', 'PUT', 'DELETE', 'OPTIONS'])('%s → 405, nothing read', async method => {
    expect(await call(enquiry(), { method })).toEqual({ statusCode: 405, body: { message: expect.any(String) } })
    expect(fake.reads).toEqual([])
  })

  it('no integrations/website document → 503, checked before the body', async () => {
    fake.docs.delete('integrations/website')
    expect((await call('not json')).statusCode).toBe(503)
    expect(fake.writes).toEqual([])
  })

  it.each([['missing key', {}], ['empty key', { key: '' }], ['non-string key', { key: 12345 }]])('%s in integrations/website → 503', async (_label, integration) => {
    fake.docs.set('integrations/website', integration)
    expect((await call(enquiry())).statusCode).toBe(503)
  })

  it.each([['wrong key', 'site-key-0123456780'], ['shorter key', 'site'], ['no header', null], ['empty header', '']])('%s → 401, nothing written', async (_label, key) => {
    expect(await call(enquiry(), { key })).toEqual({ statusCode: 401, body: { message: expect.any(String) } })
    expect(fake.writes).toEqual([])
  })

  it('the key comparison is timing-safe', async () => {
    await call(enquiry(), { key: 'site-key-0123456780' })
    expect(timingSafeEqual).toHaveBeenCalled()
  })

  it('a wrong key is refused before the body is validated', async () => {
    expect((await call({ junk: true }, { key: 'nope-nope-nope-nope' })).statusCode).toBe(401)
  })

  it.each([['not an object', 'text'], ['no name', { mobile: '9876500001' }], ['bad mobile', { name: 'A', mobile: '123' }], ['bad email', { name: 'A', mobile: '9876500001', email: 'nope' }]])('invalid body (%s) → 400 with a message', async (_label, body) => {
    const response = await call(body)
    expect(response.statusCode).toBe(400)
    expect(typeof response.body.message).toBe('string')
    expect(fake.writes).toEqual([])
  })
})

describe('new enquiry', () => {
  it('creates a Website lead with defaults, round robin from the Google Ads list, a note and the new id', async () => {
    const response = await call(enquiry())
    expect(response).toEqual({ statusCode: 200, body: { ok: true, leadId: expect.stringMatching(/^L-WS-[0-9a-f]{10}$/) } })
    expect(leads()).toEqual([{ id: response.body.leadId, name: 'Test Person', phone: '9876500001', email: 'test@example.com', source: 'Website', budget: 0, project: 'Sterlitee Regal Park', status: 'pre-fresh', exec: 'Ravi', created: TODAY }])
    expect(fake.docs.get('integrations/website')).toMatchObject({ key: KEY, nextIndex: 1 })
    expect(fake.docs.get('integrations/googleAds')).toMatchObject({ nextIndex: 5 })
    const [note] = activities()
    expect(note.data).toMatchObject({ lead_id: response.body.leadId, kind: 'note', author_email: 'website@sterlitee.com', author_name: 'Website', meta: { website: true }, edited_at: null, at: NOW.toISOString() })
    expect(String(note.data.body).split('\n')).toEqual(['New website enquiry', 'Button: Book a visit', 'Page: https://example.com/plots', 'Message: Please call', 'UTM source: google'])
  })

  it('the website keeps its own rota pointer', async () => {
    fake.docs.set('integrations/website', { key: KEY, nextIndex: 1 })
    await call(enquiry())
    expect(leads()[0].exec).toBe('Meera')
    expect(fake.docs.get('integrations/website')).toMatchObject({ nextIndex: 2 })
  })

  it('project and status come from crm_settings.website; source is always Website', async () => {
    setWebsite({ defaultProject: 'Test Towers', defaultStatus: 'pre-interested', source: 'Meta' })
    await call(enquiry())
    expect(leads()[0]).toMatchObject({ project: 'Test Towers', status: 'pre-interested', source: 'Website' })
  })

  it('assignees: website list first, then the Google Ads settings list, then the legacy list', async () => {
    setWebsite({ assignees: ['Kavya'] }, { assignees: ['Arjun'] })
    await call(enquiry({ mobile: '9876500011' }))
    setWebsite({}, { assignees: ['Arjun'] })
    await call(enquiry({ mobile: '9876500012' }))
    setWebsite({})
    await call(enquiry({ mobile: '9876500013' }))
    expect(leads().map(lead => lead.exec)).toEqual(['Kavya', 'Arjun', 'Ravi'])
  })

  it('an empty website list leaves leads unassigned (does not fall back)', async () => {
    setWebsite({ assignees: [] }, { assignees: ['Arjun'] })
    await call(enquiry())
    expect(leads()[0].exec).toBe('')
  })

  it('skipAway: someone on leave today is skipped; with skipAway false HR data is not read', async () => {
    fake.docs.set('hr_requests/R1', { type: 'leave', status: 'approved', employeeEmail: 'ravi@example.com', payload: { from: TODAY, to: TODAY } })
    fake.docs.set('hr_employees/E1', { email: 'ravi@example.com', crmName: 'Ravi' })
    await call(enquiry())
    expect(leads()[0].exec).toBe('Meera')

    fake.reset()
    fake.docs.set('integrations/website', { key: KEY, nextIndex: 0 })
    fake.docs.set('integrations/googleAds', { assignees: ['Ravi', 'Meera'] })
    setWebsite({ skipAway: false })
    fake.db.queryFail = new Error('HR must not be queried')
    await call(enquiry())
    expect(leads()[0].exec).toBe('Ravi')
  })

  it('no crm_settings document → defaults', async () => {
    await call(enquiry())
    expect(leads()[0]).toMatchObject({ project: 'Sterlitee Regal Park', status: 'pre-fresh', exec: 'Ravi' })
  })

  it('unreadable crm_settings → defaults and the lead is still captured', async () => {
    const original = fake.db.doc
    fake.db.doc = ((path: string) => (path === 'shared_documents/crm_settings' ? { path, get: async () => { throw new Error('boom') } } : original(path))) as typeof original
    try {
      expect((await call(enquiry())).statusCode).toBe(200)
      expect(leads()[0]).toMatchObject({ project: 'Sterlitee Regal Park', exec: 'Ravi' })
    } finally {
      fake.db.doc = original
    }
  })

  it('keeps existing overlay fields of the leads document', async () => {
    fake.docs.set('shared_documents/leads', { doc: { version: 1, added: [{ id: 'L1', phone: '9876500099' }], updated: { L1: { status: 'x' } }, removed: ['L9'] }, updatedAt: 'old' })
    await call(enquiry())
    const stored = fake.docs.get('shared_documents/leads') as { doc: Data }
    expect(stored.doc).toMatchObject({ updated: { L1: { status: 'x' } }, removed: ['L9'], updatedAt: NOW.toISOString() })
    expect(leads()).toHaveLength(2)
  })
})

describe('duplicates and pausing', () => {
  it('same phone (any format) → no new lead; a "Website enquiry again" note on the existing lead; returns its id', async () => {
    fake.docs.set('shared_documents/leads', { doc: { added: [{ id: 'L-EXIST', phone: '+91 98765-00001', name: 'Old' }] } })
    const response = await call(enquiry({ mobile: '09876500001', message: 'Second try' }))
    expect(response).toEqual({ statusCode: 200, body: { ok: true, leadId: 'L-EXIST' } })
    expect(leads()).toHaveLength(1)
    expect(activities()).toHaveLength(1)
    expect(activities()[0].data).toMatchObject({ lead_id: 'L-EXIST' })
    expect(String(activities()[0].data.body)).toMatch(/^Website enquiry again\n/)
    expect(String(activities()[0].data.body)).toContain('Message: Second try')
    expect(fake.docs.get('integrations/website')).toMatchObject({ nextIndex: 0 })
  })

  it('a duplicate of a Google Ads lead is also caught', async () => {
    fake.docs.set('shared_documents/leads', { doc: { added: [{ id: 'L-GA-1', phone: '9876500001', source: 'Google Ads' }] } })
    expect((await call(enquiry())).body.leadId).toBe('L-GA-1')
  })

  it('paused with refuse → 503, nothing written', async () => {
    setWebsite({ enabled: false })
    expect(await call(enquiry())).toEqual({ statusCode: 503, body: { message: expect.any(String) } })
    expect(fake.writes).toEqual([])
  })

  it('paused with keepUnassigned → lead created unassigned; the pointer stays', async () => {
    setWebsite({ enabled: false, pausedBehaviour: 'keepUnassigned' })
    fake.docs.set('integrations/website', { key: KEY, nextIndex: 3 })
    expect((await call(enquiry())).statusCode).toBe(200)
    expect(leads()[0]).toMatchObject({ exec: '', source: 'Website' })
    expect(fake.docs.get('integrations/website')).toMatchObject({ nextIndex: 3 })
  })

  it('a full lead list → 503 without writing', async () => {
    fake.docs.set('shared_documents/leads', { doc: { added: Array.from({ length: 2000 }, (_, index) => ({ id: `L${index}`, phone: String(9000000000 + index) })) } })
    expect((await call(enquiry())).statusCode).toBe(503)
    expect(fake.writes).toEqual([])
  })

  it('a Firestore failure → 500 with a generic message', async () => {
    fake.db.fail = new Error('unavailable')
    expect(await call(enquiry())).toEqual({ statusCode: 500, body: { message: 'Internal error' } })
  })
})
