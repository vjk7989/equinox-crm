import { createHmac } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Edge cases for the Meta Page-token exchange (metaToken + its callers). Firestore harness mirrors metaAdmin.w14edge.test.ts.
// Meta itself is a local fetch stub: graphFake.inject cannot set an error message, and #190 needs one.
type Data = Record<string, unknown>
type Ref = { path: string }

const fake = vi.hoisted(() => {
  const docs = new Map<string, Data>()
  const writes: Array<{ op: 'set' | 'create'; path: string; data: Data }> = []
  let autoId = 0
  const snapshot = (path: string) => ({ exists: docs.has(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) })
  const db = {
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
  return { docs, writes, db, reset: () => { docs.clear(); writes.length = 0; autoId = 0 } }
})

vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => 'SERVER_TIME' } }))
vi.mock('firebase-functions/params', () => ({ defineSecret: (name: string) => ({ value: () => (name === 'META_APP_SECRET' ? 'app-secret-xyz' : 'SYS-user-SECRET-aaa') }) }))
vi.mock('firebase-functions/v2/https', () => ({
  onCall: (_options: unknown, handler: unknown) => handler,
  onRequest: (_options: unknown, handler: unknown) => handler,
  HttpsError: class extends Error { constructor(readonly code: string, message: string) { super(message) } },
}))
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_options: unknown, handler: unknown) => handler }))
vi.mock('./hr/auth', () => ({ requireActor: async () => ({ email: 'a@x.com', role: 'admin', isAdmin: true, isHr: true }) }))

import { GRAPH_BASE } from './graphClient'
import { backfillForm } from './metaBackfill'
import { runMetaAdmin } from './metaAdmin'
import { syncAdStats } from './metaAds'
import { metaLead } from './metaLead'
import { loadMetaSettings, processLeadgen } from './metaProcess'
import { clearPageTokenCache, needsPageToken, pageToken, withPageToken } from './metaToken'

const SYS = 'SYS-user-SECRET-aaa'
const SYS_ROTATED = 'SYS-user-SECRET-rotated'
const PAGE = 'PAGE-SECRET-bbb'
const PAGE_ID = '555'
const APP_SECRET = 'app-secret-xyz'
const MSG_190 = '(#190) This method must be called with a Page Access Token'

type Call = { path: string; fields: string | null; token: string; method: string }
const meta = {
  pageToken: PAGE as unknown,
  // Page tokens Meta currently rejects with #190.
  revoked: new Set<string>(),
  exchangeStatus: 0,
  exchangeThrows: false,
  echoToken: false,
  delayMs: 0,
}
const calls: Call[] = []
const exchanges = () => calls.filter(call => call.fields === 'access_token')
const isSystem = (token: string) => token.startsWith('SYS')

const reply = (status: number, json: unknown) => new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } })
const needs190 = (token: string) => reply(400, {
  error: { message: meta.echoToken ? `${MSG_190} (access_token=${token}, token ${token})` : MSG_190, type: 'OAuthException', code: 190 },
})
const graphLead = { created_time: '2026-12-16T09:59:00+0000', form_id: 'F1', platform: 'fb', field_data: [{ name: 'full_name', values: ['Asha Rao'] }, { name: 'phone_number', values: ['+919876543210'] }] }

// Meta as the AC describes it: page edges reject a system-user token with #190; insights accept it; /{page}?fields=access_token swaps.
const metaStub = vi.fn(async (input: unknown, init?: { method?: string }) => {
  const url = new URL(String(input))
  const token = url.searchParams.get('access_token') ?? ''
  const path = url.pathname.replace(/^\/v\d+\.\d+/, '')
  const fields = url.searchParams.get('fields')
  calls.push({ path, fields, token, method: init?.method ?? 'GET' })
  if (meta.delayMs) await new Promise(resolve => setTimeout(resolve, meta.delayMs))
  if (/^\/act_[^/]+\/insights$/.test(path)) return isSystem(token) ? reply(200, { data: [] }) : reply(400, { error: { message: 'insights need the system token', code: 200 } })
  if (fields === 'access_token') {
    if (meta.exchangeThrows) throw new TypeError('fetch failed: socket hang up')
    if (meta.exchangeStatus) return reply(meta.exchangeStatus, { error: { message: 'Unsupported get request', code: 100 } })
    return isSystem(token) ? reply(200, { id: path.slice(1), access_token: meta.pageToken }) : reply(400, { error: { message: 'bad token', code: 190 } })
  }
  if (isSystem(token) || meta.revoked.has(token)) return needs190(token)
  if (token === '') return reply(400, { error: { message: 'An access token is required', code: 104 } })
  if (path.endsWith('/leadgen_forms')) return reply(200, { data: [{ id: 'F1', name: 'Form one', status: 'ACTIVE', questions: [{ key: 'full_name', label: 'Name', type: 'FULL_NAME' }] }] })
  if (path.endsWith('/subscribed_apps')) return reply(200, { success: true })
  if (path.endsWith('/leads')) return reply(200, { data: [{ id: 'LG-B1', ...graphLead }] })
  return reply(200, graphLead)
})

const consoleText = () => [console.log, console.warn, console.error, console.info]
  .flatMap(fn => (fn as unknown as { mock: { calls: unknown[][] } }).mock.calls).flat()
  .map(value => (value instanceof Error ? `${value.message} ${value.stack}` : typeof value === 'string' ? value : JSON.stringify(value))).join('\n')
const storedText = () => JSON.stringify([...fake.docs.entries()])
const expectNoToken = (text: string) => {
  for (const secret of [SYS, SYS_ROTATED, PAGE]) expect(text).not.toContain(secret)
}
const settings = () => loadMetaSettings(fake.db as never)
const change = (pageId: string, leadgenId = 'LG-1') => ({ leadgenId, formId: 'F1', pageId, adId: '' })

beforeEach(() => {
  fake.reset()
  clearPageTokenCache()
  calls.length = 0
  Object.assign(meta, { pageToken: PAGE, revoked: new Set<string>(), exchangeStatus: 0, exchangeThrows: false, echoToken: false, delayMs: 0 })
  metaStub.mockClear()
  vi.stubGlobal('fetch', metaStub)
  for (const method of ['log', 'warn', 'error', 'info'] as const) vi.spyOn(console, method).mockImplementation(() => undefined)
  fake.docs.set('integrations/meta', { pageId: PAGE_ID })
  fake.docs.set('shared_documents/access', { doc: { users: [{ name: 'Ravi', email: 'ravi@sterlitee.com', status: 'Active' }] } })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('AC: page edges work with a system-user token Meta rejects with #190', () => {
  it('listForms exchanges once and returns the forms', async () => {
    const result = await runMetaAdmin(fake.db as never, { action: 'listForms' }, SYS)
    expect(result).toMatchObject({ forms: [{ id: 'F1', name: 'Form one', status: 'ACTIVE', questions: [{ key: 'full_name' }] }] })
    expect(calls.map(call => [call.path, call.fields === 'access_token' ? 'exchange' : '', call.token])).toEqual([
      ['/555/leadgen_forms', '', SYS],
      ['/555', 'exchange', SYS],
      ['/555/leadgen_forms', '', PAGE],
    ])
  })

  it('subscribePage posts subscribed_apps with the Page token', async () => {
    expect(await runMetaAdmin(fake.db as never, { action: 'subscribePage' }, SYS)).toEqual({ subscribed: true })
    const posts = calls.filter(call => call.path === '/555/subscribed_apps')
    expect(posts.map(call => [call.method, call.token])).toEqual([['POST', SYS], ['POST', PAGE]])
    expect(exchanges()).toHaveLength(1)
  })

  it('backfill (dry run) reads /{form}/leads with the Page token', async () => {
    const result = await backfillForm(fake.db as never, await settings(), { formId: '9001', sinceSeconds: 1, token: SYS, dryRun: true, pageId: PAGE_ID, base: GRAPH_BASE })
    expect(result).toMatchObject({ seen: 1 })
    expect(calls.filter(call => call.path === '/9001/leads').map(call => call.token)).toEqual([SYS, PAGE])
  })

  it('backfill through runMetaAdmin (real run) creates the lead and reuses the cached Page token', async () => {
    const result = await runMetaAdmin(fake.db as never, { action: 'backfill', formId: '9001', since: '2026-01-01', dryRun: false }, SYS)
    expect(result).toMatchObject({ seen: 1, created: 1, failed: 0 })
    expect(exchanges()).toHaveLength(1)
  })

  it('processLeadgen fetches the lead with the Page token and creates it', async () => {
    expect(await processLeadgen(fake.db as never, await settings(), change(PAGE_ID), SYS)).toBe('created')
    expect(calls.filter(call => call.path === '/LG-1').map(call => call.token)).toEqual([SYS, PAGE])
    expect(fake.docs.get('meta_leads/LG-1')).toMatchObject({ status: 'created' })
  })

  it('a second processLeadgen starts from the cached Page token (no second #190, no second exchange)', async () => {
    await processLeadgen(fake.db as never, await settings(), change(PAGE_ID, 'LG-1'), SYS)
    calls.length = 0
    // Same phone as LG-1, so the ingest outcome is a repeat enquiry.
    expect(await processLeadgen(fake.db as never, await settings(), change(PAGE_ID, 'LG-2'), SYS)).toBe('duplicate')
    expect(calls.map(call => call.token)).toEqual([PAGE])
  })

  it('metaLead webhook fills a missing page_id from integrations/meta.pageId and exchanges', async () => {
    const body = { object: 'page', entry: [{ changes: [{ field: 'leadgen', value: { leadgen_id: 'LG-W1', form_id: 'F1' } }] }] }
    const raw = JSON.stringify(body)
    const signature = 'sha256=' + createHmac('sha256', APP_SECRET).update(raw).digest('hex')
    const response = { statusCode: 0, body: undefined as unknown }
    const res = {
      status: (code: number) => { response.statusCode = code; return res },
      json: (payload: unknown) => { response.body = payload; return res },
      type: () => res,
      send: (payload: unknown) => { response.body = payload; return res },
    }
    await (metaLead as unknown as (req: unknown, res: unknown) => Promise<void>)({ method: 'POST', body, rawBody: Buffer.from(raw), get: (name: string) => (name.toLowerCase() === 'x-hub-signature-256' ? signature : undefined) }, res)
    expect(response.statusCode).toBe(200)
    expect(exchanges().map(call => call.path)).toEqual(['/555'])
    expect(fake.docs.get('meta_leads/LG-W1')).toMatchObject({ status: 'created' })
  })
})

describe('AC: ad insights still use the system token', () => {
  it('syncAdStats sends the system token and never exchanges, even with a Page token cached', async () => {
    await pageToken(SYS, PAGE_ID, GRAPH_BASE)
    calls.length = 0
    expect(await syncAdStats(fake.db as never, SYS, 'act_42', new Date('2026-12-16T10:00:00Z'))).toEqual({ fetched: 0, written: 0 })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ path: '/act_42/insights', token: SYS })
  })
})

describe('AC: no token in logs or errors', () => {
  it('a #190 that echoes the token is scrubbed in the listForms error when the exchange is unavailable', async () => {
    meta.echoToken = true
    meta.exchangeStatus = 400
    const error = await runMetaAdmin(fake.db as never, { action: 'listForms' }, SYS).catch((caught: Error) => caught)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toContain('access token has expired')
    expectNoToken((error as Error).message)
    expectNoToken(consoleText())
  })

  it('a #190 on the retry that echoes the Page token is scrubbed in the error', async () => {
    meta.echoToken = true
    meta.revoked.add(PAGE)
    const error = await runMetaAdmin(fake.db as never, { action: 'subscribePage' }, SYS).catch((caught: Error) => caught)
    expect((error as Error).message).toContain('access token has expired')
    expectNoToken((error as Error).message)
  })

  it('processLeadgen stores and logs a scrubbed error when the Page token is also rejected', async () => {
    meta.echoToken = true
    meta.revoked.add(PAGE)
    expect(await processLeadgen(fake.db as never, await settings(), change(PAGE_ID), SYS)).toBe('fetch_failed')
    expect(fake.docs.get('meta_leads/LG-1')).toMatchObject({ status: 'fetch_failed' })
    expectNoToken(storedText())
    expectNoToken(consoleText())
  })

  it('a successful exchange logs nothing that contains either token', async () => {
    await runMetaAdmin(fake.db as never, { action: 'listForms' }, SYS)
    await processLeadgen(fake.db as never, await settings(), change(PAGE_ID), SYS)
    expectNoToken(consoleText())
    expectNoToken(storedText())
  })
})

describe('AC: a bad pageId makes no request', () => {
  it.each(['', 'abc', '../me', '555/leadgen_forms', ' 555', '1'.repeat(31), '-1', '5.5', 'C:\\pages\\555'])('pageToken(%j) returns the system token without a request', async pageId => {
    expect(await pageToken(SYS, pageId, GRAPH_BASE)).toBe(SYS)
    expect(calls).toHaveLength(0)
  })

  it('the 30-digit boundary is accepted, 31 is not', async () => {
    await pageToken(SYS, '1'.repeat(30), GRAPH_BASE)
    expect(exchanges()).toHaveLength(1)
    await pageToken(SYS, '1'.repeat(31), GRAPH_BASE)
    expect(exchanges()).toHaveLength(1)
  })

  it('withPageToken with a bad pageId rethrows the #190 without exchanging', async () => {
    const run = vi.fn(async () => { throw new Error(MSG_190) })
    await expect(withPageToken(SYS, '../me', GRAPH_BASE, run)).rejects.toThrow(MSG_190)
    expect(run).toHaveBeenCalledTimes(1)
    expect(calls).toHaveLength(0)
  })

  it.each(['listForms', 'subscribePage'])('%s with a non-numeric integrations pageId sends nothing to Meta', async action => {
    fake.docs.set('integrations/meta', { pageId: '../me' })
    await expect(runMetaAdmin(fake.db as never, { action }, SYS)).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(calls).toHaveLength(0)
  })

  it('backfill with no integrations pageId sends nothing to Meta', async () => {
    fake.docs.delete('integrations/meta')
    await expect(runMetaAdmin(fake.db as never, { action: 'backfill', formId: '9001', since: '2026-01-01' }, SYS)).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(calls).toHaveLength(0)
  })
})

describe('probe: exchange failure, retry loops, cache', () => {
  it.each([
    ['HTTP 400', () => { meta.exchangeStatus = 400 }],
    ['HTTP 500', () => { meta.exchangeStatus = 500 }],
    ['network error', () => { meta.exchangeThrows = true }],
  ])('an exchange that fails (%s) after #190 surfaces the original #190', async (_label, breakExchange) => {
    breakExchange()
    const run = vi.fn(async (token: string) => { if (isSystem(token)) throw new Error(MSG_190); return token })
    await expect(withPageToken(SYS, PAGE_ID, GRAPH_BASE, run)).rejects.toThrow(MSG_190)
    expect(run).toHaveBeenCalledTimes(1)
    expect(exchanges()).toHaveLength(1)
  })

  it('the original error object is rethrown, not a wrapped one', async () => {
    meta.exchangeStatus = 400
    const original = new Error(MSG_190)
    await expect(withPageToken(SYS, PAGE_ID, GRAPH_BASE, async () => { throw original })).rejects.toBe(original)
  })

  it('a retry that still gets #190 stops after one exchange and two runs', async () => {
    meta.revoked.add(PAGE)
    const run = vi.fn(async (token: string) => { if (isSystem(token) || meta.revoked.has(token)) throw new Error(MSG_190); return token })
    await expect(withPageToken(SYS, PAGE_ID, GRAPH_BASE, run)).rejects.toThrow(MSG_190)
    expect(run.mock.calls.map(call => call[0])).toEqual([SYS, PAGE])
    expect(exchanges()).toHaveLength(1)
  })

  it('listForms end to end: retry still #190 surfaces as HttpsError failed-precondition, one exchange', async () => {
    meta.revoked.add(PAGE)
    await expect(runMetaAdmin(fake.db as never, { action: 'listForms' }, SYS)).rejects.toMatchObject({ code: 'failed-precondition', message: expect.stringContaining('access token has expired') })
    expect(exchanges()).toHaveLength(1)
    expect(calls.filter(call => call.path === '/555/leadgen_forms')).toHaveLength(2)
  })

  it('other errors are rethrown untouched with no exchange (including a non-Error throw mentioning Page Access Token)', async () => {
    await expect(withPageToken(SYS, PAGE_ID, GRAPH_BASE, async () => { throw new Error('(#100) Unsupported get request') })).rejects.toThrow('#100')
    await expect(withPageToken(SYS, PAGE_ID, GRAPH_BASE, async () => { throw MSG_190 })).rejects.toBe(MSG_190)
    expect(needsPageToken(MSG_190)).toBe(false)
    expect(needsPageToken(null)).toBe(false)
    expect(needsPageToken(new Error('must be called with a page access token'))).toBe(true)
    expect(calls).toHaveLength(0)
  })

  // Observed: the revoked cached token is tried, pageToken() returns the same cached token, it is tried again, and the call fails.
  // Every call for the rest of the 50-minute TTL repeats that without ever re-exchanging. Remove .fails once the cache entry is dropped on #190.
  it('a revoked cached Page token is re-exchanged on #190 instead of staying stuck for 50 minutes', async () => {
    await pageToken(SYS, PAGE_ID, GRAPH_BASE)
    meta.revoked.add(PAGE)
    meta.pageToken = 'PAGE-SECRET-new'
    const run = async (token: string) => { if (isSystem(token) || meta.revoked.has(token)) throw new Error(MSG_190); return token }
    expect(await withPageToken(SYS, PAGE_ID, GRAPH_BASE, run)).toBe('PAGE-SECRET-new')
  })

  it('recovers from a revoked cached token: one fresh exchange, the new token is cached for later calls', async () => {
    await pageToken(SYS, PAGE_ID, GRAPH_BASE)
    meta.revoked.add(PAGE)
    meta.pageToken = 'PAGE-SECRET-new'
    const run = vi.fn(async (token: string) => { if (isSystem(token) || meta.revoked.has(token)) throw new Error(MSG_190); return token })
    await expect(withPageToken(SYS, PAGE_ID, GRAPH_BASE, run)).resolves.toBe('PAGE-SECRET-new')
    await expect(withPageToken(SYS, PAGE_ID, GRAPH_BASE, run)).resolves.toBe('PAGE-SECRET-new')
    expect(run.mock.calls.map(call => call[0])).toEqual([PAGE, 'PAGE-SECRET-new', 'PAGE-SECRET-new'])
    expect(exchanges()).toHaveLength(2)
  })

  it('the cache entry expires: after 50 min withPageToken starts from the system token again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    await pageToken(SYS, PAGE_ID, GRAPH_BASE)
    vi.setSystemTime(Date.now() + 49 * 60_000)
    const first = vi.fn(async (token: string) => token)
    await withPageToken(SYS, PAGE_ID, GRAPH_BASE, first)
    expect(first).toHaveBeenCalledWith(PAGE)
    vi.setSystemTime(Date.now() + 2 * 60_000)
    const second = vi.fn(async (token: string) => token)
    await withPageToken(SYS, PAGE_ID, GRAPH_BASE, second)
    expect(second).toHaveBeenCalledWith(SYS)
  })

  it('two pageIds do not share a cache entry', async () => {
    await pageToken(SYS, '555', GRAPH_BASE)
    await pageToken(SYS, '777', GRAPH_BASE)
    expect(exchanges().map(call => call.path)).toEqual(['/555', '/777'])
    const run = vi.fn(async (token: string) => token)
    clearPageTokenCache()
    await pageToken(SYS, '555', GRAPH_BASE)
    await withPageToken(SYS, '777', GRAPH_BASE, run)
    expect(run).toHaveBeenCalledWith(SYS)
  })

  it('a rotated system token does not reuse the old cache entry', async () => {
    await pageToken(SYS, PAGE_ID, GRAPH_BASE)
    meta.pageToken = 'PAGE-SECRET-rotated'
    expect(await pageToken(SYS_ROTATED, PAGE_ID, GRAPH_BASE)).toBe('PAGE-SECRET-rotated')
    expect(exchanges().map(call => call.token)).toEqual([SYS, SYS_ROTATED])
    const run = vi.fn(async (token: string) => token)
    await withPageToken('SYS-never-seen', PAGE_ID, GRAPH_BASE, run)
    expect(run).toHaveBeenCalledWith('SYS-never-seen')
  })

  it.each([
    ['empty string', ''],
    ['number', 12345],
    ['null', null],
    ['object', { token: PAGE }],
    ['array', [PAGE]],
    ['boolean', true],
  ])('access_token as %s falls back to the system token, is not cached, and withPageToken rethrows the #190', async (_label, value) => {
    meta.pageToken = value
    expect(await pageToken(SYS, PAGE_ID, GRAPH_BASE)).toBe(SYS)
    expect(await pageToken(SYS, PAGE_ID, GRAPH_BASE)).toBe(SYS)
    expect(exchanges()).toHaveLength(2)
    const run = vi.fn(async (token: string) => { if (isSystem(token)) throw new Error(MSG_190); return token })
    await expect(withPageToken(SYS, PAGE_ID, GRAPH_BASE, run)).rejects.toThrow(MSG_190)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('an access_token equal to the system token (already a Page token) rethrows instead of retrying the same token', async () => {
    meta.pageToken = SYS
    const run = vi.fn(async () => { throw new Error(MSG_190) })
    await expect(withPageToken(SYS, PAGE_ID, GRAPH_BASE, run)).rejects.toThrow(MSG_190)
    expect(run).toHaveBeenCalledTimes(1)
  })

  // Observed: there is no in-flight dedupe, so each concurrent caller on an empty cache does its own exchange.
  it('concurrent calls on an empty cache: each caller exchanges (no in-flight dedupe), all succeed', async () => {
    meta.delayMs = 20
    const run = async (token: string) => { if (isSystem(token)) throw new Error(MSG_190); return token }
    const results = await Promise.all(Array.from({ length: 5 }, () => withPageToken(SYS, PAGE_ID, GRAPH_BASE, run)))
    expect(results).toEqual(Array(5).fill(PAGE))
    expect(exchanges()).toHaveLength(5)
  })
})

describe('probe: processLeadgen without a pageId', () => {
  it('no change.pageId and no integrations pageId: one fetch with the system token, no exchange, fetch_failed on #190', async () => {
    fake.docs.delete('integrations/meta')
    expect(await processLeadgen(fake.db as never, await settings(), change(''), SYS)).toBe('fetch_failed')
    expect(calls.map(call => [call.path, call.token])).toEqual([['/LG-1', SYS]])
    expect(fake.docs.get('meta_leads/LG-1')).toMatchObject({ status: 'fetch_failed', error: expect.stringContaining('Page Access Token') })
    expectNoToken(storedText())
  })

  it('no pageId but a plain Page token as the stored token: the lead is created with no exchange', async () => {
    expect(await processLeadgen(fake.db as never, await settings(), change(''), PAGE)).toBe('created')
    expect(calls.map(call => call.token)).toEqual([PAGE])
  })

  it('metaLead webhook with no page_id, no entry.id and no integrations pageId does not exchange', async () => {
    fake.docs.set('integrations/meta', {})
    const body = { object: 'page', entry: [{ changes: [{ field: 'leadgen', value: { leadgen_id: 'LG-W2', form_id: 'F1' } }] }] }
    const raw = JSON.stringify(body)
    const signature = 'sha256=' + createHmac('sha256', APP_SECRET).update(raw).digest('hex')
    const res = { status: () => res, json: () => res, type: () => res, send: () => res }
    await (metaLead as unknown as (req: unknown, res: unknown) => Promise<void>)({ method: 'POST', body, rawBody: Buffer.from(raw), get: (name: string) => (name.toLowerCase() === 'x-hub-signature-256' ? signature : undefined) }, res)
    expect(exchanges()).toHaveLength(0)
    expect(calls.map(call => call.token)).toEqual([SYS])
    expect(fake.docs.get('meta_leads/LG-W2')).toMatchObject({ status: 'fetch_failed' })
  })
})
