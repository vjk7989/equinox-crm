import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Firestore } from 'firebase-admin/firestore'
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
let db: Firestore

// The fake db structuredClones docs, which cannot hold a Timestamp, so { __ts: ms } is revived on the lead scan.
const revive = (row: unknown) => {
  const data = row as Record<string, unknown> | undefined
  if (!data || !data.created || typeof data.created !== 'object' || !('__ts' in data.created)) return data
  const ms = (data.created as { __ts: number }).__ts
  return { ...data, created: { toDate: () => new Date(ms), toMillis: () => ms } }
}
const wrap = (base: Firestore) => {
  const raw = base as unknown as Record<string, unknown> & { collection: (name: string) => { doc: unknown; limit: (max: number) => { get: () => Promise<{ docs: { id: string; data: () => unknown }[] }> } } }
  return {
    ...raw,
    collection: (name: string) => {
      const col = raw.collection(name)
      return { ...col, limit: (max: number) => ({ get: async () => ({ docs: (await col.limit(max).get()).docs.map(snap => ({ ...snap, data: () => revive(snap.data()) })) }) }) }
    },
  } as unknown as Firestore
}
const call = (data: unknown) => runBulk(db, { data } as never, NOW)
const settings = (whatsapp: Record<string, unknown>, permissions: unknown = { marketingRoles: ['marketer'] }) =>
  docs.set('shared_documents/crm_settings', { doc: { whatsapp: { enabled: true, ...whatsapp }, permissions } })
const outbox = () => [...docs.entries()].filter(([path]) => path.startsWith('wa_outbox/')).map(([, value]) => value)
const jobs = () => [...docs.keys()].filter(path => path.startsWith('wa_bulk_jobs/'))
const leads = (n: number, extra: Record<string, unknown> = {}, prefix = 'z') => {
  for (let i = 0; i < n; i++) docs.set(`crm_leads/${prefix}${String(i).padStart(5, '0')}`, { name: `Z${i}`, phone: '9111111111', status: 'bulk', waOptIn: true, ...extra })
}
const preview = (filter: unknown, templateId = 'm1') => call({ action: 'preview', filter, templateId })

beforeEach(() => {
  actor.current = { email: 'a@x.com', isAdmin: true, isHr: true, role: 'admin' }
  docs = new Map<string, Record<string, unknown>>([
    ['shared_documents/templates', { doc: { templates: [
      marketing, utility,
      { ...marketing, id: 'mOff', api: { ...marketing.api, enabled: false } },
      { ...marketing, id: 'mSms', channel: 'sms' },
      { ...marketing, id: 'mNoName', api: { ...marketing.api, name: '' } },
      { ...marketing, id: 'mNoCat', api: { enabled: true, name: 'promo', language: 'en' } },
    ] } }],
  ])
  settings({ limits: { dailyRecipientCap: 100000 } })
  tools = makeDb(docs)
  db = wrap(tools.db)
})
afterEach(() => vi.restoreAllMocks())

describe('runBulk access and action', () => {
  it.each(['manager', 'executive', '', 'Marketer', ' marketer'])('role %j outside marketingRoles is denied', async role => {
    actor.current = { email: 'e@x.com', isAdmin: false, isHr: false, role }
    await expect(preview({})).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it('a marketer is denied when marketingRoles is missing or not an array', async () => {
    actor.current = { email: 'e@x.com', isAdmin: false, isHr: false, role: 'marketer' }
    settings({}, null)
    await expect(preview({})).rejects.toMatchObject({ code: 'permission-denied' })
    settings({}, { marketingRoles: 'marketer' })
    await expect(preview({})).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it('permission is checked before the action, so a denied caller learns nothing', async () => {
    actor.current = { email: 'e@x.com', isAdmin: false, isHr: false, role: 'manager' }
    await expect(call({ action: 'nuke' })).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it.each([['nuke'], [''], [undefined], [null], ['PREVIEW'], [' send'], [['send']]])('action %j is invalid-argument and writes nothing', async action => {
    leads(1)
    await expect(call({ action, filter: {}, templateId: 'm1' })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(jobs()).toHaveLength(0)
    expect(outbox()).toHaveLength(0)
  })
  it('null request data is invalid-argument', async () => {
    await expect(runBulk(db, { data: null } as never, NOW)).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it.each(['mOff', 'mSms', 'mNoName', 'missing', ''])('template %j is invalid-argument', async templateId => {
    await expect(call({ action: 'send', filter: {}, templateId })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(jobs()).toHaveLength(0)
  })
  it('a template with no category is treated as marketing and needs consent', async () => {
    leads(1, { waOptIn: undefined })
    expect(await preview({}, 'mNoCat')).toMatchObject({ noConsent: 1, eligible: 0 })
  })
})

describe('runBulk filter shape', () => {
  it('statuses given as a string does not widen the audience to every lead', async () => {
    leads(1, { status: 'fresh' }, 'a')
    leads(1, { status: 'lost' }, 'b')
    await expect(preview({ statuses: 'fresh' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('statuses with only non-string items does not widen the audience to every lead', async () => {
    leads(3)
    await expect(preview({ statuses: [123, null, ''] })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('mixed items are rejected', async () => {
    leads(1, { status: 'fresh' }, 'a')
    leads(1, { status: 'lost' }, 'b')
    await expect(preview({ statuses: [1, 'fresh', null] })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('a huge statuses array still runs', async () => {
    leads(5, { status: 's-0' })
    const statuses = Array.from({ length: 20000 }, (_, i) => `s-${i}`)
    expect(await preview({ statuses })).toMatchObject({ matched: 5 })
  })
  it('a filter that is not an object is invalid-argument', async () => {
    leads(2)
    await expect(preview('fresh')).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(preview(['fresh'])).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('sources and projects filter exactly', async () => {
    leads(1, { source: 'Meta', project: 'P1' }, 'a')
    leads(1, { source: 'Meta', project: 'P2' }, 'b')
    leads(1, { source: 'Google', project: 'P1' }, 'c')
    expect(await preview({ sources: ['Meta'], projects: ['P1'] })).toMatchObject({ matched: 1 })
  })
  it('tags match any tag in custom.tags', async () => {
    leads(1, { custom: { tags: ['vip', 'hot'] } }, 'a')
    leads(1, { custom: { tags: ['cold'] } }, 'b')
    expect(await preview({ tags: ['hot', 'nope'] })).toMatchObject({ matched: 1 })
  })
  it('tags skip leads whose custom.tags is missing or not an array', async () => {
    leads(1, {}, 'a')
    leads(1, { custom: null }, 'b')
    leads(1, { custom: { tags: 'vip' } }, 'c')
    leads(1, { custom: { tags: { 0: 'vip' } } }, 'd')
    leads(1, { custom: ['vip'] }, 'e')
    expect(await preview({ tags: ['vip'] })).toMatchObject({ matched: 0 })
  })
  it('archived leads are skipped, including archived: 1', async () => {
    leads(1, { archived: true }, 'a')
    leads(1, { archived: 1 }, 'b')
    leads(1, { archived: false }, 'c')
    expect(await preview({})).toMatchObject({ matched: 1 })
  })
})

describe('runBulk created dates', () => {
  it.each([['2026/12/19'], ['19-12-2026'], ['2026-12-19T00:00'], [20261219], [true]])('createdFrom %j is invalid-argument', async createdFrom => {
    await expect(preview({ createdFrom })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('null and empty dates mean no bound', async () => {
    leads(1, { created: '2020-01-01' })
    expect(await preview({ createdFrom: null, createdTo: '' })).toMatchObject({ matched: 1 })
  })
  it('both bounds are inclusive for date strings', async () => {
    leads(1, { created: '2026-12-01' }, 'a')
    leads(1, { created: '2026-12-10' }, 'b')
    leads(1, { created: '2026-11-30' }, 'c')
    leads(1, { created: '2026-12-11' }, 'd')
    expect(await preview({ createdFrom: '2026-12-01', createdTo: '2026-12-10' })).toMatchObject({ matched: 2 })
  })
  it('createdFrom after createdTo is invalid-argument', async () => {
    leads(1, { created: '2026-12-05' })
    await expect(preview({ createdFrom: '2026-12-10', createdTo: '2026-12-01' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('an impossible date like 2026-02-30 is invalid-argument', async () => {
    leads(1, { created: '2026-02-28' }, 'a')
    leads(1, { created: '2026-03-01' }, 'b')
    await expect(preview({ createdTo: '2026-02-30' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('a lead with no or unusable created is excluded once a date bound is set', async () => {
    leads(1, {}, 'a')
    leads(1, { created: 12345 }, 'b')
    leads(1, { created: { seconds: 1 } }, 'c')
    expect(await preview({ createdFrom: '2000-01-01' })).toMatchObject({ matched: 0 })
  })
  it('a Timestamp at 18:30Z is the next IST day; one ms earlier is the same day', async () => {
    leads(1, { created: { __ts: Date.parse('2026-12-18T18:30:00.000Z') } }, 'a')
    leads(1, { created: { __ts: Date.parse('2026-12-18T18:29:59.999Z') } }, 'b')
    expect(await preview({ createdFrom: '2026-12-19', createdTo: '2026-12-19' })).toMatchObject({ matched: 1, sample: ['Z0'] })
    const before = await preview({ createdFrom: '2026-12-18', createdTo: '2026-12-18' })
    expect(before.matched).toBe(1)
  })
  // BUG: an ISO string is sliced, not converted to IST. App.tsx writes created as new Date().toISOString(),
  // so a lead created at 00:30 IST on the 19th is filed under the 18th.
  it('an ISO created string is converted to IST', async () => {
    leads(1, { created: '2026-12-18T19:00:00.000Z' })
    expect(await preview({ createdFrom: '2026-12-19', createdTo: '2026-12-19' })).toMatchObject({ matched: 1 })
  })
})

describe('runBulk filter validation', () => {
  it.each([['not-a-list'], [[1]], [{}], [[{}]]])('statuses %j is invalid-argument', async statuses => {
    await expect(preview({ statuses })).rejects.toMatchObject({ code: 'invalid-argument', message: 'Filters must be lists of values' })
  })
  it.each([['text'], [5], [[]]])('filter %j is invalid-argument', async filter => {
    await expect(preview(filter)).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('a missing or null filter means no filter', async () => {
    leads(2)
    expect(await preview(undefined)).toMatchObject({ matched: 2 })
    expect(await preview(null)).toMatchObject({ matched: 2 })
  })
  it.each([['2026-02-30'], ['2026-13-01'], ['2026-1-1']])('date %s is invalid-argument', async createdFrom => {
    await expect(preview({ createdFrom })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('createdFrom after createdTo is invalid-argument', async () => {
    await expect(preview({ createdFrom: '2026-12-20', createdTo: '2026-12-19' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('preview flags a scan that hit the 5000 limit', async () => {
    leads(5000)
    expect(await preview({})).toMatchObject({ truncated: true })
    expect(await preview({ statuses: ['nope'] })).toMatchObject({ truncated: true })
  })
  it('a 12-digit 91 number is eligible, a 13-digit one is not', async () => {
    leads(1, { phone: '919876543210' }, 'a')
    leads(1, { phone: '9198765432101' }, 'b')
    expect(await preview({})).toMatchObject({ eligible: 1, noPhone: 1 })
  })
})

describe('runBulk buckets', () => {
  it('phones with +91 and spaces count; 9 digits is noPhone', async () => {
    leads(1, { phone: '+91 98765 43210' }, 'a')
    leads(1, { phone: '98765-43210' }, 'b')
    leads(1, { phone: '987654321' }, 'c')
    leads(1, { phone: 9876543210 }, 'd')
    leads(1, { phone: null }, 'e')
    expect(await preview({})).toMatchObject({ matched: 5, eligible: 3, noPhone: 2 })
  })
  it('bucket order: noPhone wins over optedOut, optedOut over noConsent', async () => {
    leads(1, { phone: '123', waOptOut: true, waOptIn: false }, 'a')
    leads(1, { waOptOut: true, waOptIn: false }, 'b')
    leads(1, { waOptIn: false }, 'c')
    expect(await preview({})).toMatchObject({ matched: 3, noPhone: 1, optedOut: 1, noConsent: 1, eligible: 0 })
  })
  it("waOptOut 'true' counts as opted out, other truthy values do not", async () => {
    leads(1, { waOptOut: 'true' }, 'a')
    leads(1, { waOptOut: 1 }, 'b')
    leads(1, { waOptOut: 'TRUE' }, 'c')
    expect(await preview({})).toMatchObject({ optedOut: 1, eligible: 2 })
  })
  it("waOptIn 'true' is not consent for marketing", async () => {
    leads(1, { waOptIn: 'true' }, 'a')
    leads(1, { waOptIn: 1 }, 'b')
    leads(1, { waOptIn: true }, 'c')
    expect(await preview({})).toMatchObject({ noConsent: 2, eligible: 1 })
  })
  it('opted-out leads are skipped for utility templates too', async () => {
    leads(1, { waOptOut: true, waOptIn: undefined })
    leads(1, { waOptIn: undefined }, 'b')
    expect(await preview({}, 'u1')).toMatchObject({ optedOut: 1, noConsent: 0, eligible: 1 })
  })
})

describe('runBulk cap', () => {
  it('cap 0 leaves nothing to send', async () => {
    settings({ limits: { dailyRecipientCap: 0 } })
    leads(3)
    expect(await preview({})).toMatchObject({ capRemaining: 0 })
  })
  it('a zero or negative cap pauses sending', async () => {
    leads(3)
    settings({ limits: { dailyRecipientCap: 0 } })
    expect(await preview({})).toMatchObject({ capRemaining: 0 })
    settings({ limits: { dailyRecipientCap: -5 } })
    expect(await preview({})).toMatchObject({ capRemaining: 0 })
  })
  it('a missing or non-numeric cap falls back to the 200 default', async () => {
    settings({})
    expect(await preview({})).toMatchObject({ capRemaining: 200 })
    settings({ limits: { dailyRecipientCap: '50' } })
    expect(await preview({})).toMatchObject({ capRemaining: 200 })
  })
  it('a missing wa_stats doc leaves the full cap', async () => {
    settings({ limits: { dailyRecipientCap: 7 } })
    expect(await preview({})).toMatchObject({ capRemaining: 7 })
  })
  it('wa_stats is read for the IST day, not the UTC day', async () => {
    settings({ limits: { dailyRecipientCap: 5 } })
    docs.set('wa_stats/2026-12-19', { recipients: { a: 1, b: 1 } })
    const late = Date.parse('2026-12-18T19:00:00Z') // 00:30 IST on the 19th
    expect(await runBulk(db, { data: { action: 'preview', filter: {}, templateId: 'm1' } } as never, late)).toMatchObject({ capRemaining: 3 })
  })
  it('more recipients than the cap floors at 0 and send enqueues nothing', async () => {
    settings({ limits: { dailyRecipientCap: 2 } })
    docs.set('wa_stats/2026-12-19', { recipients: { a: 1, b: 1, c: 1 } })
    leads(2)
    expect(await preview({})).toMatchObject({ capRemaining: 0 })
    const out = await call({ action: 'send', filter: {}, templateId: 'm1' })
    expect(out).toMatchObject({ enqueued: 0, skipped: 2 })
    expect(outbox()).toHaveLength(0)
    expect(tools.batches).toEqual([])
  })
  it('recipients that is not an object counts as zero', async () => {
    settings({ limits: { dailyRecipientCap: 4 } })
    docs.set('wa_stats/2026-12-19', { recipients: ['a', 'b'] })
    expect(await preview({})).toMatchObject({ capRemaining: 4 })
  })
  it('capRemaining smaller than eligible: enqueued equals capRemaining', async () => {
    settings({ limits: { dailyRecipientCap: 10 } })
    docs.set('wa_stats/2026-12-19', { recipients: { a: 1, b: 1, c: 1 } })
    leads(20)
    const out = await call({ action: 'send', filter: {}, templateId: 'm1' })
    expect(out).toMatchObject({ enqueued: 7, skipped: 13 })
    expect(outbox()).toHaveLength(7)
  })
})

describe('runBulk scan and batches', () => {
  it('scans at most 5000 leads; the 5001st is never seen', async () => {
    leads(5001)
    const out = await preview({})
    expect(out).toMatchObject({ matched: 5000, eligible: 5000 })
  })
  it('exactly 400 eligible is one batch', async () => {
    leads(400)
    const out = await call({ action: 'send', filter: {}, templateId: 'm1' })
    expect(out.enqueued).toBe(400)
    expect(tools.batches).toEqual([400])
  })
  it('401 eligible is two batches', async () => {
    leads(401)
    const out = await call({ action: 'send', filter: {}, templateId: 'm1' })
    expect(out.enqueued).toBe(401)
    expect(tools.batches).toEqual([400, 1])
  })
  it('send writes the job and dedupeKey bulk:<jobId>:<leadId> per item', async () => {
    leads(3)
    const out = await call({ action: 'send', filter: { statuses: ['bulk'] }, templateId: 'm1' })
    expect(Object.keys(out).sort()).toEqual(['enqueued', 'jobId', 'skipped'])
    const keys = outbox().map(item => item.dedupeKey).sort()
    expect(keys).toEqual(['z00000', 'z00001', 'z00002'].map(id => `bulk:${out.jobId}:${id}`))
    for (const item of outbox()) expect(item).toMatchObject({ status: 'queued', sendAfter: 0, createdAt: NOW, jobId: out.jobId })
    expect(docs.get(`wa_bulk_jobs/${out.jobId}`)).toMatchObject({ by: 'a@x.com', templateId: 'm1', filter: { statuses: ['bulk'] }, counts: { matched: 3, eligible: 3 }, status: 'queued' })
  })
  it('preview writes nothing', async () => {
    leads(3)
    await preview({})
    expect(jobs()).toHaveLength(0)
    expect(outbox()).toHaveLength(0)
  })
  it('send twice makes two jobs, each with no duplicate lead', async () => {
    leads(5)
    const first = await call({ action: 'send', filter: {}, templateId: 'm1' })
    const second = await call({ action: 'send', filter: {}, templateId: 'm1' })
    expect(second.jobId).not.toBe(first.jobId)
    expect(jobs()).toHaveLength(2)
    for (const jobId of [first.jobId, second.jobId]) {
      const leadIds = outbox().filter(item => item.jobId === jobId).map(item => item.leadId)
      expect(leadIds).toHaveLength(5)
      expect(new Set(leadIds).size).toBe(5)
    }
  })
})

describe('runBulk personal data', () => {
  it('no error or log carries a name or phone, and the job doc holds none', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map(level => vi.spyOn(console, level).mockImplementation(() => undefined))
    docs.set('crm_leads/p1', { name: 'Priya Secret', phone: '+91 99887 76655', status: 'bulk', waOptIn: true, email: 'priya@mail.com' })
    const messages: string[] = []
    const attempt = async (data: unknown) => { try { await call(data) } catch (error) { messages.push(String((error as Error).message)) } }
    await attempt({ action: 'send', filter: {}, templateId: 'mOff' })
    await attempt({ action: 'send', filter: { createdFrom: 'Priya Secret' }, templateId: 'm1' })
    await attempt({ action: 'nuke' })
    expect(messages).toHaveLength(3)
    for (const message of messages) expect(message).not.toMatch(/Priya|99887|priya@mail/)
    const sample = await preview({})
    expect(sample.sample).toEqual(['Priya Secret'])
    expect(JSON.stringify(sample)).not.toMatch(/99887|priya@mail/)
    const out = await call({ action: 'send', filter: {}, templateId: 'm1' })
    expect(JSON.stringify(out)).not.toMatch(/Priya|99887|priya@mail/)
    expect(JSON.stringify(docs.get(`wa_bulk_jobs/${out.jobId}`))).not.toMatch(/Priya|99887|priya@mail/)
    for (const spy of spies) expect(spy).not.toHaveBeenCalled()
  })
  it('the preview sample holds at most 5 names', async () => {
    leads(12)
    expect((await preview({})).sample).toHaveLength(5)
  })
})
