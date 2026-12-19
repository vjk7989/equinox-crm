import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeDb } from './waFakeDb.testutil'

const actor = { current: { email: 'a@x.com', isAdmin: true, isHr: true, role: 'admin' } }
vi.mock('./hr/auth', () => ({ requireActor: async () => actor.current }))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => ({}) }))
vi.mock('firebase-functions/v2/https', async importOriginal => ({ ...(await importOriginal<typeof import('firebase-functions/v2/https')>()), onCall: (handler: unknown) => handler }))

import { runBulk } from './waBulk'

const NOW = Date.parse('2026-12-19T10:00:00Z')
const marketing = { id: 'm1', name: 'Promo', channel: 'whatsapp', body: 'Hi {{name}}', api: { enabled: true, name: 'promo', language: 'en', category: 'marketing' } }
const utility = { ...marketing, id: 'u1', api: { ...marketing.api, category: 'utility' } }
let docs: Map<string, Record<string, unknown>>
let tools: ReturnType<typeof makeDb>
const call = (data: unknown) => runBulk(tools.db, { data } as never, NOW)
const filter = { statuses: ['fresh'] }

beforeEach(() => {
  actor.current = { email: 'a@x.com', isAdmin: true, isHr: true, role: 'admin' }
  docs = new Map<string, Record<string, unknown>>([
    ['shared_documents/crm_settings', { doc: { whatsapp: { enabled: true, limits: { dailyRecipientCap: 3 } }, permissions: { marketingRoles: ['marketer'] } } }],
    ['shared_documents/templates', { doc: { templates: [marketing, utility] } }],
    ['crm_leads/a', { name: 'A', phone: '9000000001', status: 'fresh', waOptIn: true }],
    ['crm_leads/b', { name: 'B', phone: '9000000002', status: 'fresh', waOptIn: true, waOptOut: true }],
    ['crm_leads/c', { name: 'C', phone: '9000000003', status: 'fresh' }],
    ['crm_leads/d', { name: 'D', phone: '', status: 'fresh', waOptIn: true }],
    ['crm_leads/e', { name: 'E', phone: '9000000005', status: 'fresh', waOptIn: true, archived: true }],
    ['crm_leads/f', { name: 'F', phone: '9000000006', status: 'lost', waOptIn: true }],
    ['crm_leads/g', { name: 'G', phone: '9000000007', status: 'fresh', waOptIn: true }],
    ['crm_leads/h', { name: 'H', phone: '9000000008', status: 'fresh', waOptIn: true }],
  ])
  tools = makeDb(docs)
})

describe('runBulk', () => {
  it('previews counts with opt-out, consent and phone', async () => {
    const out = await call({ action: 'preview', filter, templateId: 'm1' })
    expect(out).toMatchObject({ matched: 6, eligible: 3, optedOut: 1, noConsent: 1, noPhone: 1, capRemaining: 3 })
    expect(out.sample).toEqual(['A', 'B', 'C', 'D', 'G'])
  })
  it('does not need consent for a utility template', async () => {
    expect(await call({ action: 'preview', filter, templateId: 'u1' })).toMatchObject({ eligible: 4, noConsent: 0 })
  })
  it('capRemaining subtracts today\'s recipients', async () => {
    docs.set('wa_stats/2026-12-19', { recipients: { x: true, y: true } })
    expect(await call({ action: 'preview', filter, templateId: 'm1' })).toMatchObject({ capRemaining: 1 })
  })
  it('send stops at capRemaining and is not human', async () => {
    docs.set('wa_stats/2026-12-19', { recipients: { x: true } })
    const out = await call({ action: 'send', filter, templateId: 'm1' })
    expect(out).toMatchObject({ enqueued: 2, skipped: 4 })
    const outbox = [...docs.entries()].filter(([path]) => path.startsWith('wa_outbox/')).map(([, v]) => v)
    expect(outbox).toHaveLength(2)
    expect(outbox[0]).toMatchObject({ status: 'queued', sendAfter: 0, createdAt: NOW, jobId: out.jobId, category: 'marketing' })
    expect(outbox[0].human).toBeUndefined()
    expect(String(outbox[0].dedupeKey)).toMatch(new RegExp(`^bulk:${out.jobId}:`))
    expect(docs.get(`wa_bulk_jobs/${out.jobId}`)).toMatchObject({ by: 'a@x.com', templateId: 'm1', status: 'queued', createdAt: NOW })
  })
  it('writes in batches of 400 or fewer', async () => {
    docs.set('shared_documents/crm_settings', { doc: { whatsapp: { enabled: true, limits: { dailyRecipientCap: 1000 } } } })
    for (let i = 0; i < 900; i++) docs.set(`crm_leads/z${i}`, { name: `Z${i}`, phone: '9111111111', status: 'bulk', waOptIn: true })
    const out = await call({ action: 'send', filter: { statuses: ['bulk'] }, templateId: 'm1' })
    expect(out.enqueued).toBe(900)
    expect(tools.batches).toEqual([400, 400, 100])
  })
  it('allows marketingRoles and denies others', async () => {
    actor.current = { email: 'm@x.com', isAdmin: false, isHr: false, role: 'marketer' }
    await expect(call({ action: 'preview', filter, templateId: 'm1' })).resolves.toHaveProperty('matched')
    actor.current = { email: 'e@x.com', isAdmin: false, isHr: false, role: 'manager' }
    await expect(call({ action: 'preview', filter, templateId: 'm1' })).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it('rejects an unknown action and a disabled WhatsApp', async () => {
    await expect(call({ action: 'nuke', filter, templateId: 'm1' })).rejects.toMatchObject({ code: 'invalid-argument' })
    docs.set('shared_documents/crm_settings', { doc: { whatsapp: { enabled: false } } })
    await expect(call({ action: 'preview', filter, templateId: 'm1' })).rejects.toMatchObject({ code: 'failed-precondition', message: 'WhatsApp is switched off in Settings' })
  })
})
