import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createGraphFake } from './graphFake'

type Data = Record<string, unknown>

const fake = vi.hoisted(() => {
  const docs = new Map<string, Data>()
  const added: Array<{ path: string; data: Data }> = []
  let autoId = 0
  const db = {
    doc: (path: string) => ({ path, get: async () => ({ exists: docs.has(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) }) }),
    collection: (name: string) => {
      const query = (filters: [string, string, unknown][]): { where: (field: string, op: string, value: unknown) => unknown; get: () => Promise<unknown> } => ({
        where: (field: string, op: string, value: unknown) => query([...filters, [field, op, value]]),
        get: async () => {
          const found = [...docs.entries()].filter(([path, data]) => path.startsWith(`${name}/`) && filters.every(([field, op, value]) => (op === '>=' ? String(data[field]) >= String(value) : op === '<=' ? String(data[field]) <= String(value) : data[field] === value)))
          return { docs: found.map(([path, data]) => ({ id: path.slice(name.length + 1), data: () => structuredClone(data) })) }
        },
      })
      return {
        doc: () => {
          const path = `${name}/auto-${++autoId}`
          return { path, set: async (data: Data) => { added.push({ path, data }) } }
        },
        add: async (data: Data) => { added.push({ path: `${name}/auto-${++autoId}`, data }) },
        ...query([]),
      }
    },
  }
  return { docs, added, db, reset: () => { docs.clear(); added.length = 0; autoId = 0 } }
})

const TOKEN = 'sys-token-SECRET-123'
const actor = vi.hoisted(() => ({ value: { email: 'a@x.com', role: 'admin', isAdmin: true, isHr: true } as Data }))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => 'SERVER_TIME' } }))
vi.mock('firebase-functions/params', () => ({ defineSecret: () => ({ value: () => TOKEN }) }))
vi.mock('firebase-functions/v2/https', () => ({
  onCall: (_options: unknown, handler: unknown) => handler,
  HttpsError: class extends Error { constructor(readonly code: string, message: string) { super(message) } },
}))
vi.mock('./hr/auth', () => ({ requireActor: async () => actor.value }))

import { clearPageTokenCache } from './metaToken'
import { metaCampaigns, runMetaCampaigns } from './metaCampaigns'

const graph = createGraphFake()
const realFetch = globalThis.fetch
// The shared fake has no /act_x/campaigns, /act_x GET with fields or POST /act_x route, so those are answered here; the rest goes to the fake.
const local = { account: {} as Data, page: {} as Data | Error, campaigns: [] as unknown[][], posts: [] as Array<{ body: unknown; url: string }>, campaignFields: [] as string[], stores: 'rupees' as 'rupees' | 'minor' | 'ignore', postError: null as null | { code: number } }
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const stubFetch = async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input))
  const path = url.pathname
  const fields = url.searchParams.get('fields') ?? ''
  if (/\/act_1$/.test(path) && init?.method === 'POST') {
    local.posts.push({ body: JSON.parse(String(init.body)), url: String(input) })
    if (local.postError) return json(400, { error: { message: `denied ${url.searchParams.get('access_token')}`, code: local.postError.code } })
    const sent = Number((local.posts.at(-1)?.body as Data).spend_cap)
    // stores: rupees = Meta took whole units, minor = it took our number as paise, ignore = nothing changed.
    if (local.stores === 'rupees') local.account = { ...local.account, spend_cap: String(sent * 100) }
    if (local.stores === 'minor') local.account = { ...local.account, spend_cap: String(sent) }
    return json(200, { success: true })
  }
  if (/\/act_1$/.test(path)) return json(200, local.account)
  if (/\/555$/.test(path) && fields === 'leadgen_tos_accepted') return local.page instanceof Error ? json(400, { error: { message: 'nope', code: 100 } }) : json(200, local.page)
  if (/\/act_1\/campaigns$/.test(path)) {
    local.campaignFields.push(fields)
    const index = Number(url.searchParams.get('page') ?? 0)
    const next = index + 1 < local.campaigns.length ? `${url.origin}${path}?page=${index + 1}` : undefined
    return json(200, { data: local.campaigns[index] ?? [], ...(next ? { paging: { next } } : {}) })
  }
  return realFetch(input, init)
}

beforeAll(() => graph.start())
afterAll(() => graph.stop())
beforeEach(() => {
  fake.reset()
  graph.reset()
  clearPageTokenCache()
  Object.assign(local, { account: {}, page: {}, campaigns: [], posts: [], campaignFields: [], stores: 'rupees', postError: null })
  actor.value = { email: 'a@x.com', role: 'admin', isAdmin: true, isHr: true }
  vi.stubGlobal('fetch', stubFetch)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  fake.docs.set('shared_documents/crm_settings', { doc: { meta: { adAccountId: 'act_1', pageId: '555' } } })
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

const NOW = new Date('2026-03-10T06:00:00Z')
const run = (data: Data) => runMetaCampaigns(fake.db as never, actor.value as never, data, TOKEN, graph.base, NOW)
const call = metaCampaigns as unknown as (request: { data: Data }) => Promise<Data>

const campaign = {
  id: 'c1', name: 'Camp', status: 'ACTIVE', effective_status: 'ACTIVE', objective: 'OUTCOME_LEADS', daily_budget: '150000',
  adsets: { data: [{ id: 's1', name: 'Set', status: 'ACTIVE', effective_status: 'ACTIVE', daily_budget: '50000', ads: { data: [{ id: 'a1', name: 'Ad1', status: 'ACTIVE', effective_status: 'ACTIVE' }, { id: 'a2', name: 'Ad2', status: 'PAUSED', effective_status: 'PAUSED' }] } }] },
}

describe('access', () => {
  it('gates on mayRunAdSync and rejects unknown actions', async () => {
    await expect(call({ data: { action: 'nope' } })).rejects.toMatchObject({ code: 'invalid-argument' })
    actor.value = { email: 'm@x.com', role: 'manager' }
    await expect(call({ data: { action: 'health' } })).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it('needs an ad account', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { meta: {} } })
    await expect(run({ action: 'health' })).rejects.toMatchObject({ code: 'failed-precondition', message: 'Set the ad account in Settings first' })
  })
})

describe('health', () => {
  it('maps the account and page fields', async () => {
    local.account = { account_status: 1, currency: 'INR', timezone_name: 'Asia/Kolkata', funding_source_details: { id: '9' }, disable_reason: 0, spend_cap: '500000', amount_spent: '12345' }
    local.page = { leadgen_tos_accepted: true }
    expect(await run({ action: 'health' })).toEqual({ accountStatus: 1, active: true, currency: 'INR', timezone: 'Asia/Kolkata', hasFunding: true, spendCap: 5000, amountSpent: 123.45, tosAccepted: true, disableReason: 0 })
  })
  it('tosAccepted is null when the page field errors; no funding and no cap are reported', async () => {
    local.account = { account_status: 2, currency: 'INR', timezone_name: 'Asia/Kolkata', spend_cap: '0', amount_spent: '0' }
    local.page = new Error('x')
    expect(await run({ action: 'health' })).toMatchObject({ active: false, hasFunding: false, spendCap: null, tosAccepted: null })
  })
  it('maps #200 and #10 to permission-denied without the token', async () => {
    for (const code of [200, 10]) {
      vi.stubGlobal('fetch', async () => json(403, { error: { message: `bad ${TOKEN}`, code } }))
      const error = await run({ action: 'health' }).catch(e => e as Error)
      expect(error).toMatchObject({ code: 'permission-denied', message: 'Meta did not allow this. Check the ad account is assigned to the CRM system user' })
      expect((error as Error).message).not.toContain(TOKEN)
    }
  })
})

describe('tree', () => {
  it('rolls Firestore stats up ad -> adset -> campaign for 7d, in rupees, inside the IST window only', async () => {
    local.campaigns = [[campaign]]
    fake.docs.set('meta_ad_stats/2026-03-09_a1', { date: '2026-03-09', adId: 'a1', spend: 300, metaLeads: 3 })
    fake.docs.set('meta_ad_stats/2026-03-10_a1', { date: '2026-03-10', adId: 'a1', spend: 100, metaLeads: 1 })
    fake.docs.set('meta_ad_stats/2026-03-10_a2', { date: '2026-03-10', adId: 'a2', spend: 50, metaLeads: 0 })
    fake.docs.set('meta_ad_stats/2026-02-01_a1', { date: '2026-02-01', adId: 'a1', spend: 999, metaLeads: 9 })
    const result = (await run({ action: 'tree', range: '7d' })) as { campaigns: Data[] }
    const [top] = result.campaigns as Array<Data & { adsets: Array<Data & { ads: Data[] }> }>
    expect(top).toMatchObject({ id: 'c1', dailyBudget: 1500, lifetimeBudget: null, spend: 450, leads: 4, cpl: 112.5 })
    expect(top.adsets[0]).toMatchObject({ dailyBudget: 500, spend: 450, leads: 4 })
    expect(top.adsets[0].ads).toMatchObject([{ id: 'a1', spend: 400, leads: 4, cpl: 100 }, { id: 'a2', spend: 50, leads: 0, cpl: null }])
  })
  it('follows paging.next and requests the campaign fields', async () => {
    local.campaigns = [[{ id: 'c1', name: 'A' }], [{ id: 'c2', name: 'B' }]]
    const result = (await run({ action: 'tree', range: '30d' })) as { campaigns: Data[] }
    expect(result.campaigns.map(c => c.id)).toEqual(['c1', 'c2'])
    expect(local.campaignFields[0]).toContain('adsets.limit(100){')
    expect(local.campaignFields[0]).toContain('ads.limit(100){')
  })
  it('today reads live insights and counts a lead once', async () => {
    local.campaigns = [[campaign]]
    graph.set('insights', { data: [{ ad_id: 'a1', spend: '80.5', actions: [{ action_type: 'lead', value: '2' }, { action_type: 'onsite_conversion.lead_grouped', value: '2' }, { action_type: 'link_click', value: '40' }] }] })
    fake.docs.set('meta_ad_stats/2026-03-10_a1', { date: '2026-03-10', adId: 'a1', spend: 1, metaLeads: 1 })
    const result = (await run({ action: 'tree', range: 'today' })) as { campaigns: Data[] }
    expect(result.campaigns[0]).toMatchObject({ spend: 80.5, leads: 2, cpl: 40.25 })
    expect(graph.requests.find(r => r.path.endsWith('/insights'))?.query).toMatchObject({ level: 'ad', date_preset: 'today', fields: 'ad_id,spend,actions' })
  })
  it('rejects a bad range', async () => {
    await expect(run({ action: 'tree', range: 'year' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})

describe('setSpendCap', () => {
  beforeEach(() => { local.account = { account_status: 1, currency: 'INR', spend_cap: '100000', amount_spent: '0' } })
  it('is admin only', async () => {
    actor.value = { email: 'm@x.com', role: 'manager' }
    await expect(run({ action: 'setSpendCap', amount: 5000, confirm: true })).rejects.toMatchObject({ code: 'permission-denied' })
    expect(local.posts).toEqual([])
  })
  it('asks for confirmation first and does not POST', async () => {
    const result = (await run({ action: 'setSpendCap', amount: 5000 })) as { needsConfirm: boolean; money: string }
    expect(result.needsConfirm).toBe(true)
    expect(result.money).toContain('5,000')
    expect(local.posts).toEqual([])
    expect(fake.added).toEqual([])
  })
  it('POSTs rupees once and audits; 0 removes the cap', async () => {
    expect(await run({ action: 'setSpendCap', amount: 5000, confirm: true })).toEqual({ applied: true, spendCap: 5000, verified: 'rupees' })
    expect(local.posts.map(p => p.body)).toEqual([{ spend_cap: 5000 }])
    expect(fake.added[0].path).toMatch(/^meta_audit\//)
    expect(fake.added[0].data).toMatchObject({ action: 'setSpendCap', by: 'a@x.com', before: 1000, after: 5000, result: 'ok' })
    await run({ action: 'setSpendCap', amount: 0, confirm: true })
    expect(local.posts[1].body).toEqual({ spend_cap: 0 })
  })
  it('a failed POST is audited, not retried and not leaking the token', async () => {
    local.postError = { code: 200 }
    const error = await run({ action: 'setSpendCap', amount: 5000, confirm: true }).catch(e => e as Error)
    expect(error).toMatchObject({ code: 'permission-denied' })
    expect(local.posts).toHaveLength(1)
    expect(JSON.stringify(fake.added)).not.toContain(TOKEN)
    expect(fake.added[0].data).toMatchObject({ result: 'error' })
  })
  it('minor: re-POSTs amount*100 once, audits both writes', async () => {
    local.stores = 'minor'
    expect(await run({ action: 'setSpendCap', amount: 5000, confirm: true })).toEqual({ applied: true, spendCap: 5000, verified: 'minor' })
    expect(local.posts.map(p => p.body)).toEqual([{ spend_cap: 5000 }, { spend_cap: 500000 }])
    expect(fake.added.map(a => a.data.sent)).toEqual([5000, 500000])
  })
  it('minor that still does not stick is a mismatch and is not corrected twice', async () => {
    local.stores = 'minor'
    const first = stubFetch
    let posts = 0
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST' && ++posts === 2) local.stores = 'ignore'
      return first(input, init)
    })
    await expect(run({ action: 'setSpendCap', amount: 5000, confirm: true })).rejects.toMatchObject({ code: 'failed-precondition', message: 'Meta stored a different cap; check it in Ads Manager' })
    expect(local.posts).toHaveLength(2)
    expect(fake.added.at(-1)?.data).toMatchObject({ result: 'error' })
  })
  it('mismatch: audits an error and does not re-POST', async () => {
    local.stores = 'ignore'
    await expect(run({ action: 'setSpendCap', amount: 5000, confirm: true })).rejects.toMatchObject({ code: 'failed-precondition', message: 'Meta stored a different cap; check it in Ads Manager' })
    expect(local.posts).toHaveLength(1)
    expect(fake.added).toHaveLength(1)
    expect(fake.added[0].data).toMatchObject({ result: 'error' })
  })
  it('role is matched case-insensitively', async () => {
    actor.value = { email: 'a@x.com', role: ' Admin ' }
    expect(await run({ action: 'setSpendCap', amount: 5000 })).toMatchObject({ needsConfirm: true })
  })
  it('rejects a fractional amount', async () => {
    await expect(run({ action: 'setSpendCap', amount: 10.5, confirm: true })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('minor: re-POSTs amount*100 once, audits both writes', async () => {
    local.stores = 'minor'
    expect(await run({ action: 'setSpendCap', amount: 5000, confirm: true })).toEqual({ applied: true, spendCap: 5000, verified: 'minor' })
    expect(local.posts.map(p => p.body)).toEqual([{ spend_cap: 5000 }, { spend_cap: 500000 }])
    expect(fake.added.map(a => a.data.sent)).toEqual([5000, 500000])
  })
  it('minor that still does not stick is a mismatch and is not corrected twice', async () => {
    local.stores = 'minor'
    const first = stubFetch
    let posts = 0
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST' && ++posts === 2) local.stores = 'ignore'
      return first(input, init)
    })
    await expect(run({ action: 'setSpendCap', amount: 5000, confirm: true })).rejects.toMatchObject({ code: 'failed-precondition', message: 'Meta stored a different cap; check it in Ads Manager' })
    expect(local.posts).toHaveLength(2)
    expect(fake.added.at(-1)?.data).toMatchObject({ result: 'error' })
  })
  it('mismatch: audits an error and does not re-POST', async () => {
    local.stores = 'ignore'
    await expect(run({ action: 'setSpendCap', amount: 5000, confirm: true })).rejects.toMatchObject({ code: 'failed-precondition', message: 'Meta stored a different cap; check it in Ads Manager' })
    expect(local.posts).toHaveLength(1)
    expect(fake.added).toHaveLength(1)
    expect(fake.added[0].data).toMatchObject({ result: 'error' })
  })
  it('role is matched case-insensitively', async () => {
    actor.value = { email: 'a@x.com', role: ' Admin ' }
    expect(await run({ action: 'setSpendCap', amount: 5000 })).toMatchObject({ needsConfirm: true })
  })
  it('rejects a fractional amount', async () => {
    await expect(run({ action: 'setSpendCap', amount: 10.5, confirm: true })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('rejects a negative amount', async () => {
    await expect(run({ action: 'setSpendCap', amount: -1, confirm: true })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})
