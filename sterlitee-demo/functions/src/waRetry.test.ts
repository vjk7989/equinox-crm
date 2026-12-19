import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeDb } from './waFakeDb.testutil'

const actor = { current: { email: 'a@x.com', isAdmin: true, isHr: true, role: 'admin' } }
vi.mock('./hr/auth', () => ({ requireActor: async () => actor.current }))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => ({}) }))
vi.mock('firebase-functions/v2/https', async importOriginal => ({ ...(await importOriginal<typeof import('firebase-functions/v2/https')>()), onCall: (handler: unknown) => handler }))

import { retryOutbox } from './waRetry'

const NOW = Date.parse('2026-12-19T10:00:00Z')
let docs: Map<string, Record<string, unknown>>
const call = (data: unknown) => retryOutbox(makeDb(docs).db, { data } as never, NOW)
const failed = { leadId: 'L1', category: 'marketing', template: { name: 'promo', language: 'en', params: ['A'] }, body: 'Hi A', to: '+919000000001', jobId: 'J1', status: 'failed', reason: 'graph_131000', attempts: 3, reserved: true, wamid: 'w1', error: 'boom' }
const outboxDocs = () => [...docs.keys()].filter(path => path.startsWith('wa_outbox/'))

beforeEach(() => {
  actor.current = { email: 'a@x.com', isAdmin: true, isHr: true, role: 'admin' }
  docs = new Map([
    ['shared_documents/crm_settings', { doc: { permissions: { marketingRoles: ['marketer'] } } }],
    ['wa_outbox/f1', { ...failed }],
    ['wa_outbox/h1', { ...failed, status: 'held', reason: 'opted_out' }],
    ['wa_outbox/s1', { ...failed, status: 'sent' }],
  ])
})

describe('retryOutbox', () => {
  it('creates a queued copy, links both docs and returns the new id', async () => {
    const { outboxId } = await call({ outboxId: 'f1' })
    expect(docs.get(`wa_outbox/${outboxId}`)).toEqual({
      leadId: 'L1', category: 'marketing', template: failed.template, body: 'Hi A', to: failed.to, jobId: 'J1',
      status: 'queued', sendAfter: 0, createdAt: NOW, retryOf: 'f1', retryCount: 1, dedupeKey: 'retry:f1:1',
    })
    expect(docs.get('wa_outbox/f1')).toMatchObject({ status: 'failed', retriedAs: outboxId })
  })
  it('uses retryCount + 1 for the attempt', async () => {
    docs.set('wa_outbox/f1', { ...failed, retryCount: 2 })
    const { outboxId } = await call({ outboxId: 'f1' })
    expect(docs.get(`wa_outbox/${outboxId}`)).toMatchObject({ dedupeKey: 'retry:f1:3', retryCount: 3 })
  })
  it('returns the same id the second time and creates nothing more', async () => {
    const first = await call({ outboxId: 'f1' })
    const count = outboxDocs().length
    expect(await call({ outboxId: 'f1' })).toEqual(first)
    expect(outboxDocs()).toHaveLength(count)
  })
  it('recovers when the copy exists but the original was not marked', async () => {
    const first = await call({ outboxId: 'f1' })
    const { retriedAs: _drop, ...rest } = docs.get('wa_outbox/f1') as Record<string, unknown>
    docs.set('wa_outbox/f1', rest)
    expect(await call({ outboxId: 'f1' })).toEqual(first)
    expect(docs.get('wa_outbox/f1')).toMatchObject({ retriedAs: first.outboxId })
  })
  it('refuses held and sent items and unknown ids', async () => {
    await expect(call({ outboxId: 'h1' })).rejects.toMatchObject({ code: 'failed-precondition' })
    await expect(call({ outboxId: 's1' })).rejects.toMatchObject({ code: 'failed-precondition' })
    await expect(call({ outboxId: 'nope' })).rejects.toMatchObject({ code: 'not-found' })
    await expect(call({})).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(outboxDocs()).toHaveLength(3)
  })
  it('allows marketingRoles and denies others', async () => {
    actor.current = { email: 'm@x.com', isAdmin: false, isHr: false, role: 'marketer' }
    await expect(call({ outboxId: 'f1' })).resolves.toHaveProperty('outboxId')
    actor.current = { email: 'e@x.com', isAdmin: false, isHr: false, role: 'executive' }
    await expect(call({ outboxId: 'f1' })).rejects.toMatchObject({ code: 'permission-denied' })
  })
})
