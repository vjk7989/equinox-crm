import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Data = Record<string, unknown>

const fake = vi.hoisted(() => {
  const docs = new Map<string, Data>()
  const audits: Data[] = []
  const state = { auditFails: false, actor: { email: 'e@x.com', role: 'executive', isAdmin: false, isHr: false } }
  const db = {
    doc: (path: string) => ({ path, get: async () => ({ exists: docs.has(path), data: () => docs.get(path) }) }),
    collection: (name: string) => ({
      add: async (data: Data) => {
        if (state.auditFails) throw new Error('firestore down')
        if (name === 'meta_audit') audits.push(data)
      },
    }),
  }
  return { docs, audits, db, state }
})

const TOKEN = 'EAABsbCS1iHgBAKZC+tok/en=ZDZD'
const PAGE_TOKEN = 'EAAPageTok+page/tok=ZDZD'
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => 'SERVER_TIME' } }))
vi.mock('firebase-functions/params', () => ({ defineSecret: () => ({ value: () => TOKEN }) }))
vi.mock('firebase-functions/v2/https', () => ({
  onCall: (_options: unknown, handler: unknown) => handler,
  HttpsError: class extends Error { constructor(readonly code: string, message: string) { super(message) } },
}))
vi.mock('./hr/auth', () => ({ requireActor: async () => fake.state.actor }))

import { clearPageTokenCache } from './metaToken'
import { metaAdmin, runMetaAdmin } from './metaAdmin'

type Call = { method: string; path: string; token: string; query: Record<string, string>; body: Data | undefined }
type Reply = { status: number; body: unknown }
const calls: Call[] = []
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const fail = (message: string, extra: Data = {}): Reply => ({ status: 400, body: { error: { message, code: 100, ...extra } } })
const ok = (body: unknown): Reply => ({ status: 200, body })
const ALREADY = fail('A test lead already exists for this form')

// Each POST to {form}/test_leads takes the next reply; when the queue is empty it succeeds.
const route = {
  posts: [] as Reply[],
  existing: [{ id: '1001' }] as Data[],
  getFails: null as Reply | null,
  deleteFails: new Set<string>(),
  pageTokenRequired: false,
}
const actor = { email: 'a@x.com', role: 'admin' }
const run = (data: Data) => runMetaAdmin(fake.db as never, data, TOKEN, 'https://graph.test/v23.0', actor)
const flat = (calls: Call[]) => calls.map(c => `${c.method} ${c.path}`)
const consoleLines: string[] = []

// Every place a token could surface: results, audits, errors, console.
const leaks = (...values: unknown[]) => {
  const text = JSON.stringify(values, (_key, value: unknown) => (value instanceof Error ? `${value.message} ${value.stack ?? ''}` : value)) + consoleLines.join('\n')
  return [TOKEN, encodeURIComponent(TOKEN), PAGE_TOKEN, encodeURIComponent(PAGE_TOKEN)].filter(form => text.includes(form))
}

beforeEach(() => {
  fake.audits.length = 0
  fake.state.auditFails = false
  fake.docs.clear()
  fake.docs.set('integrations/meta', { pageId: '555' })
  calls.length = 0
  consoleLines.length = 0
  clearPageTokenCache()
  Object.assign(route, { posts: [], existing: [{ id: '1001' }], getFails: null, deleteFails: new Set<string>(), pageTokenRequired: false })
  for (const level of ['log', 'warn', 'error', 'info'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { consoleLines.push(args.map(a => (a instanceof Error ? `${a.message} ${a.stack ?? ''}` : String(a))).join(' ')) })
  }
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    const method = init?.method ?? 'GET'
    const path = url.pathname.replace('/v23.0', '')
    const token = url.searchParams.get('access_token') ?? ''
    calls.push({ method, path, token, query: Object.fromEntries(url.searchParams), body: init?.body ? (JSON.parse(String(init.body)) as Data) : undefined })
    if (method === 'GET' && path === '/555') return json(200, { access_token: PAGE_TOKEN })
    if (route.pageTokenRequired && token !== PAGE_TOKEN) return json(400, { error: { message: '(#190) This method must be called with a Page Access Token', code: 190 } })
    if (method === 'POST' && /^\/\d+\/test_leads$/.test(path)) {
      const next = route.posts.shift() ?? ok({ id: 'L9' })
      return json(next.status, next.body)
    }
    if (method === 'GET' && /^\/\d+\/test_leads$/.test(path)) {
      if (route.getFails) return json(route.getFails.status, route.getFails.body)
      return json(200, { data: route.existing })
    }
    if (method === 'DELETE') {
      if (route.deleteFails.has(path.slice(1))) return json(500, { error: { message: 'Delete failed', code: 2 } })
      return json(200, { success: true })
    }
    return json(404, { error: { message: 'no route', code: 100 } })
  })
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('testLead formId (AC: numeric)', () => {
  it.each([
    ['12a'], ['-1'], ['1.5'], ['1e3'], ['0x1F'], ['../555'], ['123/test_leads'], ['123?x=1'], ['１２３'], ['1'.repeat(31)], ['1'.repeat(101)],
    [123], [null], [{}], [['123']],
  ])('rejects %j without calling Meta or auditing', async formId => {
    await expect(run({ action: 'testLead', formId })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(calls).toEqual([])
    expect(fake.audits).toEqual([])
  })
  it('accepts the 30-digit boundary and trims whitespace', async () => {
    const long = '9'.repeat(30)
    expect(await run({ action: 'testLead', formId: ` ${long} ` })).toEqual({ leadId: 'L9' })
    expect(flat(calls)).toEqual([`POST /${long}/test_leads`])
  })
  it('fails closed when the page id is not set, before any Meta call', async () => {
    fake.docs.delete('integrations/meta')
    await expect(run({ action: 'testLead', formId: '123' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(calls).toEqual([])
  })
})

describe('testLead create (AC: POST through withPageToken, fixed values)', () => {
  it('sends exactly the fixed name and phone, nothing from the request', async () => {
    expect(await run({ action: 'testLead', formId: '123', name: 'Real Person', phone: '+911234567890', field_data: [{ name: 'x' }] })).toEqual({ leadId: 'L9' })
    expect(calls[0].body).toEqual({ field_data: [{ name: 'full_name', values: ['CRM Test Lead'] }, { name: 'phone_number', values: ['+919999999999'] }] })
  })
  it('Page-token swap: exchanges once and retries with the Page token, which is not the already-exists retry', async () => {
    route.pageTokenRequired = true
    expect(await run({ action: 'testLead', formId: '123' })).toEqual({ leadId: 'L9' })
    expect(calls.map(c => `${c.method} ${c.path} ${c.token === PAGE_TOKEN ? 'page' : 'sys'}`)).toEqual(['POST /123/test_leads sys', 'GET /555 sys', 'POST /123/test_leads page'])
    expect(fake.audits).toHaveLength(1)
    expect(leaks(fake.audits)).toEqual([])
  })
  it('Page-token swap then already-exists: GET, DELETE and the last POST all use the cached Page token', async () => {
    route.pageTokenRequired = true
    route.posts = [ALREADY]
    expect(await run({ action: 'testLead', formId: '123' })).toEqual({ leadId: 'L9' })
    expect(calls.map(c => `${c.method} ${c.path} ${c.token === PAGE_TOKEN ? 'page' : 'sys'}`)).toEqual([
      'POST /123/test_leads sys', 'GET /555 sys', 'POST /123/test_leads page', 'GET /123/test_leads page', 'DELETE /1001 page', 'POST /123/test_leads page',
    ])
  })
  it('a cached Page token is reused on the next call without another exchange', async () => {
    route.pageTokenRequired = true
    await run({ action: 'testLead', formId: '123' })
    calls.length = 0
    await run({ action: 'testLead', formId: '123' })
    expect(calls.map(c => `${c.method} ${c.path} ${c.token === PAGE_TOKEN ? 'page' : 'sys'}`)).toEqual(['POST /123/test_leads page'])
  })
  it('when the Page token exchange gives nothing the original error is audited and thrown', async () => {
    route.pageTokenRequired = true
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input))
      calls.push({ method: init?.method ?? 'GET', path: url.pathname.replace('/v23.0', ''), token: '', query: {}, body: undefined })
      if (url.pathname.endsWith('/555')) return json(200, {})
      return json(400, { error: { message: '(#190) This method must be called with a Page Access Token', code: 190 } })
    })
    await expect(run({ action: 'testLead', formId: '123' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(flat(calls)).toEqual(['POST /123/test_leads', 'GET /555'])
    expect(fake.audits.at(-1)).toMatchObject({ result: 'error', objectId: '123' })
  })
})

describe('testLead already-exists path (AC: GET, DELETE numeric ids, POST once more)', () => {
  it('deletes every listed test lead of the same form only, then posts once', async () => {
    route.posts = [ALREADY]
    route.existing = [{ id: '1001' }, { id: '1002' }]
    expect(await run({ action: 'testLead', formId: '123' })).toEqual({ leadId: 'L9' })
    expect(flat(calls)).toEqual(['POST /123/test_leads', 'GET /123/test_leads', 'DELETE /1001', 'DELETE /1002', 'POST /123/test_leads'])
    expect(calls[1].query).toMatchObject({ fields: 'id' })
  })
  it('skips test lead ids that are not numeric strings (no DELETE on them)', async () => {
    route.posts = [ALREADY]
    route.existing = [{ id: 'abc' }, { id: '1001/../555' }, { id: '555?method=delete' }, { id: '' }, {}, { id: 1002 }, { id: '1'.repeat(31) }, { id: '2002' }]
    expect(await run({ action: 'testLead', formId: '123' })).toEqual({ leadId: 'L9' })
    expect(calls.filter(c => c.method === 'DELETE').map(c => c.path)).toEqual(['/2002'])
  })
  it('an empty list means no DELETE, still exactly one more POST', async () => {
    route.posts = [ALREADY]
    route.existing = []
    expect(await run({ action: 'testLead', formId: '123' })).toEqual({ leadId: 'L9' })
    expect(flat(calls)).toEqual(['POST /123/test_leads', 'GET /123/test_leads', 'POST /123/test_leads'])
  })
  it('a DELETE failing partway stops there: no further DELETE, no second POST, error audited', async () => {
    route.posts = [ALREADY]
    route.existing = [{ id: '1001' }, { id: '1002' }, { id: '1003' }]
    route.deleteFails.add('1002')
    await expect(run({ action: 'testLead', formId: '123' })).rejects.toMatchObject({ code: 'unavailable', message: 'Meta: Delete failed' })
    expect(flat(calls)).toEqual(['POST /123/test_leads', 'GET /123/test_leads', 'DELETE /1001', 'DELETE /1002'])
    expect(fake.audits).toHaveLength(1)
    expect(fake.audits[0]).toMatchObject({ action: 'testLead', result: 'error', objectId: '123', error: 'Delete failed' })
  })
  it('the listing GET failing means no DELETE and no second POST', async () => {
    route.posts = [ALREADY]
    route.getFails = fail('Listing failed')
    await expect(run({ action: 'testLead', formId: '123' })).rejects.toMatchObject({ code: 'unavailable' })
    expect(flat(calls)).toEqual(['POST /123/test_leads', 'GET /123/test_leads'])
    expect(fake.audits.at(-1)).toMatchObject({ result: 'error', error: 'Listing failed' })
  })
  it('a second POST failing for another reason is thrown and audited; there is no third POST', async () => {
    route.posts = [ALREADY, fail('Form is archived')]
    await expect(run({ action: 'testLead', formId: '123' })).rejects.toMatchObject({ message: 'Meta: Form is archived' })
    expect(calls.filter(c => c.method === 'POST')).toHaveLength(2)
    expect(fake.audits).toEqual([expect.objectContaining({ result: 'error', error: 'Form is archived' })])
  })
  it('a second POST that again says already-exists is not retried a third time', async () => {
    route.posts = [ALREADY, ALREADY, ALREADY]
    await expect(run({ action: 'testLead', formId: '123' })).rejects.toMatchObject({ code: 'unavailable' })
    expect(calls.filter(c => c.method === 'POST')).toHaveLength(2)
    expect(calls.filter(c => c.method === 'GET')).toHaveLength(1)
  })
  // Behaviour today: the /already|exist/ match also fires on "does not exist". The GET and DELETEs stay scoped to
  // {formId}/test_leads, so only that form's test leads are removed, but it is still an extra write and a retry.
  it('an error that is not "already exists" ("does not exist") must not delete or retry', async () => {
    route.posts = [fail("Unsupported post request. Object with ID '123' does not exist, cannot be loaded due to missing permissions, or does not support this operation")]
    await run({ action: 'testLead', formId: '123' }).catch(() => undefined)
    expect(flat(calls)).toEqual(['POST /123/test_leads'])
  })
  it('an unrelated "already" only in error_user_msg does not trigger the delete path', async () => {
    route.posts = [fail('Invalid parameter', { error_user_msg: 'You have already reached the limit' })]
    await run({ action: 'testLead', formId: '123' }).catch(() => undefined)
    expect(calls.filter(c => c.method === 'DELETE')).toHaveLength(0)
    expect(calls.filter(c => c.method === 'POST')).toHaveLength(1)
  })
  it('a non-Graph error from fetch itself is audited as an error and not retried', async () => {
    vi.stubGlobal('fetch', async () => { throw new TypeError(`socket hang up ${TOKEN}`) })
    const error = await run({ action: 'testLead', formId: '123' }).catch(e => e as Error)
    expect(error).toMatchObject({ code: 'unavailable' })
    expect(fake.audits.at(-1)).toMatchObject({ result: 'error' })
    expect(leaks(error, fake.audits)).toEqual([])
  })
})

describe('testLead result and audit (AC: returns {leadId}, audits success and failure)', () => {
  it('returns only {leadId}, never other Graph fields', async () => {
    route.posts = [ok({ id: '777', access_token: TOKEN, extra: 'x' })]
    const result = await run({ action: 'testLead', formId: '123' })
    expect(result).toEqual({ leadId: '777' })
    expect(fake.audits[0]).toMatchObject({ action: 'testLead', level: 'form', result: 'ok', objectId: '123', after: '777', by: 'a@x.com', role: 'admin' })
  })
  it('a reply without an id is an error, audited', async () => {
    route.posts = [ok({})]
    await expect(run({ action: 'testLead', formId: '123' })).rejects.toMatchObject({ code: 'unavailable', message: 'Meta did not return the test lead id' })
    expect(fake.audits[0]).toMatchObject({ result: 'error' })
  })
  it('if the success audit cannot be written, the lead is still reported', async () => {
    fake.state.auditFails = true
    expect(await run({ action: 'testLead', formId: '123' })).toEqual({ leadId: 'L9' })
    expect(calls.filter(c => c.method === 'POST')).toHaveLength(1)
  })
  it('a failed audit write on the error path does not hide the Meta error', async () => {
    fake.state.auditFails = true
    route.posts = [fail('Invalid parameter')]
    await expect(run({ action: 'testLead', formId: '123' })).rejects.toMatchObject({ code: 'unavailable', message: 'Meta: Invalid parameter' })
  })
})

describe('testLead tokens never surface', () => {
  it('Meta echoing the token raw, url-encoded and as access_token= is scrubbed everywhere', async () => {
    const echo = `bad ${TOKEN} ${encodeURIComponent(TOKEN)} access_token=${encodeURIComponent(TOKEN)}`
    route.posts = [ALREADY, fail(echo, { error_user_msg: echo, error_user_title: echo })]
    const error = await run({ action: 'testLead', formId: '123' }).catch(e => e as Error)
    expect(error).toMatchObject({ code: 'unavailable' })
    expect(leaks(error, fake.audits)).toEqual([])
  })
  it('the Page token is scrubbed when Meta echoes it after the swap', async () => {
    route.pageTokenRequired = true
    route.posts = [fail(`bad ${PAGE_TOKEN} ${encodeURIComponent(PAGE_TOKEN)}`)]
    const error = await run({ action: 'testLead', formId: '123' }).catch(e => e as Error)
    expect(leaks(error, fake.audits)).toEqual([])
  })
  it('no request body carries a token', async () => {
    route.posts = [ALREADY]
    await run({ action: 'testLead', formId: '123' })
    expect(leaks(calls.map(c => c.body))).toEqual([])
  })
})

describe('metaAdmin callers', () => {
  const call = (role: string, permissions?: unknown) => {
    fake.state.actor = { email: 'u@x.com', role, isAdmin: false, isHr: false }
    if (permissions !== undefined) fake.docs.set('shared_documents/crm_settings', { doc: { permissions } })
    return (metaAdmin as unknown as (request: Data) => Promise<unknown>)({ data: { action: 'testLead', formId: '123' }, auth: {} })
  }
  it.each([
    ['executive', { marketingRoles: ['marketing'] }],
    ['executive', undefined],
    ['', { marketingRoles: [''] }],
    ['', { marketingRoles: ['marketing'] }],
    ['  ', { marketingRoles: ['  '] }],
    ['Admin', { marketingRoles: ['marketing'] }],
  ])('role %j is denied before any Meta call', async (role, permissions) => {
    await expect(call(role, permissions)).rejects.toMatchObject({ code: 'permission-denied' })
    expect(calls).toEqual([])
    expect(fake.audits).toEqual([])
  })
  it('a marketing role on the list is allowed and the secret token is never returned', async () => {
    const result = await call('marketing', { marketingRoles: ['marketing'] })
    expect(result).toEqual({ leadId: 'L9' })
    expect(leaks(result, fake.audits)).toEqual([])
  })
})
