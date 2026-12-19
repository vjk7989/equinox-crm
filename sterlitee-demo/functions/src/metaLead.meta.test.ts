import { createHmac } from 'node:crypto'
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
    doc: (path: string): Ref & { get: () => Promise<ReturnType<typeof snapshot>> } => ({ path, get: async () => snapshot(path) }),
    collection: (name: string) => {
      const query = (filters: [string, unknown][]): { where: (field: string, op: string, value: unknown) => unknown; get: () => Promise<unknown> } => ({
        where: (field: string, _op: string, value: unknown) => query([...filters, [field, value]]),
        get: async () => {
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
  return { docs, writes, db, reset: () => { docs.clear(); writes.length = 0; autoId = 0; db.fail = null } }
})

vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => 'SERVER_TIME' } }))
vi.mock('firebase-functions/v2/https', () => ({ onRequest: (_options: unknown, handler: unknown) => handler }))
vi.mock('firebase-functions/params', () => ({ defineSecret: (name: string) => ({ value: () => (name === 'META_APP_SECRET' ? APP_SECRET : PAGE_TOKEN) }) }))

import { metaLead } from './metaLead'
import { DEFAULT_META, GRAPH_VERSION, sanitizeMeta } from './metaLib'
import { fetchMetaLead, processLeadgen, type FetchLike } from './metaProcess'

// Edge cases on top of metaLead.test.ts; the in-memory Firestore harness is copied from there.

const APP_SECRET = 'app-secret-xyz'
const PAGE_TOKEN = 'page-token-SECRET-123'
const VERIFY = 'verify-token-0123'
const NOW = new Date('2026-12-16T10:00:00.000Z')

type Response = { statusCode: number; body: unknown; type?: string }
const run = async (req: Data): Promise<Response> => {
  const response: Response = { statusCode: 0, body: undefined }
  const res = {
    status: (code: number) => { response.statusCode = code; return res },
    json: (payload: unknown) => { response.body = payload; return res },
    type: (value: string) => { response.type = value; return res },
    send: (payload: unknown) => { response.body = payload; return res },
  }
  await (metaLead as unknown as (req: unknown, res: unknown) => Promise<void>)(req, res)
  return response
}
const sign = (raw: string, secret = APP_SECRET) => 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex')
const post = (body: unknown, signature?: string | null) => {
  const raw = JSON.stringify(body)
  const headers: Record<string, string> = {}
  if (signature !== null) headers['x-hub-signature-256'] = signature ?? sign(raw)
  return run({ method: 'POST', body, rawBody: Buffer.from(raw), get: (name: string) => headers[name.toLowerCase()] })
}
const get = (query: Data) => run({ method: 'GET', query })
const delivery = (leadgenId = 'LG-1', formId = 'F-1') => ({ object: 'page', entry: [{ id: 'P-1', changes: [{ field: 'leadgen', value: { leadgen_id: leadgenId, form_id: formId, page_id: 'P-1', ad_id: 'AD-1', adgroup_id: 'AG-1', created_time: 1 } }] }] })

const graphLead = (extra: Data = {}) => ({
  created_time: '2026-12-16T09:59:00+0000', form_id: 'F-1', ad_id: 'AD-1', ad_name: 'Spring ad', campaign_name: 'Spring', platform: 'fb',
  field_data: [
    { name: 'full_name', values: ['Asha Rao'] },
    { name: 'phone_number', values: ['p:+919876543210'] },
    { name: 'email', values: ['Asha@Example.COM'] },
    { name: 'city', values: ['Pune'] },
    { name: 'budget_range', values: ['80L to 1Cr'] },
  ],
  ...extra,
})
const stubGraph = (payload: Data | (() => never), status = 200) => {
  const fetchMock = vi.fn(async (_url: string, _init?: unknown) => {
    if (typeof payload === 'function') payload()
    return { ok: status < 400, status, json: async () => payload }
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}
const crmLeads = () => [...fake.docs.entries()].filter(([path]) => path.startsWith('crm_leads/')).map(([, data]) => data)
const activities = () => fake.writes.filter(write => write.path.startsWith('lead_activities/'))
const metaDocs = () => [...fake.docs.entries()].filter(([path]) => path.startsWith('meta_leads/'))

beforeEach(() => {
  fake.reset()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  fake.docs.set('shared_documents/access', { doc: { users: ['Ravi', 'Meera', 'Kavya'].map(name => ({ name, email: `${name.toLowerCase()}@sterlitee.com`, status: name === 'Meera' ? 'Invited' : 'Active' })) } })
  fake.docs.set('integrations/meta', { verifyToken: VERIFY })
  fake.docs.set('integrations/googleAds', { key: 'k', assignees: ['Ravi', 'Meera'], nextIndex: 0 })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const settingsOf = (meta: Data = {}) => ({ meta: sanitizeMeta(meta), googleAdsAssignees: ['Ravi', 'Meera'] })
const change = (leadgenId = 'LG-1') => ({ leadgenId, formId: 'F-1', pageId: 'P-1', adId: 'AD-1' })
const setMeta = (meta: Data) => fake.docs.set('shared_documents/crm_settings', { doc: { meta } })
const withFields = (...fields: Array<[string, string]>) => graphLead({ field_data: fields.map(([name, value]) => ({ name, values: [value] })) })

describe('GET verify edges', () => {
  const ok = { 'hub.mode': 'subscribe', 'hub.verify_token': VERIFY, 'hub.challenge': 'abc123' }

  it('returns exactly the challenge text and nothing else', async () => {
    const response = await get(ok)
    expect(response).toEqual({ statusCode: 200, body: 'abc123', type: 'text/plain' })
  })

  it.each([
    ['upper-cased token', { ...ok, 'hub.verify_token': VERIFY.toUpperCase() }],
    ['token with trailing space', { ...ok, 'hub.verify_token': VERIFY + ' ' }],
    ['token with leading space', { ...ok, 'hub.verify_token': ' ' + VERIFY }],
    ['token prefix', { ...ok, 'hub.verify_token': VERIFY.slice(0, -1) }],
    ['empty token', { ...ok, 'hub.verify_token': '' }],
    ['mode Subscribe', { ...ok, 'hub.mode': 'Subscribe' }],
    ['mode missing', { 'hub.verify_token': VERIFY, 'hub.challenge': '1' }],
    ['token as array', { ...ok, 'hub.verify_token': [VERIFY] }],
    ['token as duplicate params', { ...ok, 'hub.verify_token': [VERIFY, VERIFY] }],
    ['mode as array', { ...ok, 'hub.mode': ['subscribe'] }],
    ['token as object', { ...ok, 'hub.verify_token': { x: VERIFY } }],
  ])('%s → 403', async (_label, query) => {
    expect((await get(query)).statusCode).toBe(403)
  })

  it.each([
    ['doc missing', null],
    ['token empty string', { verifyToken: '' }],
    ['token not a string', { verifyToken: 12345 }],
  ])('stored %s → 403 even for a matching-looking request', async (_label, stored) => {
    if (stored === null) fake.docs.delete('integrations/meta')
    else fake.docs.set('integrations/meta', stored)
    expect((await get({ ...ok, 'hub.verify_token': '' })).statusCode).toBe(403)
    expect((await get({ ...ok, 'hub.verify_token': '12345' })).statusCode).toBe(403)
  })

  // AC: array-valued query params → 403. An array challenge currently echoes "a,b" with 200.
  it('array-valued hub.challenge is refused', async () => {
    expect((await get({ ...ok, 'hub.challenge': ['a', 'b'] })).statusCode).toBe(403)
  })

  it('a Firestore read failure answers 500, not 200', async () => {
    const original = fake.db.doc
    fake.db.doc = (path: string) => ({ path, get: async () => { throw new Error('down') } })
    try {
      expect((await get(ok)).statusCode).toBe(500)
    } finally {
      fake.db.doc = original
    }
  })
})

describe('POST signature edges', () => {
  const raw = JSON.stringify(delivery())
  const postRaw = (rawText: string, body: unknown, signature: string | undefined) =>
    run({ method: 'POST', body, rawBody: Buffer.from(rawText), get: (name: string) => (name.toLowerCase() === 'x-hub-signature-256' ? signature : undefined) })

  it.each([
    ['upper-case hex', sign(raw).replace(/[a-f]/g, c => c.toUpperCase()).replace('SHA', 'sha')],
    ['wrong prefix', sign(raw).replace('sha256=', 'sha1=')],
    ['one hex char short', sign(raw).slice(0, -1)],
    ['one hex char long', sign(raw) + 'a'],
    ['garbled hex', 'sha256=' + 'g'.repeat(64)],
    ['empty', ''],
    ['missing', undefined],
  ])('%s → 401, no fetch, nothing written', async (_label, signature) => {
    const fetchMock = stubGraph(graphLead())
    expect((await postRaw(raw, delivery(), signature)).statusCode).toBe(401)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(fake.writes).toEqual([])
  })

  it('a signature over re-serialised JSON instead of the raw bytes → 401', async () => {
    const rawSpaced = '{ "object": "page", "entry": [] }'
    const body = JSON.parse(rawSpaced)
    expect((await postRaw(rawSpaced, body, sign(JSON.stringify(body)))).statusCode).toBe(401)
    expect((await postRaw(rawSpaced, body, sign(rawSpaced))).statusCode).toBe(200)
  })

  it('a valid signature with a tampered parsed body still only processes what was signed (pinned: body is trusted once raw matches)', async () => {
    const fetchMock = stubGraph(graphLead())
    expect((await postRaw(raw, delivery(), sign(raw))).statusCode).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('payload robustness', () => {
  it.each([
    ['object user', { object: 'user', entry: delivery().entry }],
    ['empty entry', { object: 'page', entry: [] }],
    ['missing leadgen_id', { object: 'page', entry: [{ id: 'P', changes: [{ field: 'leadgen', value: { form_id: 'F' } }] }] }],
    ['empty object', {}],
  ])('%s → 200, nothing fetched or written', async (_label, body) => {
    const fetchMock = stubGraph(graphLead())
    expect((await post(body)).statusCode).toBe(200)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(fake.writes).toEqual([])
  })

  it('multiple entries and changes in one delivery are each processed once', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      const id = url.split('/')[4].split('?')[0]
      const phone = { 'LG-A': '9000000001', 'LG-B': '9000000002', 'LG-C': '9000000003' }[id] ?? '9000000009'
      return { ok: true, status: 200, json: async () => withFields(['full_name', id], ['phone_number', phone]) }
    })
    vi.stubGlobal('fetch', fetchMock)
    const body = {
      object: 'page',
      entry: [
        { id: 'P-1', changes: [{ field: 'leadgen', value: { leadgen_id: 'LG-A', form_id: 'F-1' } }, { field: 'feed', value: {} }, { field: 'leadgen', value: { leadgen_id: 'LG-B', form_id: 'F-1' } }] },
        { id: 'P-2', changes: [{ field: 'leadgen', value: { leadgen_id: 'LG-C', form_id: 'F-1' } }] },
      ],
    }
    expect((await post(body)).statusCode).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(crmLeads().map(lead => lead.name).sort()).toEqual(['LG-A', 'LG-B', 'LG-C'])
    expect(metaDocs()).toHaveLength(3)
  })

  it('the same leadgen_id twice in one delivery creates one lead and fetches once', async () => {
    const fetchMock = stubGraph(graphLead())
    const body = { object: 'page', entry: [{ id: 'P', changes: [0, 1].map(() => ({ field: 'leadgen', value: { leadgen_id: 'LG-1', form_id: 'F-1' } })) }, delivery().entry[0]] }
    expect((await post(body)).statusCode).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(crmLeads()).toHaveLength(1)
    expect(activities()).toHaveLength(1)
  })

  it('one failing change does not stop the others; the delivery answers 500 so Meta redelivers', async () => {
    stubGraph(graphLead())
    const original = fake.db.runTransaction
    let calls = 0
    fake.db.runTransaction = async work => (++calls === 1 ? Promise.reject(new Error('blip')) : original(work))
    const body = { object: 'page', entry: [{ id: 'P', changes: ['LG-X', 'LG-Y'].map(id => ({ field: 'leadgen', value: { leadgen_id: id } })) }] }
    try {
      expect((await post(body)).statusCode).toBe(500)
    } finally {
      fake.db.runTransaction = original
    }
    expect(crmLeads()).toHaveLength(1)
  })
})

describe('dedupe', () => {
  it.each(['created', 'duplicate'])('a stored %s status skips without fetching', async status => {
    fake.docs.set('meta_leads/LG-1', { status })
    const fetchImpl = vi.fn()
    expect(await processLeadgen(fake.db as never, settingsOf(), change(), PAGE_TOKEN, fetchImpl as never)).toBe('skipped')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it.each(['fetch_failed', 'paused', 'something-else'])('a stored %s status is retried', async status => {
    fake.docs.set('meta_leads/LG-1', { status })
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 200, json: async () => graphLead() }))
    expect(await processLeadgen(fake.db as never, settingsOf(), change(), PAGE_TOKEN, fetchImpl)).toBe('created')
    expect(fake.docs.get('meta_leads/LG-1')).toMatchObject({ status: 'created' })
  })

  it('a paused notification is picked up once intake is re-enabled', async () => {
    setMeta({ enabled: false })
    stubGraph(graphLead())
    await post(delivery())
    expect(crmLeads()).toEqual([])
    setMeta({ enabled: true })
    await post(delivery())
    expect(crmLeads()).toHaveLength(1)
  })

  it('concurrent deliveries of the same leadgen_id create only one lead', async () => {
    stubGraph(graphLead())
    await Promise.all([post(delivery()), post(delivery()), post(delivery())])
    expect(crmLeads()).toHaveLength(1)
    expect(activities()).toHaveLength(1)
    expect(fake.docs.get('meta_leads/LG-1')).toMatchObject({ status: 'created' })
  })

  it('a failure record never overwrites a created record', async () => {
    stubGraph(graphLead())
    await post(delivery())
    const failing: FetchLike = async () => { throw new Error('late') }
    // Bypass the early skip by racing: record() itself must refuse to downgrade.
    fake.docs.set('meta_leads/LG-1', { status: 'created', leadId: 'L-1' })
    expect(await processLeadgen(fake.db as never, settingsOf(), change(), PAGE_TOKEN, failing)).toBe('skipped')
    expect(fake.docs.get('meta_leads/LG-1')).toMatchObject({ status: 'created' })
  })
})

describe('Graph fetch', () => {
  it('uses the GRAPH_VERSION constant, encodes the id and passes an abort signal', async () => {
    const fetchImpl = vi.fn(async (_url: string, _init: { signal: AbortSignal }) => ({ ok: true, status: 200, json: async () => ({}) }))
    await fetchMetaLead('LG 1/2', PAGE_TOKEN, fetchImpl)
    const [url, init] = fetchImpl.mock.calls[0]
    expect(url.startsWith(`https://graph.facebook.com/${GRAPH_VERSION}/LG%201%2F2?`)).toBe(true)
    expect(init.signal).toBeInstanceOf(AbortSignal)
  })

  it('returns the requested id even if Graph echoes another', async () => {
    const fetchImpl: FetchLike = async () => ({ ok: true, status: 200, json: async () => ({ id: 'OTHER', platform: 'ig' }) })
    expect(await fetchMetaLead('LG-1', PAGE_TOKEN, fetchImpl)).toMatchObject({ id: 'LG-1', platform: 'ig' })
  })

  it('a timeout is stored as fetch_failed', async () => {
    const fetchImpl: FetchLike = async () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError') }
    expect(await processLeadgen(fake.db as never, settingsOf(), change(), PAGE_TOKEN, fetchImpl)).toBe('fetch_failed')
    expect(fake.docs.get('meta_leads/LG-1')).toMatchObject({ status: 'fetch_failed', error: expect.stringContaining('timeout') })
    expect(crmLeads()).toEqual([])
  })

  it.each([400, 401, 404, 500, 503])('Graph %i → fetch_failed with status in the error', async status => {
    const fetchImpl: FetchLike = async () => ({ ok: false, status, json: async () => ({ error: { message: 'bad' } }) })
    expect(await processLeadgen(fake.db as never, settingsOf(), change(), PAGE_TOKEN, fetchImpl)).toBe('fetch_failed')
    expect(fake.docs.get('meta_leads/LG-1')?.error).toBe(`Graph API ${status}: bad`)
  })

  it('a non-JSON error body still yields fetch_failed', async () => {
    const fetchImpl: FetchLike = async () => ({ ok: false, status: 502, json: async () => { throw new SyntaxError('html') } })
    expect(await processLeadgen(fake.db as never, settingsOf(), change(), PAGE_TOKEN, fetchImpl)).toBe('fetch_failed')
    expect(fake.docs.get('meta_leads/LG-1')?.error).toBe('Graph API 502: no detail')
  })

  it('the token is scrubbed when an error echoes the full request URL', async () => {
    const fetchImpl: FetchLike = async url => { throw new Error(`request to ${url} failed`) }
    await processLeadgen(fake.db as never, settingsOf(), change(), PAGE_TOKEN, fetchImpl)
    expect(JSON.stringify(fake.docs.get('meta_leads/LG-1'))).not.toContain(PAGE_TOKEN)
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(PAGE_TOKEN)
  })

  // Tokens with URL-reserved characters appear percent-encoded in the URL, so a split on the raw token misses them.
  it('a token with URL-reserved characters is also scrubbed from an echoed URL', async () => {
    const token = 'EAAB|abc+def/ghi='
    const fetchImpl: FetchLike = async url => { throw new Error(`request to ${url} failed`) }
    await processLeadgen(fake.db as never, settingsOf(), change(), token, fetchImpl)
    const stored = String(fake.docs.get('meta_leads/LG-1')?.error)
    expect(stored).not.toContain(token)
    expect(stored).not.toContain(encodeURIComponent(token))
  })

  it('the token is scrubbed from a Graph error message even when the message is long', async () => {
    const fetchImpl: FetchLike = async () => ({ ok: false, status: 400, json: async () => ({ error: { message: 'x'.repeat(480) + PAGE_TOKEN } }) })
    await processLeadgen(fake.db as never, settingsOf(), change(), PAGE_TOKEN, fetchImpl)
    const stored = String(fake.docs.get('meta_leads/LG-1')?.error)
    expect(stored.length).toBeLessThanOrEqual(500)
    expect(stored).not.toContain(PAGE_TOKEN.slice(0, 8))
  })
})

describe('field mapping through intake', () => {
  it.each([
    ['+91 98765 43210'], ['0091 98765 43210'], ['98765-43210'], ['09876543210'],
  ])('phone %s is stored as 10 digits with a matching phoneKey', async raw => {
    stubGraph(withFields(['full_name', 'A'], ['phone_number', raw]))
    await post(delivery())
    expect(crmLeads()[0]).toMatchObject({ phone: '9876543210', phoneKey: '9876543210' })
  })

  it('a formatted phone is still caught as a duplicate of an existing lead', async () => {
    fake.docs.set('crm_leads/L-OLD', { id: 'L-OLD', phone: '9876543210', phoneKey: '9876543210' })
    stubGraph(withFields(['full_name', 'A'], ['phone_number', '0091 98765-43210']))
    await post(delivery())
    expect(crmLeads()).toHaveLength(1)
    expect(fake.docs.get('meta_leads/LG-1')).toMatchObject({ status: 'duplicate', leadId: 'L-OLD' })
  })

  it('email is lower-cased; unknown fields land in the note; empty values are ignored', async () => {
    stubGraph(withFields(['full_name', 'A'], ['phone_number', '9876543210'], ['email', 'X@Y.IN'], ['when_to_call', 'evening'], ['budget', '   ']))
    await post(delivery())
    expect(crmLeads()[0].email).toBe('x@y.in')
    expect(String(activities()[0].data.body)).toContain('when to call: evening')
    expect(String(activities()[0].data.body)).not.toContain('budget')
  })

  // AC: email validated. Today an invalid email is stored verbatim on the lead.
  it('an invalid email is not stored on the lead', async () => {
    stubGraph(withFields(['full_name', 'A'], ['phone_number', '9876543210'], ['email', 'not-an-email']))
    await post(delivery())
    expect(crmLeads()[0].email).toBe('')
  })

  // Pinned behaviour: with neither phone nor email the lead is still created, unassigned contact-wise, never lost.
  it('missing phone AND email still creates a lead named "Meta lead" with the answers in the note', async () => {
    stubGraph(withFields(['city', 'Pune'], ['question', 'yes']))
    expect((await post(delivery())).statusCode).toBe(200)
    expect(crmLeads()).toHaveLength(1)
    expect(crmLeads()[0]).toMatchObject({ name: 'Meta lead', phone: '', email: '', city: 'Pune' })
    expect(String(activities()[0].data.body)).toContain('question: yes')
    expect(fake.docs.get('meta_leads/LG-1')).toMatchObject({ status: 'created' })
  })

  it('two leads without a phone are not treated as duplicates of each other', async () => {
    stubGraph(withFields(['full_name', 'A']))
    await post(delivery('LG-1'))
    await post(delivery('LG-2'))
    expect(crmLeads()).toHaveLength(2)
  })

  // The website path rejects a phone outside its digit limits; Meta stores it and skips the duplicate check.
  it('a phone that is not 10 digits after normalising is not stored as a valid phone', async () => {
    stubGraph(withFields(['full_name', 'A'], ['phone_number', '12345']))
    await post(delivery())
    expect(crmLeads()[0].phone).not.toBe('12345')
  })
})

describe('source and project', () => {
  it.each([['ig', 'Instagram Lead Ad'], ['fb', 'Meta Lead Ad'], ['', 'Meta Lead Ad'], [undefined, 'Meta Lead Ad'], ['messenger', 'Meta Lead Ad']])('platform %s → %s', async (platform, source) => {
    stubGraph(graphLead({ platform }))
    await post(delivery())
    expect(crmLeads()[0].source).toBe(source)
  })

  // AC: case variants of ig count as Instagram. metaProcess.ts:55 compares strictly to 'ig'.
  it.each(['IG', 'Ig', ' ig '])('platform %s → Instagram Lead Ad', async platform => {
    stubGraph(graphLead({ platform }))
    await post(delivery())
    expect(crmLeads()[0].source).toBe('Instagram Lead Ad')
  })

  it('admin source labels are used', async () => {
    setMeta({ sourceLabel: 'FB Form', instagramSourceLabel: 'IG Form' })
    stubGraph(graphLead({ platform: 'ig' }))
    await post(delivery('LG-1'))
    stubGraph(graphLead({ platform: 'fb', field_data: [{ name: 'phone_number', values: ['9000000002'] }] }))
    await post(delivery('LG-2'))
    expect(crmLeads().map(lead => lead.source).sort()).toEqual(['FB Form', 'IG Form'])
  })

  it('an unmapped form, or a form id that is an Object.prototype key, gets defaultProject', async () => {
    setMeta({ formProjects: { 'F-9': 'Other' }, defaultProject: 'Default P' })
    stubGraph(graphLead({ form_id: 'constructor' }))
    await post(delivery())
    expect(crmLeads()[0].project).toBe('Default P')
  })

  it('the Graph form_id wins over the webhook form_id; webhook form_id is the fallback', async () => {
    setMeta({ formProjects: { 'F-1': 'Webhook P', 'F-G': 'Graph P' } })
    stubGraph(graphLead({ form_id: 'F-G' }))
    await post(delivery('LG-1'))
    stubGraph(graphLead({ form_id: undefined, field_data: [{ name: 'phone_number', values: ['9000000002'] }] }))
    await post(delivery('LG-2'))
    expect(crmLeads().map(lead => lead.project).sort()).toEqual(['Graph P', 'Webhook P'])
  })
})

describe('intake assignment', () => {
  it('meta.assignees overrides Google Ads assignees; an empty list leaves leads unassigned', async () => {
    setMeta({ assignees: ['Kavya'] })
    stubGraph(graphLead())
    await post(delivery())
    expect(crmLeads()[0]).toMatchObject({ exec: 'Kavya', execEmail: 'kavya@sterlitee.com' })
  })

  it('an explicitly empty assignee list leaves the lead unassigned (pinned)', async () => {
    setMeta({ assignees: [] })
    stubGraph(graphLead())
    await post(delivery())
    expect(crmLeads()[0]).toMatchObject({ exec: '', execEmail: '' })
  })

  it('round robin survives a garbage nextIndex and keeps the verify token', async () => {
    fake.docs.set('integrations/meta', { verifyToken: VERIFY, nextIndex: 'oops' })
    stubGraph(graphLead())
    await post(delivery())
    expect(crmLeads()[0].exec).toBe('Ravi')
    expect(fake.docs.get('integrations/meta')).toEqual({ verifyToken: VERIFY, nextIndex: 1 })
  })

  it('keepUnassigned does not advance the round robin', async () => {
    setMeta({ enabled: false, pausedBehaviour: 'keepUnassigned' })
    fake.docs.set('integrations/meta', { verifyToken: VERIFY, nextIndex: 1 })
    stubGraph(graphLead())
    await post(delivery())
    expect(crmLeads()[0].exec).toBe('')
    expect(fake.docs.get('integrations/meta')?.nextIndex).toBe(1)
  })

  it('refuse while paused: 200, paused doc with webhook ids, no lead, no fetch', async () => {
    setMeta({ enabled: false, pausedBehaviour: 'refuse' })
    const fetchMock = stubGraph(graphLead())
    expect((await post(delivery())).statusCode).toBe(200)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(fake.docs.get('meta_leads/LG-1')).toMatchObject({ status: 'paused', formId: 'F-1', pageId: 'P-1', adId: 'AD-1' })
    expect(crmLeads()).toEqual([])
  })

  it('duplicate phone: meta_leads gets duplicate + leadId, existing lead untouched, round robin not advanced', async () => {
    fake.docs.set('crm_leads/L-OLD', { id: 'L-OLD', name: 'Old', phone: '9876543210', phoneKey: '9876543210', exec: 'Kavya' })
    stubGraph(graphLead())
    await post(delivery())
    expect(fake.docs.get('crm_leads/L-OLD')).toMatchObject({ name: 'Old', exec: 'Kavya' })
    expect(fake.docs.get('integrations/meta')?.nextIndex).toBeUndefined()
    expect(fake.docs.get('meta_leads/LG-1')).toMatchObject({ status: 'duplicate', leadId: 'L-OLD' })
  })

  it('unreadable CRM settings fall back to defaults and still create the lead', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { meta: 'garbage' } })
    stubGraph(graphLead())
    expect((await post(delivery())).statusCode).toBe(200)
    expect(crmLeads()[0]).toMatchObject({ source: DEFAULT_META.sourceLabel, project: DEFAULT_META.defaultProject })
  })

  it('a new lead carries attribution, with missing values omitted, and the fetch asks for campaign and adset fields', async () => {
    const fetchMock = stubGraph(graphLead({ campaign_id: 'C-1', adset_id: 'AS-1', adset_name: 'Pune 30+' }))
    await post(delivery())
    expect(String(fetchMock.mock.calls[0][0])).toContain('campaign_id,campaign_name,adset_id,adset_name')
    expect(crmLeads()[0].attribution).toEqual({ channel: 'meta', campaignId: 'C-1', campaignName: 'Spring', adsetId: 'AS-1', adsetName: 'Pune 30+', adId: 'AD-1', adName: 'Spring ad', formId: 'F-1', platform: 'fb' })
    fake.reset()
    stubGraph(graphLead({ ad_name: undefined, campaign_name: undefined }))
    await post(delivery('LG-2'))
    expect(crmLeads()[0].attribution).toEqual({ channel: 'meta', adId: 'AD-1', formId: 'F-1', platform: 'fb' })
  })
})
