import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeDb } from './waFakeDb.testutil'

const actor = { current: { email: 'a@x.com', isAdmin: true, isHr: true, role: 'admin' } }
vi.mock('./hr/auth', () => ({ requireActor: async () => actor.current }))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => ({}) }))
vi.mock('firebase-functions/v2/https', async importOriginal => ({ ...(await importOriginal<typeof import('firebase-functions/v2/https')>()), onCall: (handler: unknown) => handler }))

import { retryOutbox } from './waRetry'

const NOW = Date.parse('2026-12-19T10:00:00Z')
const PHONE = '+919000000001'
let docs: Map<string, Record<string, unknown>>
const call = (data: unknown) => retryOutbox(makeDb(docs).db, { data } as never, NOW)
const failed = { leadId: 'L1', category: 'marketing', template: { name: 'promo', language: 'en', params: ['Meera'] }, text: 'Hello Meera', body: 'Hi Meera', to: PHONE, jobId: 'J1', status: 'failed', reason: 'graph_131000', error: 'boom' }
const outboxDocs = () => [...docs.keys()].filter(path => path.startsWith('wa_outbox/'))
const setActor = (role: string) => { actor.current = { email: `${role}@x.com`, isAdmin: role === 'admin', isHr: false, role } }

beforeEach(() => {
  setActor('admin')
  docs = new Map<string, Record<string, unknown>>([
    ['shared_documents/crm_settings', { doc: { permissions: { marketingRoles: ['marketer'] } } }],
    ['wa_outbox/f1', { ...failed }],
  ])
})

describe('retryOutbox: who may call', () => {
  it('denies a role that is not in marketingRoles and writes nothing', async () => {
    setActor('executive')
    await expect(call({ outboxId: 'f1' })).rejects.toMatchObject({ code: 'permission-denied' })
    expect(outboxDocs()).toEqual(['wa_outbox/f1'])
  })
  it('denies an empty role even if marketingRoles contains an empty string', async () => {
    docs.set('shared_documents/crm_settings', { doc: { permissions: { marketingRoles: [''] } } })
    setActor('')
    await expect(call({ outboxId: 'f1' })).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it('denies non-admins when crm_settings is missing, still allows admin', async () => {
    docs.delete('shared_documents/crm_settings')
    setActor('marketer')
    await expect(call({ outboxId: 'f1' })).rejects.toMatchObject({ code: 'permission-denied' })
    setActor('admin')
    await expect(call({ outboxId: 'f1' })).resolves.toHaveProperty('outboxId')
  })
  it('checks permission before validating input', async () => {
    setActor('executive')
    await expect(call({ outboxId: '' })).rejects.toMatchObject({ code: 'permission-denied' })
  })
})

describe('retryOutbox: outboxId validation', () => {
  it.each([
    ['missing data', undefined],
    ['null data', null],
    ['empty string', { outboxId: '' }],
    ['number', { outboxId: 42 }],
    ['array', { outboxId: ['f1'] }],
    ['object', { outboxId: { id: 'f1' } }],
    ['slash path', { outboxId: 'f1/sub/x' }],
    ['leading slash', { outboxId: '/f1' }],
    ['traversal', { outboxId: '../shared_documents/crm_settings' }],
  ])('refuses %s with invalid-argument', async (_label, data) => {
    await expect(call(data)).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(outboxDocs()).toEqual(['wa_outbox/f1'])
  })
  it('refuses an unknown id with not-found', async () => {
    await expect(call({ outboxId: 'nope' })).rejects.toMatchObject({ code: 'not-found' })
    expect(outboxDocs()).toEqual(['wa_outbox/f1'])
  })
})

describe('retryOutbox: only failed items', () => {
  it.each(['held', 'sent', 'queued', 'sending', '', undefined, 'FAILED'])('refuses status %s', async status => {
    docs.set('wa_outbox/x1', { ...failed, status })
    await expect(call({ outboxId: 'x1' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(docs.get('wa_outbox/x1')).not.toHaveProperty('retriedAs')
  })
})

describe('retryOutbox: the new doc', () => {
  it('copies exactly the listed fields and resets delivery state', async () => {
    const { outboxId } = await call({ outboxId: 'f1' })
    const fresh = docs.get(`wa_outbox/${outboxId}`)
    expect(fresh).toEqual({
      leadId: 'L1', category: 'marketing', template: failed.template, text: 'Hello Meera', body: 'Hi Meera', to: PHONE, jobId: 'J1',
      status: 'queued', sendAfter: 0, createdAt: NOW, retryOf: 'f1', retryCount: 1, dedupeKey: 'retry:f1:1',
    })
    expect(fresh).not.toHaveProperty('reason')
    expect(fresh).not.toHaveProperty('error')
  })
  it('omits copied fields that are absent on the original instead of writing undefined', async () => {
    docs.set('wa_outbox/m1', { status: 'failed', leadId: 'L1', to: PHONE })
    const { outboxId } = await call({ outboxId: 'm1' })
    const fresh = docs.get(`wa_outbox/${outboxId}`) as Record<string, unknown>
    expect(Object.keys(fresh).sort()).toEqual(['createdAt', 'dedupeKey', 'leadId', 'retryCount', 'retryOf', 'sendAfter', 'status', 'to'])
  })
  it('keeps null copied fields as null', async () => {
    docs.set('wa_outbox/n1', { ...failed, jobId: null })
    const { outboxId } = await call({ outboxId: 'n1' })
    expect(docs.get(`wa_outbox/${outboxId}`)).toMatchObject({ jobId: null })
  })
  it('marks the original with retriedAs and leaves it failed', async () => {
    const { outboxId } = await call({ outboxId: 'f1' })
    expect(docs.get('wa_outbox/f1')).toMatchObject({ status: 'failed', retriedAs: outboxId })
  })
})

describe('retryOutbox: retryCount on the original', () => {
  it('treats a missing retryCount as 0', async () => {
    const { outboxId } = await call({ outboxId: 'f1' })
    expect(docs.get(`wa_outbox/${outboxId}`)).toMatchObject({ retryCount: 1, dedupeKey: 'retry:f1:1' })
  })
  it('treats a string retryCount as 0 (behaviour: "2" is not parsed)', async () => {
    docs.set('wa_outbox/f1', { ...failed, retryCount: '2' })
    const { outboxId } = await call({ outboxId: 'f1' })
    expect(docs.get(`wa_outbox/${outboxId}`)).toMatchObject({ retryCount: 1, dedupeKey: 'retry:f1:1' })
  })
  // Known bug: typeof NaN === 'number', so NaN + 1 is written as retryCount and into the dedupeKey.
  it('never writes a non-finite retryCount or a NaN dedupeKey', async () => {
    docs.set('wa_outbox/f1', { ...failed, retryCount: Number.NaN })
    const { outboxId } = await call({ outboxId: 'f1' })
    const fresh = docs.get(`wa_outbox/${outboxId}`) as Record<string, unknown>
    expect(Number.isFinite(fresh.retryCount)).toBe(true)
    expect(fresh.dedupeKey).not.toContain('NaN')
  })
  // Known bug: a negative count yields attempt 0 or below, so a retry carries retryCount <= 0.
  it('never writes a retryCount below 1', async () => {
    docs.set('wa_outbox/f1', { ...failed, retryCount: -1 })
    const { outboxId } = await call({ outboxId: 'f1' })
    expect((docs.get(`wa_outbox/${outboxId}`) as { retryCount: number }).retryCount).toBeGreaterThanOrEqual(1)
  })
  it('a large count still yields a deterministic key', async () => {
    docs.set('wa_outbox/f1', { ...failed, retryCount: 99 })
    const { outboxId } = await call({ outboxId: 'f1' })
    expect(docs.get(`wa_outbox/${outboxId}`)).toMatchObject({ retryCount: 100, dedupeKey: 'retry:f1:100' })
  })
})

describe('retryOutbox: idempotency and races', () => {
  it('returns the same id on a second call and creates nothing more', async () => {
    const first = await call({ outboxId: 'f1' })
    expect(await call({ outboxId: 'f1' })).toEqual(first)
    expect(outboxDocs()).toHaveLength(2)
  })
  it('two concurrent retries produce one new doc and the same id', async () => {
    const [a, b] = await Promise.all([call({ outboxId: 'f1' }), call({ outboxId: 'f1' })])
    expect(a).toEqual(b)
    expect(outboxDocs()).toHaveLength(2)
    expect(docs.get('wa_outbox/f1')).toMatchObject({ retriedAs: a.outboxId })
  })
  it('ten concurrent retries still produce one new doc', async () => {
    const results = await Promise.all(Array.from({ length: 10 }, () => call({ outboxId: 'f1' })))
    expect(new Set(results.map(result => result.outboxId)).size).toBe(1)
    expect(outboxDocs()).toHaveLength(2)
  })
  it('returns retriedAs even if the original was later moved out of failed', async () => {
    const first = await call({ outboxId: 'f1' })
    docs.set('wa_outbox/f1', { ...(docs.get('wa_outbox/f1') as Record<string, unknown>), status: 'held' })
    expect(await call({ outboxId: 'f1' })).toEqual(first)
  })
  it('ignores an empty or non-string retriedAs and retries', async () => {
    docs.set('wa_outbox/f1', { ...failed, retriedAs: '' })
    const { outboxId } = await call({ outboxId: 'f1' })
    expect(outboxId).toMatch(/^[0-9a-f]{40}$/)
    docs.set('wa_outbox/f2', { ...failed, retriedAs: 123 })
    await expect(call({ outboxId: 'f2' })).resolves.toHaveProperty('outboxId')
  })
  it('rethrows create errors other than ALREADY_EXISTS and does not mark the original', async () => {
    const { db } = makeDb(docs)
    const original = db.doc.bind(db)
    const broken = { ...db, doc: (path: string) => {
      const ref = original(path) as unknown as Record<string, unknown>
      return path === 'wa_outbox/f1' ? ref : { ...ref, create: async () => { throw Object.assign(new Error('unavailable'), { code: 14 }) } }
    } }
    await expect(retryOutbox(broken as never, { data: { outboxId: 'f1' } } as never, NOW)).rejects.toMatchObject({ code: 14 })
    expect(docs.get('wa_outbox/f1')).not.toHaveProperty('retriedAs')
  })
})

describe('retryOutbox: chains', () => {
  it('the fresh copy is queued so it cannot be retried until it fails', async () => {
    const { outboxId } = await call({ outboxId: 'f1' })
    await expect(call({ outboxId })).rejects.toMatchObject({ code: 'failed-precondition' })
  })
  it('a failed retry can be retried again with attempt 2 and links back', async () => {
    const first = await call({ outboxId: 'f1' })
    docs.set(`wa_outbox/${first.outboxId}`, { ...(docs.get(`wa_outbox/${first.outboxId}`) as Record<string, unknown>), status: 'failed' })
    const second = await call({ outboxId: first.outboxId })
    expect(second.outboxId).not.toBe(first.outboxId)
    expect(docs.get(`wa_outbox/${second.outboxId}`)).toMatchObject({
      retryOf: first.outboxId, retryCount: 2, dedupeKey: `retry:${first.outboxId}:2`, leadId: 'L1', to: PHONE, status: 'queued',
    })
    expect(docs.get(`wa_outbox/${first.outboxId}`)).toMatchObject({ retriedAs: second.outboxId })
  })
})

describe('retryOutbox: lead state', () => {
  // Behaviour: retryOutbox never reads the lead, so an archived or deleted lead is still re-queued. Any lead guard must live in the sender.
  it('re-queues even when the lead doc is archived', async () => {
    docs.set('leads/L1', { archived: true, status: 'archived' })
    await expect(call({ outboxId: 'f1' })).resolves.toHaveProperty('outboxId')
  })
  it('re-queues even when the lead doc is deleted', async () => {
    docs.delete('leads/L1')
    await expect(call({ outboxId: 'f1' })).resolves.toHaveProperty('outboxId')
  })
})

describe('retryOutbox: no personal data in errors', () => {
  const pii = [PHONE, '9000000001', 'Meera', 'Hi Meera', 'Hello Meera', 'L1']
  const messageOf = async (promise: Promise<unknown>) => { try { await promise; return '' } catch (error) { return `${(error as Error).message} ${JSON.stringify(error)}` } }
  it.each([
    ['not-found', () => call({ outboxId: 'missing' })],
    ['precondition', () => { docs.set('wa_outbox/s1', { ...failed, status: 'sent' }); return call({ outboxId: 's1' }) }],
    ['invalid-argument', () => call({ outboxId: `${PHONE}/x` })],
    ['permission-denied', () => { setActor('executive'); return call({ outboxId: 'f1' }) }],
  ])('%s error carries no phone, name, body or lead id', async (_label, run) => {
    const text = await messageOf(run())
    expect(text).not.toBe('')
    for (const value of pii) expect(text).not.toContain(value)
  })
})
