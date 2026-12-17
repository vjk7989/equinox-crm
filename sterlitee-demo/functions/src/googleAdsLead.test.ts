import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Data = Record<string, unknown>
type Ref = { path: string }

// In-memory Firestore: transactions buffer writes and commit them only when the callback resolves.
const fake = vi.hoisted(() => {
  const docs = new Map<string, Data>()
  const writes: Array<{ op: 'set' | 'create'; path: string; data: Data }> = []
  let autoId = 0
  const snapshot = (path: string) => ({ exists: docs.has(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) })
  const db = {
    fail: null as null | Error,
    queryFail: null as null | Error,
    doc: (path: string): Ref & { get: () => Promise<ReturnType<typeof snapshot>> } => ({ path, get: async () => snapshot(path) }),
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
  return { docs, writes, db, reset: () => { docs.clear(); writes.length = 0; autoId = 0; db.fail = null; db.queryFail = null } }
})

vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db }))
vi.mock('firebase-functions/v2/https', () => ({ onRequest: (handler: unknown) => handler }))

import { googleAdsLead } from './googleAdsLead'

type Response = { statusCode: number; body: unknown }
const call = async (body: unknown, method = 'POST'): Promise<Response> => {
  const response: Response = { statusCode: 0, body: undefined }
  const res = { status: (code: number) => { response.statusCode = code; return res }, json: (payload: unknown) => { response.body = payload; return res } }
  await (googleAdsLead as unknown as (req: unknown, res: unknown) => Promise<void>)({ method, body }, res)
  return response
}

const KEY = 'test-key-0123456789'
const NOW = new Date('2026-12-16T10:00:00.000Z')
const leadIdFor = (leadId: string) => 'L-GA-' + createHash('sha1').update(leadId).digest('hex').slice(0, 10)
const payload = (extra: Data = {}): Data => ({
  lead_id: 'TEST-LEAD-1',
  form_id: 501,
  campaign_id: 'C-77',
  google_key: KEY,
  is_test: false,
  lead_submit_time: '2026-12-16 20:00:00+0000',
  user_column_data: [
    { column_id: 'FULL_NAME', string_value: 'Asha Rao' },
    { column_id: 'PHONE_NUMBER', string_value: '+919876543210' },
    { column_id: 'EMAIL', string_value: 'Asha@Example.COM' },
    { column_id: 'CITY', string_value: 'Pune' },
    { column_name: 'When do you want to visit?', string_value: 'This weekend' },
  ],
  ...extra,
})
const leadsDoc = () => fake.docs.get('shared_documents/leads') as { doc: { added: Data[]; updatedAt: string; version?: number; updated?: Data; removed?: unknown[] }; updatedAt: string } | undefined
const activities = () => fake.writes.filter(write => write.path.startsWith('lead_activities/'))
const seedLeads = (added: Data[], extra: Data = {}) => fake.docs.set('shared_documents/leads', { doc: { version: 1, added, updated: { L1: { status: 'x' } }, removed: ['L9'], ...extra }, updatedAt: 'old' })

beforeEach(() => {
  fake.reset()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  fake.docs.set('integrations/googleAds', { key: KEY, assignees: ['Ravi', 'Meera'], nextIndex: 0 })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('request validation', () => {
  it.each(['GET', 'PUT', 'DELETE'])('%s → 405 {message}', async method => {
    const response = await call(payload(), method)
    expect(response).toEqual({ statusCode: 405, body: { message: expect.any(String) } })
    expect(fake.writes).toEqual([])
  })

  it.each([[{ ...payload(), lead_id: undefined }], [{ ...payload(), lead_id: '' }], [null], ['text']])('missing lead_id → 400 {message} (%#)', async body => {
    expect(await call(body)).toEqual({ statusCode: 400, body: { message: expect.any(String) } })
    expect(fake.writes).toEqual([])
  })

  it.each([['wrong key', { google_key: 'test-key-0123456780' }], ['shorter key', { google_key: 'test' }], ['missing key', { google_key: undefined }], ['empty key', { google_key: '' }]])('%s → 403 {message}', async (_label, extra) => {
    expect(await call(payload(extra))).toEqual({ statusCode: 403, body: { message: expect.any(String) } })
    expect(fake.writes).toEqual([])
  })

  it.each([['no integration doc', undefined], ['no key set', { assignees: ['Ravi'] }], ['empty key set', { key: '' }], ['non-string key', { key: 12345 }]])('%s → 403 even with a key in the payload', async (_label, integration) => {
    if (integration) fake.docs.set('integrations/googleAds', integration)
    else fake.docs.delete('integrations/googleAds')
    expect((await call(payload({ google_key: '' }))).statusCode).toBe(403)
    expect((await call(payload())).statusCode).toBe(403)
    expect(fake.writes).toEqual([])
  })
})

describe('new lead', () => {
  it('appends the mapped lead, bumps the round-robin index and writes a note', async () => {
    expect(await call(payload())).toEqual({ statusCode: 200, body: {} })
    const id = leadIdFor('TEST-LEAD-1')
    expect(leadsDoc()?.doc.added).toEqual([{
      id, name: 'Asha Rao', phone: '9876543210', email: 'asha@example.com', source: 'Google Ads', budget: 0,
      project: 'Sterlitee Regal Park', status: 'pre-fresh', exec: 'Ravi', city: 'Pune', created: '2026-12-17',
    }])
    expect(leadsDoc()?.doc.added[0]).not.toHaveProperty('config')
    expect(fake.docs.get('integrations/googleAds')).toMatchObject({ key: KEY, assignees: ['Ravi', 'Meera'], nextIndex: 1 })
    const notes = activities()
    expect(notes).toHaveLength(1)
    expect(notes[0].data).toMatchObject({ lead_id: id, kind: 'note', at: NOW.toISOString(), edited_at: null, meta: { googleAds: true, leadId: 'TEST-LEAD-1', isTest: false } })
    expect(String(notes[0].data.body)).toContain('form 501, campaign C-77')
    expect(String(notes[0].data.body).split('\n')).toContain('When do you want to visit?: This weekend')
  })

  it('id is L-GA- plus the first 10 hex chars of sha1(lead_id)', async () => {
    await call(payload())
    expect(leadsDoc()?.doc.added[0].id).toMatch(/^L-GA-[0-9a-f]{10}$/)
  })

  it('accepts a numeric lead_id and hashes its string form', async () => {
    await call(payload({ lead_id: 987654321 }))
    expect(leadsDoc()?.doc.added[0].id).toBe(leadIdFor('987654321'))
  })

  it('sets doc.updatedAt and top-level updatedAt, keeping the other overlay fields', async () => {
    seedLeads([{ id: 'L1', name: 'Old', phone: '9000000000' }])
    await call(payload())
    const stored = leadsDoc()
    expect(stored?.updatedAt).toBe(NOW.toISOString())
    expect(stored?.doc.updatedAt).toBe(NOW.toISOString())
    expect(stored?.doc).toMatchObject({ version: 1, updated: { L1: { status: 'x' } }, removed: ['L9'] })
    expect(stored?.doc.added.map(lead => lead.id)).toEqual(['L1', leadIdFor('TEST-LEAD-1')])
  })

  it('creates the overlay when shared_documents/leads does not exist yet', async () => {
    await call(payload())
    expect(leadsDoc()?.doc).toMatchObject({ version: 1, updated: {}, removed: [] })
  })

  it.each([[true], ['true']])('prefixes [TEST] when is_test is %j', async isTest => {
    await call(payload({ is_test: isTest }))
    expect(leadsDoc()?.doc.added[0].name).toBe('[TEST] Asha Rao')
  })

  it('omits city when empty and joins first/last name', async () => {
    await call(payload({ user_column_data: [{ column_id: 'FIRST_NAME', string_value: 'Asha' }, { column_id: 'LAST_NAME', string_value: 'Rao' }, { column_id: 'CITY', string_value: '   ' }] }))
    const lead = leadsDoc()?.doc.added[0]
    expect(lead?.name).toBe('Asha Rao')
    expect(lead).not.toHaveProperty('city')
  })

  it('gives a nameless lead the fallback name, keeping [TEST] for test leads', async () => {
    await call(payload({ lead_id: 'a', user_column_data: [{ column_id: 'PHONE_NUMBER', string_value: '+919876543210' }] }))
    await call(payload({ lead_id: 'b', is_test: 'true', user_column_data: [{ column_id: 'PHONE_NUMBER', string_value: '+919812340000' }] }))
    await call(payload({ lead_id: 'c', user_column_data: [{ column_id: 'EMAIL', string_value: 'x@y.com' }] }))
    expect(leadsDoc()?.doc.added.map(lead => lead.name)).toEqual(['Google Ads lead 3210', '[TEST] Google Ads lead 0000', 'Google Ads lead'])
  })

  it('uses today in IST when lead_submit_time is missing or invalid', async () => {
    vi.setSystemTime(new Date('2026-12-16T19:00:00Z'))
    await call(payload({ lead_id: 'a', lead_submit_time: undefined }))
    await call(payload({ lead_id: 'b', lead_submit_time: 'not a date', user_column_data: [] }))
    expect(leadsDoc()?.doc.added.map(lead => lead.created)).toEqual(['2026-12-17', '2026-12-17'])
  })

  it('round-robins assignees across requests', async () => {
    await call(payload({ lead_id: 'a', user_column_data: [] }))
    await call(payload({ lead_id: 'b', user_column_data: [] }))
    await call(payload({ lead_id: 'c', user_column_data: [] }))
    expect(leadsDoc()?.doc.added.map(lead => lead.exec)).toEqual(['Ravi', 'Meera', 'Ravi'])
    expect(fake.docs.get('integrations/googleAds')?.nextIndex).toBe(3)
  })

  it('leaves exec blank without assignees', async () => {
    fake.docs.set('integrations/googleAds', { key: KEY })
    await call(payload())
    expect(leadsDoc()?.doc.added[0].exec).toBe('')
  })
})

describe('duplicates and limits', () => {
  it('a repeated lead_id returns 200 without any write', async () => {
    await call(payload())
    const before = fake.writes.length
    expect(await call(payload({ user_column_data: [] }))).toEqual({ statusCode: 200, body: {} })
    expect(fake.writes.length).toBe(before)
    expect(fake.docs.get('integrations/googleAds')?.nextIndex).toBe(1)
  })

  it('the same 10-digit phone as an existing lead only adds a timeline note to it', async () => {
    seedLeads([{ id: 'L-EXISTING', name: 'Asha', phone: '+91 98765 43210' }])
    expect(await call(payload({ lead_id: 'other' }))).toEqual({ statusCode: 200, body: {} })
    expect(leadsDoc()?.updatedAt).toBe('old')
    expect(leadsDoc()?.doc.added).toHaveLength(1)
    expect(fake.writes.map(write => write.op)).toEqual(['create'])
    expect(activities()[0].data).toMatchObject({ lead_id: 'L-EXISTING', kind: 'note' })
    expect(fake.docs.get('integrations/googleAds')?.nextIndex).toBe(0)
  })

  it('a phone that is not 10 digits never matches an existing lead', async () => {
    seedLeads([{ id: 'L-EXISTING', name: 'X', phone: '12345' }])
    await call(payload({ user_column_data: [{ column_id: 'FULL_NAME', string_value: 'Y' }, { column_id: 'PHONE_NUMBER', string_value: '12345' }] }))
    expect(leadsDoc()?.doc.added).toHaveLength(2)
  })

  it('with 2000 added leads returns 200 and writes nothing', async () => {
    seedLeads(Array.from({ length: 2000 }, (_, index) => ({ id: `L${index}`, name: 'N', phone: '' })))
    expect(await call(payload())).toEqual({ statusCode: 200, body: {} })
    expect(fake.writes).toEqual([])
  })

  it('with 1999 added leads still appends the 2000th', async () => {
    seedLeads(Array.from({ length: 1999 }, (_, index) => ({ id: `L${index}`, name: 'N', phone: '' })))
    await call(payload())
    expect(leadsDoc()?.doc.added).toHaveLength(2000)
  })
})

describe('errors', () => {
  it('a failing transaction returns 500 {message}', async () => {
    fake.db.fail = new Error('aborted')
    expect(await call(payload())).toEqual({ statusCode: 500, body: { message: expect.any(String) } })
  })

  it('a failing integration read returns 500 {message}', async () => {
    const original = fake.db.doc
    fake.db.doc = (path: string) => ({ path, get: async () => { throw new Error('unavailable') } }) as ReturnType<typeof original>
    try {
      expect(await call(payload())).toEqual({ statusCode: 500, body: { message: expect.any(String) } })
    } finally {
      fake.db.doc = original
    }
  })
})

describe('round robin skips staff who are away today', () => {
  // NOW is 2026-12-16 15:30 IST.
  const today = '2026-12-16'
  const execOfNewLead = () => leadsDoc()?.doc.added.at(-1)?.exec

  beforeEach(() => {
    fake.docs.set('hr_employees/E1', { email: 'ravi@example.com', crmName: 'Ravi', name: 'Ravi K' })
    fake.docs.set('hr_employees/E2', { email: 'meera@example.com', name: 'Meera' })
  })

  it('approved leave today → the next person gets the lead and the pointer moves past them', async () => {
    fake.docs.set('hr_requests/R1', { type: 'leave', status: 'approved', employeeEmail: 'ravi@example.com', payload: { from: today, to: today } })
    expect((await call(payload())).statusCode).toBe(200)
    expect(execOfNewLead()).toBe('Meera')
    expect(fake.docs.get('integrations/googleAds')).toMatchObject({ nextIndex: 2 })
  })

  it('HR-marked absent today is skipped too', async () => {
    fake.docs.set(`hr_attendance/E1_${today}`, { empId: 'E1', date: today, status: 'absent', source: 'hr' })
    await call(payload())
    expect(execOfNewLead()).toBe('Meera')
  })

  it('half-day leave, pending leave or leave on another day keeps the normal order', async () => {
    fake.docs.set('hr_requests/R1', { type: 'leave', status: 'approved', employeeEmail: 'ravi@example.com', payload: { from: today, to: today, halfDay: true } })
    fake.docs.set('hr_requests/R2', { type: 'leave', status: 'pending', employeeEmail: 'ravi@example.com', payload: { from: today, to: today } })
    fake.docs.set('hr_requests/R3', { type: 'leave', status: 'approved', employeeEmail: 'ravi@example.com', payload: { from: '2026-12-18', to: '2026-12-19' } })
    await call(payload())
    expect(execOfNewLead()).toBe('Ravi')
  })

  it('everyone away → normal order', async () => {
    for (const [id, email] of [['R1', 'ravi@example.com'], ['R2', 'meera@example.com']]) fake.docs.set(`hr_requests/${id}`, { type: 'leave', status: 'approved', employeeEmail: email, payload: { from: today, to: today } })
    await call(payload())
    expect(execOfNewLead()).toBe('Ravi')
    expect(fake.docs.get('integrations/googleAds')).toMatchObject({ nextIndex: 1 })
  })

  it('if HR data cannot be read the lead is still captured in normal order', async () => {
    fake.db.queryFail = new Error('index missing')
    fake.docs.set('hr_requests/R1', { type: 'leave', status: 'approved', employeeEmail: 'ravi@example.com', payload: { from: today, to: today } })
    expect((await call(payload())).statusCode).toBe(200)
    expect(execOfNewLead()).toBe('Ravi')
  })
})
