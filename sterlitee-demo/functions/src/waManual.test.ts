import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeDb } from './waFakeDb.testutil'

const actor = { current: { email: 'a@x.com', isAdmin: true, isHr: true, role: 'admin' } }
vi.mock('./hr/auth', () => ({ requireActor: async () => actor.current }))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => ({}) }))
vi.mock('firebase-functions/v2/https', async importOriginal => ({ ...(await importOriginal<typeof import('firebase-functions/v2/https')>()), onCall: (handler: unknown) => handler }))

import { sendManual } from './waManual'

const NOW = Date.parse('2026-12-19T10:00:00Z')
const template = { id: 't1', name: 'Hello', channel: 'whatsapp', body: 'Hi {{name}}', api: { enabled: true, name: 'hello_tpl', language: 'en', category: 'utility' } }
let docs: Map<string, Record<string, unknown>>
const req = (data: unknown) => ({ data }) as never
const call = (data: unknown) => sendManual(makeDb(docs).db, req(data), NOW)

beforeEach(() => {
  actor.current = { email: 'a@x.com', isAdmin: true, isHr: true, role: 'admin' }
  docs = new Map<string, Record<string, unknown>>([
    ['shared_documents/crm_settings', { doc: { whatsapp: { enabled: true } } }],
    ['shared_documents/templates', { doc: { templates: [template, { ...template, id: 't2', api: { enabled: false, name: 'x' } }] } }],
    ['crm_leads/L1', { name: 'Ravi', phone: '9876543210', execEmail: 'exec@x.com', waLastInboundAt: new Date(NOW - 3600_000).toISOString() }],
  ])
})

describe('sendManual', () => {
  it('queues a human service text inside the window', async () => {
    const { outboxId } = await call({ leadId: 'L1', text: '  hello  ', nonce: 'n1' })
    expect(docs.get(`wa_outbox/${outboxId}`)).toMatchObject({ leadId: 'L1', category: 'service', human: true, text: 'hello', status: 'queued', sendAfter: 0, createdAt: NOW, dedupeKey: expect.stringMatching(/^manual:L1:a@x\.com:[0-9a-f]{40}$/) })
  })
  it('refuses text when the window is closed', async () => {
    docs.get('crm_leads/L1')!.waLastInboundAt = new Date(NOW - 25 * 3600_000).toISOString()
    await expect(call({ leadId: 'L1', text: 'hi' })).rejects.toMatchObject({ code: 'failed-precondition', message: 'The 24-hour reply window is closed — send an approved template instead' })
  })
  it('refuses empty text', async () => {
    await expect(call({ leadId: 'L1', text: '   ' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('caps text at 4096 characters', async () => {
    const { outboxId } = await call({ leadId: 'L1', text: 'a'.repeat(5000) })
    expect((docs.get(`wa_outbox/${outboxId}`)!.text as string).length).toBe(4096)
  })
  it('sends a live template regardless of the window, with the template category', async () => {
    delete docs.get('crm_leads/L1')!.waLastInboundAt
    const { outboxId } = await call({ leadId: 'L1', templateId: 't1' })
    expect(docs.get(`wa_outbox/${outboxId}`)).toMatchObject({ category: 'utility', human: true, template: { name: 'hello_tpl', language: 'en' }, status: 'queued', sendAfter: 0 })
  })
  it('a location-header template uses the brand centre from the settings, or is held as no_centre without one', async () => {
    const located = { ...template, id: 't3', header: { type: 'location' } }
    docs.set('shared_documents/templates', { doc: { templates: [located] } })
    const held = await call({ leadId: 'L1', templateId: 't3', nonce: 'a' })
    expect(docs.get(`wa_outbox/${held.outboxId}`)).toMatchObject({ status: 'held', reason: 'no_centre', human: true })
    docs.set('shared_documents/crm_settings', { doc: { whatsapp: { enabled: true }, waBot: { brand: { centre: { name: 'Sales Centre', address: 'Electronic City', latitude: 12.84, longitude: 77.66 } } } } })
    const sent = await call({ leadId: 'L1', templateId: 't3', nonce: 'b' })
    expect(docs.get(`wa_outbox/${sent.outboxId}`)).toMatchObject({ status: 'queued', human: true, template: { header: { type: 'location', latitude: 12.84, longitude: 77.66, name: 'Sales Centre', address: 'Electronic City' } } })
  })
  it('rejects a template that is not live', async () => {
    await expect(call({ leadId: 'L1', templateId: 't2' })).rejects.toMatchObject({ code: 'failed-precondition' })
  })
  it('is switched off by the settings', async () => {
    docs.set('shared_documents/crm_settings', { doc: { whatsapp: { enabled: false } } })
    await expect(call({ leadId: 'L1', text: 'hi' })).rejects.toMatchObject({ code: 'failed-precondition', message: 'WhatsApp is switched off in Settings' })
  })
  it('lets an executive send only on their own lead', async () => {
    actor.current = { email: 'exec@x.com', isAdmin: false, isHr: false, role: 'executive' }
    await expect(call({ leadId: 'L1', text: 'hi' })).resolves.toHaveProperty('outboxId')
    actor.current = { email: 'other@x.com', isAdmin: false, isHr: false, role: 'executive' }
    await expect(call({ leadId: 'L1', text: 'hi' })).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it('lets a manager send on any lead and denies other roles', async () => {
    actor.current = { email: 'm@x.com', isAdmin: false, isHr: false, role: 'manager' }
    await expect(call({ leadId: 'L1', text: 'hi' })).resolves.toHaveProperty('outboxId')
    actor.current = { email: 'exec@x.com', isAdmin: false, isHr: false, role: 'viewer' }
    await expect(call({ leadId: 'L1', text: 'hi' })).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it('the same nonce sends once', async () => {
    const first = await call({ leadId: 'L1', text: 'hi', nonce: 'dup' })
    const second = await call({ leadId: 'L1', text: 'hi', nonce: 'dup' })
    expect(second).toEqual(first)
    expect([...docs.keys()].filter(path => path.startsWith('wa_outbox/'))).toHaveLength(1)
  })
})
