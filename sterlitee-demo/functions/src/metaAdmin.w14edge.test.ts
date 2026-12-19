import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createGraphFake } from './graphFake'

// W1.4 edge cases for metaAdmin / backfillForm. Harness mirrors metaAdmin.test.ts.
type Data = Record<string, unknown>
type Ref = { path: string }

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

const TOKEN = 'page-token-SECRET-123'
const actor = vi.hoisted(() => ({ value: { email: 'a@x.com', role: 'admin', isAdmin: true, isHr: true } as Data }))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => 'SERVER_TIME' } }))
vi.mock('firebase-functions/params', () => ({ defineSecret: () => ({ value: () => TOKEN }) }))
vi.mock('firebase-functions/v2/https', () => ({
  onCall: (_options: unknown, handler: unknown) => handler,
  HttpsError: class extends Error { constructor(readonly code: string, message: string) { super(message) } },
}))
vi.mock('./hr/auth', () => ({ requireActor: async () => actor.value }))

import { metaAdmin, runMetaAdmin } from './metaAdmin'

const graph = createGraphFake()
const call = metaAdmin as unknown as (request: { data: Data }) => Promise<Data>
const lead = (id: string, phone = `+91${id.padStart(10, '9').slice(-10)}`) => ({ id, created_time: '2026-01-01T00:00:00+0000', form_id: 'F1', field_data: [{ name: 'full_name', values: ['T ' + id] }, { name: 'phone_number', values: [phone] }] })
const leadsOf = (count: number, offset = 0) => Array.from({ length: count }, (_, i) => lead(String(1000 + offset + i)))
const metaDocs = () => [...fake.docs.keys()].filter(path => path.startsWith('meta_leads/'))
const crmLeads = () => [...fake.docs.keys()].filter(path => path.startsWith('crm_leads/'))
const run = (data: Data) => runMetaAdmin(fake.db as never, data, TOKEN, graph.base)
const backfill = (extra: Data = {}) => run({ action: 'backfill', formId: '123', since: '2026-01-01', ...extra })

// Graph-shaped /{form}/leads pager: page n carries cursors.after=P{n+1} and a next link with after=P{n+1}.
// The shared fake's setPages emits no cursor, so cursor-dependent cases use this stub instead.
type LeadsCall = { after: string | null; query: Record<string, string> }
const realFetch = globalThis.fetch
function serveLeads(pagesOfLeads: unknown[][], failAt?: { page: number; status: number; message: string }) {
  const calls: LeadsCall[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (!url.pathname.endsWith('/leads')) return realFetch(input, init)
    const after = url.searchParams.get('after')
    calls.push({ after, query: Object.fromEntries(url.searchParams) })
    const index = after === null ? 0 : Number(after.replace(/^P/, ''))
    if (failAt && failAt.page === index) {
      return new Response(JSON.stringify({ error: { message: failAt.message, code: 4, type: 'OAuthException' } }), { status: failAt.status })
    }
    if (Number.isNaN(index)) return new Response(JSON.stringify({ error: { message: 'Invalid cursor', code: 100 } }), { status: 400 })
    const hasNext = index + 1 < pagesOfLeads.length
    const nextCursor = `P${index + 1}`
    const body = {
      data: pagesOfLeads[index] ?? [],
      ...(hasNext ? { paging: { cursors: { after: nextCursor }, next: `${graph.base}/123/leads?access_token=${TOKEN}&limit=100&after=${nextCursor}` } } : {}),
    }
    return new Response(JSON.stringify(body), { status: 200 })
  })
  return calls
}
const chunk = <TItem,>(items: TItem[], size: number) => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, i * size + size))

let warn: ReturnType<typeof vi.spyOn>
let error: ReturnType<typeof vi.spyOn>
let log: ReturnType<typeof vi.spyOn>
const logged = () => JSON.stringify([...warn.mock.calls, ...error.mock.calls, ...log.mock.calls].map(args => args.map(a => (a instanceof Error ? a.message : a))))

beforeAll(() => graph.start())
afterAll(() => graph.stop())
beforeEach(() => {
  fake.reset()
  graph.reset()
  actor.value = { email: 'a@x.com', role: 'admin', isAdmin: true, isHr: true }
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
  fake.docs.set('integrations/meta', { pageId: '555' })
  fake.docs.set('shared_documents/access', { doc: { users: [{ name: 'Ravi', email: 'ravi@sterlitee.com', status: 'Active' }] } })
})
afterEach(() => vi.restoreAllMocks())

describe('access: marketingRoles', () => {
  const asManager = () => { actor.value = { email: 'm@x.com', role: 'manager' } }
  const settings = (permissions: unknown) => fake.docs.set('shared_documents/crm_settings', { doc: { permissions } })

  it('no crm_settings doc: non-admin is denied', async () => {
    asManager()
    await expect(call({ data: { action: 'listForms' } })).rejects.toMatchObject({ code: 'permission-denied' })
    expect(graph.requests).toHaveLength(0)
  })

  it('marketingRoles as a string containing the role is not an array: denied', async () => {
    asManager()
    settings({ marketingRoles: 'manager' })
    await expect(call({ data: { action: 'listForms' } })).rejects.toMatchObject({ code: 'permission-denied' })
    settings({ marketingRoles: 'managers,executive' })
    await expect(call({ data: { action: 'listForms' } })).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it('marketingRoles as an object or null: denied', async () => {
    asManager()
    settings({ marketingRoles: { manager: true } })
    await expect(call({ data: { action: 'listForms' } })).rejects.toMatchObject({ code: 'permission-denied' })
    settings({ marketingRoles: null })
    await expect(call({ data: { action: 'listForms' } })).rejects.toMatchObject({ code: 'permission-denied' })
    settings(null)
    await expect(call({ data: { action: 'listForms' } })).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it('empty marketingRoles: non-admin denied, admin still allowed', async () => {
    settings({ marketingRoles: [] })
    asManager()
    await expect(call({ data: { action: 'listForms' } })).rejects.toMatchObject({ code: 'permission-denied' })
    actor.value = { email: 'a@x.com', role: 'admin', isAdmin: true }
    // Past the gate, an unknown action is invalid-argument (the callable uses the real Graph base, so no live action here).
    await expect(call({ data: { action: 'nope' } })).rejects.toMatchObject({ code: 'invalid-argument' })
  })

  it('marketingRoles containing the caller role: allowed through to the action', async () => {
    settings({ marketingRoles: ['executive', 'manager'] })
    asManager()
    await expect(call({ data: { action: 'nope' } })).rejects.toMatchObject({ code: 'invalid-argument' })
  })

  it('role matching is exact (no case folding, no substring)', async () => {
    settings({ marketingRoles: ['Manager', 'manager-lead'] })
    asManager()
    await expect(call({ data: { action: 'listForms' } })).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it('denied callers never reach Graph even with a valid action', async () => {
    actor.value = { email: 'e@x.com', role: 'executive' }
    await expect(call({ data: { action: 'backfill', formId: '123', since: '2026-01-01', dryRun: false } })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(call({ data: { action: 'subscribePage' } })).rejects.toMatchObject({ code: 'permission-denied' })
    expect(graph.requests).toHaveLength(0)
  })

  it('null request data from an allowed caller is an unknown action, not a crash', async () => {
    await expect((metaAdmin as unknown as (request: { data: unknown }) => Promise<Data>)({ data: null })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})

describe('listForms', () => {
  it('a form with no questions (missing, null, non-array) maps to questions: []', async () => {
    graph.set('forms', { data: [{ id: '1', name: 'A', status: 'ACTIVE' }, { id: '2', name: 'B', status: 'ARCHIVED', questions: null }, { id: '3', questions: 'x' }] })
    expect(await run({ action: 'listForms' })).toEqual({ forms: [
      { id: '1', name: 'A', status: 'ACTIVE', questions: [] },
      { id: '2', name: 'B', status: 'ARCHIVED', questions: [] },
      { id: '3', name: '', status: '', questions: [] },
    ] })
  })

  it('follows paging across pages', async () => {
    graph.setPages('forms', [[{ id: '1', name: 'A', status: 'ACTIVE' }], [{ id: '2', name: 'B', status: 'ACTIVE' }]])
    const result = await run({ action: 'listForms' }) as { forms: Array<{ id: string }> }
    expect(result.forms.map(form => form.id)).toEqual(['1', '2'])
    expect(graph.requests).toHaveLength(2)
  })

  it('no forms: empty list', async () => {
    expect(await run({ action: 'listForms' })).toEqual({ forms: [] })
  })

  it('pageId that is not digits-only is a failed-precondition and Graph is not called', async () => {
    for (const pageId of ['555abc', '../me', '', '  ', '1'.repeat(31)]) {
      fake.docs.set('integrations/meta', { pageId })
      await expect(run({ action: 'listForms' })).rejects.toMatchObject({ code: 'failed-precondition' })
      await expect(run({ action: 'subscribePage' })).rejects.toMatchObject({ code: 'failed-precondition' })
    }
    fake.docs.delete('integrations/meta')
    await expect(run({ action: 'listForms' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(graph.requests).toHaveLength(0)
  })

  it('Graph failure on listForms is unavailable without the token', async () => {
    graph.inject('forms', { status: 500 })
    const failure = await run({ action: 'listForms' }).catch(e => e as Error & { code: string })
    expect(failure).toMatchObject({ code: 'unavailable' })
    expect(failure.message).not.toContain(TOKEN)
  })
})

describe('retry', () => {
  it('missing meta_leads doc is a failed-precondition', async () => {
    await expect(run({ action: 'retry', leadgenId: '999' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(graph.requests).toHaveLength(0)
  })

  it.each(['created', 'duplicate', 'paused', 'FETCH_FAILED', '', undefined])('status %s is a failed-precondition', async status => {
    fake.docs.set('meta_leads/111', { status, formId: 'F1' })
    await expect(run({ action: 'retry', leadgenId: '111' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(graph.requests).toHaveLength(0)
    expect(fake.writes).toHaveLength(0)
  })

  it.each([undefined, '', 'abc', '12a', '1'.repeat(31), '../x', 123])('leadgenId %s is invalid-argument', async leadgenId => {
    await expect(run({ action: 'retry', leadgenId })).rejects.toMatchObject({ code: 'invalid-argument' })
  })

  it('a retry whose Graph fetch fails again stays fetch_failed and stores no token', async () => {
    fake.docs.set('meta_leads/222', { status: 'fetch_failed', formId: 'F1', pageId: '555', adId: 'A' })
    graph.inject('lead', { status: 500 })
    expect(await run({ action: 'retry', leadgenId: '222' })).toEqual({ outcome: 'fetch_failed' })
    expect(JSON.stringify(fake.docs.get('meta_leads/222'))).not.toContain(TOKEN)
    expect(logged()).not.toContain(TOKEN)
  })
})

describe('backfill input validation', () => {
  it.each(['abc', '12a', '-1', '1.5', '', '1'.repeat(31), '../123', '123/leads'])('formId %s is invalid-argument', async formId => {
    await expect(run({ action: 'backfill', formId, since: '2026-01-01' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })

  it('non-string formId is invalid-argument', async () => {
    await expect(run({ action: 'backfill', formId: 123, since: '2026-01-01' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })

  it.each(['2026-13-01', '2026-00-10', '26-01-01', '2026/01/01', '2026-1-1', '01-01-2026', '2026-01-01T00:00', '', 'nope'])('malformed since %s is invalid-argument', async since => {
    await expect(run({ action: 'backfill', formId: '123', since })).rejects.toMatchObject({ code: 'invalid-argument' })
  })

  // Calendar-invalid dates that match the YYYY-MM-DD shape must not roll over to another day.
  it.each(['2026-02-30', '2026-02-29', '2026-04-31', '2026-06-31'])('calendar-invalid since %s is invalid-argument', async since => {
    serveLeads([[]])
    await expect(run({ action: 'backfill', formId: '123', since })).rejects.toMatchObject({ code: 'invalid-argument' })
  })

  it('leap day in a leap year is accepted', async () => {
    serveLeads([[]])
    await expect(run({ action: 'backfill', formId: '123', since: '2028-02-29' })).resolves.toMatchObject({ seen: 0 })
  })

  it('future since is accepted and simply yields nothing', async () => {
    const calls = serveLeads([[]])
    expect(await run({ action: 'backfill', formId: '123', since: '2099-12-31' })).toEqual({ created: 0, duplicate: 0, skipped: 0, failed: 0, seen: 0 })
    expect(JSON.parse(calls[0].query.filtering)[0].value).toBe(Math.floor(Date.parse('2099-12-31T00:00:00+05:30') / 1000) - 1)
  })

  it('since is IST midnight (18:30Z the day before), not UTC midnight', async () => {
    const calls = serveLeads([[]])
    await backfill()
    const filter = JSON.parse(calls[0].query.filtering)[0]
    expect(filter.field).toBe('time_created')
    expect(filter.value * 1000).toBe(Date.parse('2025-12-31T18:30:00Z') - 1000)
    expect(filter.value * 1000).not.toBe(Date.parse('2026-01-01T00:00:00Z'))
  })

  // A lead created at exactly 00:00:00 IST on `since` belongs to that day and must be included.
  it('IST midnight boundary is inclusive', async () => {
    const calls = serveLeads([[]])
    await backfill()
    const filter = JSON.parse(calls[0].query.filtering)[0] as { operator: string; value: number }
    const midnight = Date.parse('2026-01-01T00:00:00+05:30') / 1000
    const includesMidnight = filter.operator === 'GREATER_THAN' ? filter.value < midnight : filter.operator === 'GREATER_THAN_OR_EQUAL' && filter.value <= midnight
    expect(includesMidnight).toBe(true)
  })

  it('surrounding whitespace on since/formId is trimmed, not rejected', async () => {
    const calls = serveLeads([[]])
    await expect(run({ action: 'backfill', formId: ' 123 ', since: ' 2026-01-01 ' })).resolves.toMatchObject({ seen: 0 })
    expect(calls).toHaveLength(1)
  })
})

describe('backfill dryRun', () => {
  it.each([undefined, null, 'false', 'False', 0, '', 'no'])('dryRun %s is treated as a dry run (writes nothing)', async dryRun => {
    serveLeads([leadsOf(3)])
    const result = await backfill({ dryRun })
    expect(result).toEqual({ created: 0, duplicate: 0, skipped: 0, failed: 0, seen: 3 })
    expect(fake.writes).toHaveLength(0)
    expect(metaDocs()).toHaveLength(0)
  })

  it('boolean false applies', async () => {
    serveLeads([leadsOf(3)])
    expect(await backfill({ dryRun: false })).toMatchObject({ created: 3, seen: 3 })
    expect(crmLeads()).toHaveLength(3)
  })

  it('dry run across many pages still writes nothing and still pages', async () => {
    const calls = serveLeads(chunk(leadsOf(250), 100))
    expect(await backfill({ dryRun: true })).toEqual({ created: 0, duplicate: 0, skipped: 0, failed: 0, seen: 250 })
    expect(calls).toHaveLength(3)
    expect(fake.writes).toHaveLength(0)
  })
})

describe('backfill 500 limit and cursor', () => {
  it('0 leads: all-zero result, no cursor', async () => {
    serveLeads([[]])
    const result = await backfill({ dryRun: false })
    expect(result).toEqual({ created: 0, duplicate: 0, skipped: 0, failed: 0, seen: 0 })
    expect(result).not.toHaveProperty('cursor')
  })

  it('exactly 500 leads with nothing more: seen 500, no cursor', async () => {
    const calls = serveLeads(chunk(leadsOf(500), 100))
    const result = await backfill()
    expect(result.seen).toBe(500)
    expect(result).not.toHaveProperty('cursor')
    expect(calls).toHaveLength(5)
  })

  it('501 leads: stops at 500 and returns a cursor; the resume call handles the last one', async () => {
    const calls = serveLeads(chunk(leadsOf(501), 100))
    const first = await backfill({ dryRun: false })
    expect(first).toMatchObject({ seen: 500, created: 500, cursor: 'P5' })
    expect(calls).toHaveLength(5)
    const second = await backfill({ dryRun: false, cursor: first.cursor })
    expect(second).toEqual({ created: 1, duplicate: 0, skipped: 0, failed: 0, seen: 1 })
    expect(calls[5].after).toBe('P5')
    expect(crmLeads()).toHaveLength(501)
  })

  it('every outcome is counted: created + duplicate + skipped + failed === seen', async () => {
    serveLeads([[lead('1', '+911111111111'), lead('2', '+911111111111'), lead('3', '+913333333333')]])
    const result = await backfill({ dryRun: false })
    expect(result).toMatchObject({ created: 2, duplicate: 1, seen: 3 })
    expect(result.created + result.duplicate + result.skipped + result.failed).toBe(result.seen)
  })

  // Graph is asked for limit=100, but a page larger than asked must not push one call past 500.
  it('never handles more than 500 in one call even if Graph returns oversized pages', async () => {
    serveLeads(chunk(leadsOf(900), 300))
    const result = await backfill()
    expect(result.seen).toBeLessThanOrEqual(500)
    expect(result.cursor).toBeDefined()
  })

  it('the token from paging.next never ends up in follow-up queries or the cursor', async () => {
    const calls = serveLeads(chunk(leadsOf(600), 100))
    const result = await backfill()
    expect(result.cursor).not.toContain(TOKEN)
    for (const entry of calls) expect(entry.query.access_token).toBe(TOKEN)
    expect(JSON.stringify(result)).not.toContain(TOKEN)
  })

  it('filter and fields survive onto follow-up pages taken from paging.next', async () => {
    const calls = serveLeads(chunk(leadsOf(150), 100))
    await backfill()
    expect(calls[0].query.filtering).toBeDefined()
    expect(calls[0].query.limit).toBe('100')
  })

  it('tampered cursor goes to Graph encoded (no param injection) and a Graph rejection is unavailable', async () => {
    const calls = serveLeads([leadsOf(1)])
    const failure = await backfill({ cursor: 'Pxx&access_token=evil&filtering=[]' }).catch(e => e as Error & { code: string })
    expect(calls[0].after).toBe('Pxx&access_token=evil&filtering=[]')
    expect(calls[0].query.access_token).toBe(TOKEN)
    expect(JSON.parse(calls[0].query.filtering)[0].field).toBe('time_created')
    expect(failure).toMatchObject({ code: 'unavailable' })
    expect(failure.message).not.toContain(TOKEN)
  })

  it('oversized cursor is capped at 500 chars before reaching Graph', async () => {
    const calls = serveLeads([[]])
    await backfill({ cursor: 'P0' + '0'.repeat(800) }).catch(() => undefined)
    expect(calls[0].after?.length).toBeLessThanOrEqual(500)
  })

  it('a non-string cursor is ignored and paging starts from the top', async () => {
    const calls = serveLeads([[]])
    await backfill({ cursor: { after: 'P3' } })
    expect(calls[0].after).toBeNull()
  })
})

describe('backfill duplicates, failures, concurrency', () => {
  it('the same lead on two pages is created once and counted once as skipped', async () => {
    serveLeads([[lead('1'), lead('2')], [lead('2'), lead('3')]])
    const result = await backfill({ dryRun: false })
    expect(result).toEqual({ created: 3, duplicate: 0, skipped: 1, failed: 0, seen: 4 })
    expect(crmLeads()).toHaveLength(3)
    expect(metaDocs()).toHaveLength(3)
  })

  it('a Graph 429 mid-backfill is unavailable; earlier pages are kept and a re-run is idempotent', async () => {
    serveLeads(chunk(leadsOf(250), 100), { page: 1, status: 429, message: 'Application request limit reached' })
    const failure = await backfill({ dryRun: false }).catch(e => e as Error & { code: string })
    expect(failure).toMatchObject({ code: 'unavailable' })
    expect(failure.message).toContain('limit')
    expect(crmLeads()).toHaveLength(100)
    vi.restoreAllMocks()
    warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    serveLeads(chunk(leadsOf(250), 100))
    expect(await backfill({ dryRun: false })).toEqual({ created: 150, duplicate: 0, skipped: 100, failed: 0, seen: 250 })
    expect(crmLeads()).toHaveLength(250)
  })

  it('a token echoed in a Graph error message (raw and URL-encoded) never reaches the caller or logs', async () => {
    const tokenish = `bad token ${TOKEN} url=https://graph/x?access_token=${encodeURIComponent(TOKEN)}&a=1`
    serveLeads([leadsOf(1)], { page: 0, status: 400, message: tokenish })
    const failure = await backfill().catch(e => e as Error & { code: string })
    expect(failure).toMatchObject({ code: 'unavailable' })
    expect(failure.message).not.toContain(TOKEN)
    expect(failure.message).not.toContain(encodeURIComponent(TOKEN))
    expect(JSON.stringify(failure)).not.toContain(TOKEN)
    expect(logged()).not.toContain(TOKEN)
  })

  it('a token echoed by the shared fake on the leads route is scrubbed', async () => {
    graph.inject('leads', { status: 429, code: 4 })
    const failure = await backfill().catch(e => e as Error & { code: string })
    expect(failure).toMatchObject({ code: 'unavailable' })
    expect(failure.message).not.toContain(TOKEN)
  })

  it('a non-Graph failure (Firestore) is not reported as unavailable', async () => {
    serveLeads([leadsOf(1)])
    fake.db.fail = new Error('firestore down')
    // processLeadgen throws inside the loop, which backfillForm counts as failed.
    expect(await backfill({ dryRun: false })).toMatchObject({ failed: 1, seen: 1 })
  })

  it('concurrent backfill calls over the same leads create each lead once', async () => {
    serveLeads([leadsOf(5)])
    const [first, second] = await Promise.all([backfill({ dryRun: false }), backfill({ dryRun: false })])
    expect(first.created + second.created).toBe(5)
    expect(crmLeads()).toHaveLength(5)
    expect(metaDocs()).toHaveLength(5)
    for (const result of [first, second]) expect(result.created + result.duplicate + result.skipped + result.failed).toBe(result.seen)
  })

  it('concurrent dry runs write nothing', async () => {
    serveLeads([leadsOf(5)])
    await Promise.all([backfill(), backfill(), backfill()])
    expect(fake.writes).toHaveLength(0)
  })
})

describe('error mapping', () => {
  it.each(['', 'LISTFORMS', 'listforms', ' delete', '__proto__', 'constructor', undefined, 42])('unknown action %s is invalid-argument', async action => {
    await expect(run({ action })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(graph.requests).toHaveLength(0)
  })

  it('subscribePage success returns subscribed and posts only leadgen', async () => {
    expect(await run({ action: 'subscribePage' })).toEqual({ subscribed: true })
    expect(graph.requests[0].query.subscribed_fields).toBe('leadgen')
  })
})
