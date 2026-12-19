import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createGraphFake } from './graphFake'

type Data = Record<string, unknown>
type Ref = { path: string }

// In-memory Firestore (same shape as metaLead.meta.test.ts).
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
const lead = (id: string, phone = '+919999999999') => ({ id, created_time: '2026-01-01T00:00:00+0000', form_id: 'F1', field_data: [{ name: 'full_name', values: ['T ' + id] }, { name: 'phone_number', values: [phone] }] })
const metaDocs = () => [...fake.docs.keys()].filter(path => path.startsWith('meta_leads/'))

beforeAll(() => graph.start())
afterAll(() => graph.stop())
beforeEach(() => {
  fake.reset()
  graph.reset()
  actor.value = { email: 'a@x.com', role: 'admin', isAdmin: true, isHr: true }
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  fake.docs.set('integrations/meta', { pageId: '555' })
  fake.docs.set('shared_documents/access', { doc: { users: [{ name: 'Ravi', email: 'ravi@sterlitee.com', status: 'Active' }] } })
})
afterEach(() => vi.restoreAllMocks())

const run = (data: Data) => runMetaAdmin(fake.db as never, data, TOKEN, graph.base)

describe('access', () => {
  it('lets admin and marketingRoles in, refuses everyone else', async () => {
    fake.docs.set('integrations/meta', { pageId: '555' })
    await expect(call({ data: { action: 'nope' } })).rejects.toMatchObject({ code: 'invalid-argument' })
    actor.value = { email: 'm@x.com', role: 'manager' }
    await expect(call({ data: { action: 'nope' } })).rejects.toMatchObject({ code: 'permission-denied' })
    fake.docs.set('shared_documents/crm_settings', { doc: { permissions: { marketingRoles: ['manager'] } } })
    await expect(call({ data: { action: 'nope' } })).rejects.toMatchObject({ code: 'invalid-argument' })
    actor.value = { email: 'e@x.com', role: 'executive' }
    await expect(call({ data: { action: 'nope' } })).rejects.toMatchObject({ code: 'permission-denied' })
  })
})

describe('actions', () => {
  it('listForms maps id, name, status and questions', async () => {
    graph.set('forms', { data: [{ id: '1', name: 'F', status: 'ACTIVE', extra: 1, questions: [{ key: 'full_name', label: 'Name', type: 'FULL_NAME', x: 1 }] }] })
    expect(await run({ action: 'listForms' })).toEqual({ forms: [{ id: '1', name: 'F', status: 'ACTIVE', questions: [{ key: 'full_name', label: 'Name', type: 'FULL_NAME' }] }] })
    expect(graph.requests[0].path).toBe('/555/leadgen_forms')
  })

  it('subscribePage POSTs subscribed_fields=leadgen and never leaks the token in errors', async () => {
    await run({ action: 'subscribePage' })
    expect(graph.requests[0]).toMatchObject({ method: 'POST', path: '/555/subscribed_apps', query: { subscribed_fields: 'leadgen' } })
    graph.inject('subscribed_apps', { status: 400 })
    const error = await run({ action: 'subscribePage' }).catch(e => e as Error)
    expect(error).toMatchObject({ code: 'unavailable' })
    expect((error as Error).message).not.toContain(TOKEN)
  })

  it('missing page id is a failed-precondition', async () => {
    fake.docs.set('integrations/meta', {})
    await expect(run({ action: 'listForms' })).rejects.toMatchObject({ code: 'failed-precondition' })
  })

  it('retry re-runs only fetch_failed leads', async () => {
    fake.docs.set('meta_leads/111', { status: 'created', formId: 'F1' })
    await expect(run({ action: 'retry', leadgenId: '111' })).rejects.toMatchObject({ code: 'failed-precondition' })
    fake.docs.set('meta_leads/222', { status: 'fetch_failed', formId: 'F1', pageId: '555', adId: 'A' })
    expect(await run({ action: 'retry', leadgenId: '222' })).toEqual({ outcome: 'created' })
    expect(fake.docs.get('meta_leads/222')?.status).toBe('created')
  })

  it('backfill dry run counts without writing; apply creates then reports duplicates', async () => {
    graph.setPages('leads', [[lead('1'), lead('2', '+918888888888'), lead('3', '+917777777777')]])
    const dry = await run({ action: 'backfill', formId: '123', since: '2026-01-01' })
    expect(dry).toMatchObject({ seen: 3, created: 0 })
    expect(metaDocs()).toHaveLength(0)
    expect(JSON.parse(graph.requests[0].query.filtering)[0].value).toBe(Math.floor(Date.parse('2026-01-01T00:00:00+05:30') / 1000) - 1)
    const applied = await run({ action: 'backfill', formId: '123', since: '2026-01-01', dryRun: false })
    expect(applied).toMatchObject({ created: 3, duplicate: 0, skipped: 0, failed: 0 })
    expect(await run({ action: 'backfill', formId: '123', since: '2026-01-01', dryRun: false })).toMatchObject({ created: 0, skipped: 3 })
  })

  it('backfill stops at 500 per call and returns a resume cursor', async () => {
    graph.set('leads', { data: Array.from({ length: 100 }, (_, i) => ({ id: String(i) })), paging: { cursors: { after: 'C1' }, next: 'http://x/next' } })
    const result = await run({ action: 'backfill', formId: '123', since: '2026-01-01' })
    expect(result).toMatchObject({ seen: 500, cursor: 'C1' })
    expect(graph.requests).toHaveLength(5)
    await run({ action: 'backfill', formId: '123', since: '2026-01-01', cursor: 'C0' })
    expect(graph.requests[5].query.after).toBe('C0')
  })

  it('rejects bad input and unknown actions', async () => {
    await expect(run({ action: 'backfill', formId: 'x', since: '2026-01-01' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(run({ action: 'backfill', formId: '1', since: 'nope' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(run({ action: 'nope' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})
