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
        update: (ref: Ref, data: Data) => {
          pending.push(() => {
            docs.set(ref.path, { ...(docs.get(ref.path) ?? {}), ...data })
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

describe('webhook verification (GET)', () => {
  it('echoes the challenge as plain text when the token matches', async () => {
    expect(await get({ 'hub.mode': 'subscribe', 'hub.verify_token': VERIFY, 'hub.challenge': '12345' })).toEqual({ statusCode: 200, body: '12345', type: 'text/plain' })
  })

  it.each([
    ['wrong token', { 'hub.mode': 'subscribe', 'hub.verify_token': 'nope', 'hub.challenge': '1' }],
    ['wrong mode', { 'hub.mode': 'unsubscribe', 'hub.verify_token': VERIFY, 'hub.challenge': '1' }],
    ['no token', { 'hub.mode': 'subscribe', 'hub.challenge': '1' }],
  ])('%s → 403', async (_label, query) => {
    expect((await get(query)).statusCode).toBe(403)
  })

  it('403 when no verify token is stored', async () => {
    fake.docs.set('integrations/meta', {})
    expect((await get({ 'hub.mode': 'subscribe', 'hub.verify_token': '', 'hub.challenge': '1' })).statusCode).toBe(403)
  })
})

describe('signature', () => {
  it.each([['wrong secret', sign('x', 'other')], ['no prefix', 'abc'], ['missing header', null]])('%s → 401, nothing written', async (_label, signature) => {
    const fetchMock = stubGraph(graphLead())
    expect((await post(delivery(), signature)).statusCode).toBe(401)
    expect(fake.writes).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('missing raw body → 401', async () => {
    expect((await run({ method: 'POST', body: delivery(), get: () => sign('x') })).statusCode).toBe(401)
  })

  it('PUT → 405', async () => {
    expect((await run({ method: 'PUT', query: {} })).statusCode).toBe(405)
  })
})

describe('leadgen intake', () => {
  it('creates a lead with round-robin, execEmail (incl. invited staff), note and dedupe doc', async () => {
    const fetchMock = stubGraph(graphLead())
    expect((await post(delivery())).statusCode).toBe(200)
    const url = String(fetchMock.mock.calls[0][0])
    expect(url).toContain('https://graph.facebook.com/v23.0/LG-1?fields=')
    expect(url).toContain(`access_token=${PAGE_TOKEN}`)
    const [lead] = crmLeads()
    expect(lead).toMatchObject({ name: 'Asha Rao', phone: '9876543210', email: 'asha@example.com', city: 'Pune', source: 'Meta Lead Ad', project: 'Sterlitee Regal Park', status: 'pre-fresh', exec: 'Ravi', execEmail: 'ravi@sterlitee.com' })
    expect(fake.docs.get('integrations/meta')).toMatchObject({ nextIndex: 1, verifyToken: VERIFY })
    expect(activities()[0].data.body).toContain('budget range: 80L to 1Cr')
    expect(activities()[0].data.body).toContain('campaign Spring')
    expect(metaDocs()[0][1]).toMatchObject({ status: 'created', formId: 'F-1', campaignName: 'Spring', adName: 'Spring ad' })
    stubGraph(graphLead({ field_data: [{ name: 'full_name', values: ['Ben'] }, { name: 'phone_number', values: ['9876500002'] }] }))
    await post(delivery('LG-2'))
    expect(crmLeads().map(item => item.exec)).toEqual(['Ravi', 'Meera'])
    expect(crmLeads()[1].execEmail).toBe('meera@sterlitee.com')
  })

  it('a repeated leadgen id is ignored without fetching again', async () => {
    const fetchMock = stubGraph(graphLead())
    await post(delivery())
    const writesBefore = fake.writes.length
    expect((await post(delivery())).statusCode).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fake.writes.length).toBe(writesBefore)
    expect(crmLeads()).toHaveLength(1)
  })

  it('a duplicate phone adds a note to the existing lead and creates no lead', async () => {
    fake.docs.set('crm_leads/L-OLD', { id: 'L-OLD', name: 'Asha', phone: '9876543210', phoneKey: '9876543210' })
    stubGraph(graphLead())
    await post(delivery())
    expect(crmLeads()).toHaveLength(1)
    expect(activities()).toHaveLength(1)
    expect(activities()[0].data).toMatchObject({ lead_id: 'L-OLD' })
    expect(String(activities()[0].data.body)).toContain('enquiry again')
    expect(metaDocs()[0][1]).toMatchObject({ status: 'duplicate', leadId: 'L-OLD' })
  })

  it('Instagram leads use the Instagram source', async () => {
    stubGraph(graphLead({ platform: 'ig' }))
    await post(delivery())
    expect(crmLeads()[0].source).toBe('Instagram Lead Ad')
  })

  it('the form decides the project, and admin field mapping is applied', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { meta: { formProjects: { 'F-1': 'Sterlitee Heights' }, fieldMap: { budget_range: 'city', city: 'note' }, defaultStatus: 'pre-warm' } } })
    stubGraph(graphLead())
    await post(delivery())
    expect(crmLeads()[0]).toMatchObject({ project: 'Sterlitee Heights', status: 'pre-warm', city: '80L to 1Cr' })
    expect(activities()[0].data.body).toContain('city: Pune')
  })

  it('first and last name are joined when there is no full name', async () => {
    stubGraph(graphLead({ field_data: [{ name: 'first_name', values: ['Asha'] }, { name: 'last_name', values: ['Rao'] }, { name: 'phone_number', values: ['9876543210'] }] }))
    await post(delivery())
    expect(crmLeads()[0].name).toBe('Asha Rao')
  })

  it('a Graph failure is stored without the token and logged as an error', async () => {
    stubGraph({ error: { message: `Invalid token ${PAGE_TOKEN}` } }, 400)
    expect((await post(delivery())).statusCode).toBe(200)
    expect(crmLeads()).toEqual([])
    const stored = metaDocs()[0][1]
    expect(stored).toMatchObject({ status: 'fetch_failed' })
    expect(JSON.stringify(stored)).not.toContain(PAGE_TOKEN)
    expect(console.error).toHaveBeenCalled()
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(PAGE_TOKEN)
  })

  it('a failed fetch can be retried by a later delivery', async () => {
    stubGraph({}, 500)
    await post(delivery())
    stubGraph(graphLead())
    await post(delivery())
    expect(crmLeads()).toHaveLength(1)
    expect(metaDocs()[0][1]).toMatchObject({ status: 'created' })
  })

  it('a network error is stored as fetch_failed', async () => {
    stubGraph(() => { throw new Error('timeout') })
    expect((await post(delivery())).statusCode).toBe(200)
    expect(metaDocs()[0][1]).toMatchObject({ status: 'fetch_failed', error: 'timeout' })
  })

  it('paused with refuse records the notification for later and creates nothing', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { meta: { enabled: false } } })
    const fetchMock = stubGraph(graphLead())
    expect((await post(delivery())).statusCode).toBe(200)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(crmLeads()).toEqual([])
    expect(metaDocs()[0][1]).toMatchObject({ status: 'paused' })
  })

  it('paused with keepUnassigned keeps the lead unassigned', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { meta: { enabled: false, pausedBehaviour: 'keepUnassigned' } } })
    stubGraph(graphLead())
    await post(delivery())
    expect(crmLeads()[0]).toMatchObject({ exec: '', execEmail: '' })
  })

  it('a Firestore failure answers 500 so Meta redelivers', async () => {
    stubGraph(graphLead())
    fake.db.fail = new Error('down')
    expect((await post(delivery())).statusCode).toBe(500)
  })

  it('ignores non-leadgen changes', async () => {
    const fetchMock = stubGraph(graphLead())
    expect((await post({ object: 'page', entry: [{ id: 'P', changes: [{ field: 'feed', value: {} }] }] })).statusCode).toBe(200)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('WhatsApp opt-in from the form', () => {
  const consent = (answer: string) => graphLead({ field_data: [...(graphLead().field_data as Data[]), { name: 'wa_consent', values: [answer] }] })
  const mapConsent = () => fake.docs.set('shared_documents/crm_settings', { doc: { meta: { fieldMap: { wa_consent: 'waOptIn' } } } })

  it.each(['Yes', 'true', '1', 'I agree', 'I agree to receive WhatsApp updates'])('a mapped answer "%s" opts the new lead in', async answer => {
    mapConsent()
    stubGraph(consent(answer))
    await post(delivery())
    expect(crmLeads()[0]).toMatchObject({ waOptIn: true, waOptInAt: NOW.toISOString(), waOptInSource: 'meta_form' })
    expect(activities()[0].data.body).not.toContain('wa consent')
  })

  it.each(['No', 'false', '0', 'maybe'])('a mapped answer "%s" does not opt in', async answer => {
    mapConsent()
    stubGraph(consent(answer))
    await post(delivery())
    expect(crmLeads()[0].waOptIn).toBeUndefined()
  })

  it('an unmapped consent question is only a note', async () => {
    stubGraph(consent('Yes'))
    await post(delivery())
    expect(crmLeads()[0].waOptIn).toBeUndefined()
  })

  it('an existing lead with the same phone is opted in; an existing opt-in is never cleared', async () => {
    mapConsent()
    fake.docs.set('crm_leads/L-OLD', { id: 'L-OLD', phone: '9876543210', phoneKey: '9876543210', name: 'Old' })
    stubGraph(consent('Yes'))
    await post(delivery('LG-1'))
    expect(fake.docs.get('crm_leads/L-OLD')).toMatchObject({ waOptIn: true, waOptInAt: NOW.toISOString(), waOptInSource: 'meta_form' })
    fake.docs.set('crm_leads/L-OLD', { ...fake.docs.get('crm_leads/L-OLD'), waOptInAt: 'earlier', waOptInSource: 'website' })
    stubGraph(consent('No'))
    await post(delivery('LG-2'))
    expect(fake.docs.get('crm_leads/L-OLD')).toMatchObject({ waOptIn: true, waOptInAt: 'earlier', waOptInSource: 'website' })
    stubGraph(consent('Yes'))
    await post(delivery('LG-3'))
    expect(fake.docs.get('crm_leads/L-OLD')).toMatchObject({ waOptInAt: 'earlier', waOptInSource: 'website' })
  })
})
