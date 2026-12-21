import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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

// Shaped like a real long-lived token so encoded forms differ from the raw one.
const TOKEN = vi.hoisted(() => 'EAABsbCS1iHgBAKZC+tok/en=ZDZD')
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
import { budgetRupees, buildTree, healthOf, leadsOfActions, rangeOf, statsByAd } from './metaCampaignsLib'

const BASE = 'https://graph.test/v23.0'
type Failure = { status: number; code: number; message?: string }
// Every Graph route the module touches is answered here, so each request (and its token) is visible.
const local = {
  account: {} as Data,
  page: {} as Data,
  pageFail: null as null | Failure,
  accountFail: null as null | Failure,
  campaignsFail: null as null | Failure,
  postFail: null as null | Failure,
  campaigns: [] as unknown[][],
  campaignsLoop: false,
  insights: [] as unknown[][],
  posts: [] as Data[],
  requests: [] as Array<{ method: string; path: string; url: string }>,
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
// Meta can echo the request URL back in an error; send the token raw and encoded.
const failWith = (failure: Failure) => json(failure.status, { error: { message: failure.message ?? `bad ${TOKEN} ${encodeURIComponent(TOKEN)} access_token=${encodeURIComponent(TOKEN)}`, code: failure.code, error_user_msg: `user ${TOKEN}` } })
const paged = (sets: unknown[][], url: URL, loop: boolean) => {
  const index = Number(url.searchParams.get('page') ?? 0)
  const more = loop || index + 1 < sets.length
  const next = more ? `${url.origin}${url.pathname}?page=${index + 1}&access_token=${encodeURIComponent(TOKEN)}` : undefined
  return json(200, { ...(sets[index] === undefined && loop ? {} : { data: sets[index] ?? [] }), ...(next ? { paging: { next } } : {}) })
}
const stubFetch = async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input))
  const path = url.pathname.replace('/v23.0', '')
  const method = init?.method ?? 'GET'
  const fields = url.searchParams.get('fields') ?? ''
  local.requests.push({ method, path, url: String(input) })
  if (path === '/act_1' && method === 'POST') {
    local.posts.push(JSON.parse(String(init?.body)) as Data)
    if (local.postFail) return failWith(local.postFail)
    // Emulates Meta taking whole rupees and reading back minor units.
    local.account = { ...local.account, spend_cap: String(Number((local.posts.at(-1) as Data).spend_cap) * 100) }
    return json(200, { success: true })
  }
  if (path === '/act_1') return local.accountFail ? failWith(local.accountFail) : json(200, local.account)
  if (path === '/555' && fields === 'access_token') return json(200, { access_token: 'PAGE-TOK' })
  if (path === '/555') return local.pageFail ? failWith(local.pageFail) : json(200, local.page)
  if (path === '/act_1/campaigns') return local.campaignsFail ? failWith(local.campaignsFail) : paged(local.campaigns, url, local.campaignsLoop)
  if (path === '/act_1/insights') return paged(local.insights, url, false)
  return json(404, { error: { message: 'no route', code: 100 } })
}

const logs: unknown[][] = []
beforeEach(() => {
  fake.reset()
  clearPageTokenCache()
  Object.assign(local, { account: {}, page: {}, pageFail: null, accountFail: null, campaignsFail: null, postFail: null, campaigns: [], campaignsLoop: false, insights: [], posts: [], requests: [] })
  actor.value = { email: 'a@x.com', role: 'admin', isAdmin: true, isHr: true }
  logs.length = 0
  vi.stubGlobal('fetch', stubFetch)
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { logs.push(args) })
  fake.docs.set('shared_documents/crm_settings', { doc: { meta: { adAccountId: 'act_1', pageId: '555' }, permissions: { marketingRoles: ['marketing'] } } })
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

const NOW = new Date('2026-03-10T06:00:00Z')
const run = (data: Data, now = NOW) => runMetaCampaigns(fake.db as never, actor.value as never, data, TOKEN, BASE, now)
const call = metaCampaigns as unknown as (request: { data: Data }) => Promise<Data>
const leakForms = [TOKEN, encodeURIComponent(TOKEN), new URLSearchParams({ t: TOKEN }).toString().slice(2)]
const expectNoLeak = (value: unknown) => {
  const dump = value instanceof Error ? `${value.message} ${JSON.stringify(value)}` : JSON.stringify(value)
  for (const form of leakForms) expect(dump).not.toContain(form)
}
const expectNoLeakAnywhere = (error?: unknown) => {
  if (error !== undefined) expectNoLeak(error)
  expectNoLeak(fake.added)
  for (const line of logs) expectNoLeak(line.map(item => (item instanceof Error ? item.message : item)))
}
type Tree = { from: string; to: string; campaigns: Array<Data & { adsets: Array<Data & { ads: Data[] }> }> }
const tree = async (range: string, now = NOW) => (await run({ action: 'tree', range }, now)) as Tree
const ad = (id: string, extra: Data = {}) => ({ id, name: id, status: 'ACTIVE', effective_status: 'ACTIVE', ...extra })

describe('access gate (callable)', () => {
  it.each([
    ['executive', 'permission-denied'],
    ['', 'permission-denied'],
    ['   ', 'permission-denied'],
    ['Admin', 'permission-denied'],
    ['ADMIN', 'permission-denied'],
    ['Marketing', 'permission-denied'],
  ])('role %j is denied before any Graph call', async (role, code) => {
    actor.value = { email: 'x@x.com', role }
    await expect(call({ data: { action: 'health' } })).rejects.toMatchObject({ code })
    expect(local.requests).toEqual([])
  })
  it('a marketingRoles role may read health and tree', async () => {
    actor.value = { email: 'm@x.com', role: 'marketing' }
    local.account = { account_status: 1 }
    await expect(call({ data: { action: 'health' } })).resolves.toMatchObject({ active: true })
    await expect(call({ data: { action: 'tree', range: '7d' } })).resolves.toMatchObject({ campaigns: [] })
  })
  it('an empty-string marketingRoles entry does not admit an empty role', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { meta: { adAccountId: 'act_1' }, permissions: { marketingRoles: ['', ' '] } } })
    actor.value = { email: 'x@x.com', role: '' }
    await expect(call({ data: { action: 'health' } })).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it('missing permissions block: only admin gets in', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { meta: { adAccountId: 'act_1' } } })
    actor.value = { email: 'm@x.com', role: 'marketing' }
    await expect(call({ data: { action: 'health' } })).rejects.toMatchObject({ code: 'permission-denied' })
    actor.value = { email: 'a@x.com', role: 'admin' }
    await expect(call({ data: { action: 'health' } })).resolves.toMatchObject({ accountStatus: 0 })
  })
  it.each(['marketing', 'executive', ''])('setSpendCap is denied for role %j, with no Graph call, POST or audit', async role => {
    fake.docs.set('shared_documents/crm_settings', { doc: { meta: { adAccountId: 'act_1' }, permissions: { marketingRoles: ['marketing', 'Admin'] } } })
    actor.value = { email: 'x@x.com', role }
    await expect(call({ data: { action: 'setSpendCap', amount: 5000, confirm: true } })).rejects.toMatchObject({ code: 'permission-denied' })
    expect(local.posts).toEqual([])
    expect(local.requests).toEqual([])
    expect(fake.added).toEqual([])
  })
  it('null request.data is treated as an unknown action', async () => {
    await expect((metaCampaigns as unknown as (r: { data: unknown }) => Promise<unknown>)({ data: null })).rejects.toMatchObject({ code: 'invalid-argument', message: 'Unknown action' })
  })
})

describe('input validation', () => {
  it.each([[{}], [{ action: 'HEALTH' }], [{ action: 42 }], [{ action: 'pause' }], [{ action: null }]])('unknown action %j is invalid-argument with no Graph call', async data => {
    await expect(run(data as Data)).rejects.toMatchObject({ code: 'invalid-argument', message: 'Unknown action' })
    expect(local.requests).toEqual([])
  })
  it.each([[undefined], [''], ['year'], ['7D'], ['7'], [7], [null], [['7d']]])('range %j is invalid-argument with no Graph call', async range => {
    await expect(run({ action: 'tree', range })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(local.requests).toEqual([])
  })
  it('a padded range is trimmed and accepted', async () => {
    await expect(tree(' 7d ')).resolves.toMatchObject({ campaigns: [] })
  })
  // BUG: text(data.range, 5) slices to 5 chars before comparing, and 'today' is exactly 5, so any 'today…' string passes.
  it('a garbage range that starts with "today" is rejected', async () => {
    await expect(run({ action: 'tree', range: 'todayDROP' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('action and range are checked before the ad account', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { meta: {} } })
    await expect(run({ action: 'tree', range: 'bad' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})

describe('errors', () => {
  it.each(['health', 'tree', 'setSpendCap'])('%s without an ad account is failed-precondition and calls nothing', async action => {
    fake.docs.set('shared_documents/crm_settings', { doc: { meta: { adAccountId: 'not-an-account' } } })
    await expect(run({ action, range: '7d', amount: 10, confirm: true })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(local.requests).toEqual([])
  })
  it.each([200, 10])('Graph #%i maps to permission-denied with a fixed message', async code => {
    local.accountFail = { status: 403, code }
    const error = await run({ action: 'health' }).catch(e => e as Error)
    expect(error).toMatchObject({ code: 'permission-denied', message: 'Meta did not allow this. Check the ad account is assigned to the CRM system user' })
    expectNoLeakAnywhere(error)
  })
  it.each([[190, 401], [100, 400], [4, 429], [2, 500], [0, 502]])('Graph #%i (HTTP %i) maps to unavailable, scrubbed', async (code, status) => {
    local.accountFail = { status, code }
    const error = await run({ action: 'health' }).catch(e => e as Error)
    if (code === 190) expect(error).toMatchObject({ code: 'failed-precondition', message: 'The Meta access token has expired or was revoked. Reconnect Meta in Settings.' })
    else {
      expect(error).toMatchObject({ code: 'unavailable' })
      expect(error.message).toMatch(/^Meta: /)
    }
    expectNoLeakAnywhere(error)
  })
  it('a tree campaigns failure is unavailable and scrubbed', async () => {
    local.campaignsFail = { status: 400, code: 100 }
    const error = await run({ action: 'tree', range: '30d' }).catch(e => e as Error)
    expect(error).toMatchObject({ code: 'unavailable' })
    expectNoLeakAnywhere(error)
  })
  it('a network failure is unavailable and scrubbed', async () => {
    vi.stubGlobal('fetch', async (input: string | URL | Request) => { throw new TypeError(`fetch failed for ${String(input)}`) })
    const error = await run({ action: 'health' }).catch(e => e as Error)
    expect(error).toMatchObject({ code: 'unavailable' })
    expectNoLeakAnywhere(error)
  })
  it('a paging.next to a foreign host is unavailable, and the token is never sent there', async () => {
    const hosts: string[] = []
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input))
      hosts.push(url.host)
      if (url.pathname.endsWith('/campaigns')) return json(200, { data: [ad('c1')], paging: { next: 'https://evil.test/x' } })
      return stubFetch(input, init)
    })
    await expect(run({ action: 'tree', range: '30d' })).rejects.toMatchObject({ code: 'unavailable' })
    expect(hosts).not.toContain('evil.test')
  })
})

describe('health', () => {
  it('returns the documented shape, minor units / 100', async () => {
    local.account = { account_status: 1, currency: 'INR', timezone_name: 'Asia/Kolkata', funding_source_details: { id: '1', type: 1 }, disable_reason: 0, spend_cap: '500050', amount_spent: '12345' }
    local.page = { leadgen_tos_accepted: true }
    expect(await run({ action: 'health' })).toEqual({ accountStatus: 1, active: true, currency: 'INR', timezone: 'Asia/Kolkata', hasFunding: true, spendCap: 5000.5, amountSpent: 123.45, tosAccepted: true, disableReason: 0 })
  })
  it('an all-empty account reads as inactive, no cap, nothing spent', async () => {
    expect(await run({ action: 'health' })).toEqual({ accountStatus: 0, active: false, currency: '', timezone: '', hasFunding: false, spendCap: null, amountSpent: 0, tosAccepted: null, disableReason: 0 })
  })
  it.each([[{}], [null], ['VISA ****1234'], [[]], [0]])('funding_source_details %j is not funding', async funding => {
    local.account = { account_status: 1, funding_source_details: funding }
    expect(await run({ action: 'health' })).toMatchObject({ hasFunding: false })
  })
  it.each([[2, false], [101, false], ['1', true]])('account_status %j gives active %j', async (status, active) => {
    local.account = { account_status: status }
    expect(await run({ action: 'health' })).toMatchObject({ active })
  })
  it.each([['0', null], [0, null], ['abc', null], ['-100', null], [100, 1], ['1', 0.01]])('spend_cap %j reads as %j', async (cap, spendCap) => {
    local.account = { spend_cap: cap }
    expect(await run({ action: 'health' })).toMatchObject({ spendCap })
  })
  it('a Page TOS read error gives tosAccepted null and the rest still returns', async () => {
    local.account = { account_status: 1 }
    local.pageFail = { status: 400, code: 100 }
    expect(await run({ action: 'health' })).toMatchObject({ active: true, tosAccepted: null })
    expectNoLeakAnywhere()
  })
  it('a Page TOS that needs a Page token is retried with the exchanged token', async () => {
    let first = true
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/555') && url.searchParams.get('fields') === 'leadgen_tos_accepted' && first) {
        first = false
        return json(400, { error: { message: '(#190) This method must be called with a Page Access Token', code: 190 } })
      }
      return stubFetch(input, init)
    })
    local.page = { leadgen_tos_accepted: false }
    expect(await run({ action: 'health' })).toMatchObject({ tosAccepted: false })
  })
  it.each([['yes'], [1], [null]])('a non-boolean leadgen_tos_accepted %j is null', async tos => {
    local.page = { leadgen_tos_accepted: tos }
    expect(await run({ action: 'health' })).toMatchObject({ tosAccepted: null })
  })
  it('a non-numeric page id skips the TOS read', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { meta: { adAccountId: 'act_1', pageId: 'my-page' } } })
    expect(await run({ action: 'health' })).toMatchObject({ tosAccepted: null })
    expect(local.requests.map(r => r.path)).toEqual(['/act_1'])
  })
})

describe('tree: Graph paging and shape', () => {
  it('a paging.next that never ends stops at 10 pages', async () => {
    local.campaignsLoop = true
    local.campaigns = Array.from({ length: 30 }, (_, index) => [ad(`c${index}`)])
    const result = await tree('30d')
    expect(local.requests.filter(r => r.path === '/act_1/campaigns')).toHaveLength(10)
    expect(result.campaigns).toHaveLength(10)
  })
  it('a page with no data key is skipped, later pages still read', async () => {
    local.campaignsLoop = true
    local.campaigns = [[ad('c1')]]
    // index 1+ have no data key at all; the loop still stops at 10
    const result = await tree('30d')
    expect(result.campaigns.map(c => c.id)).toEqual(['c1'])
  })
  it('an empty first page gives no campaigns', async () => {
    local.campaigns = [[]]
    expect((await tree('7d')).campaigns).toEqual([])
  })
  it('the campaigns read uses the CRM token on every page', async () => {
    local.campaigns = [[ad('c1')], [ad('c2')]]
    await tree('30d')
    const reads = local.requests.filter(r => r.path === '/act_1/campaigns')
    expect(reads).toHaveLength(2)
    for (const read of reads) expect(new URL(read.url).searchParams.get('access_token')).toBe(TOKEN)
  })
  it('campaigns with no adsets, adsets with no ads, {data: []} and missing all roll up to zero', async () => {
    local.campaigns = [[
      ad('c-missing'),
      { ...ad('c-empty'), adsets: { data: [] } },
      { ...ad('c-nulladsets'), adsets: null },
      { ...ad('c-sets'), adsets: { data: [{ ...ad('s-missing') }, { ...ad('s-empty'), ads: { data: [] } }, { ...ad('s-weird'), ads: { data: 'x' } }] } },
    ]]
    const result = await tree('7d')
    expect(result.campaigns.map(c => [c.id, c.adsets.length, c.spend, c.leads, c.cpl])).toEqual([
      ['c-missing', 0, 0, 0, null], ['c-empty', 0, 0, 0, null], ['c-nulladsets', 0, 0, 0, null], ['c-sets', 3, 0, 0, null],
    ])
    expect(result.campaigns[3].adsets.map(s => s.ads)).toEqual([[], [], []])
  })
  it.each(['DISAPPROVED', 'WITH_ISSUES', 'ADSET_PAUSED', 'CAMPAIGN_PAUSED', 'IN_PROCESS'])('effective_status %s passes through unchanged and still counts spend', async status => {
    local.campaigns = [[{ ...ad('c1'), adsets: { data: [{ ...ad('s1'), ads: { data: [ad('a1', { effective_status: status, status: 'ACTIVE' })] } }] } }]]
    fake.docs.set('meta_ad_stats/2026-03-10_a1', { date: '2026-03-10', adId: 'a1', spend: 10, metaLeads: 1 })
    const result = await tree('7d')
    expect(result.campaigns[0].adsets[0].ads[0]).toMatchObject({ status: 'ACTIVE', effectiveStatus: status, spend: 10 })
    expect(result.campaigns[0]).toMatchObject({ spend: 10, leads: 1 })
  })
  it.each([['150000', 1500], [150000, 1500], ['0', null], [0, null], [undefined, null], ['', null], ['abc', null], ['-500', null], ['1', 0.01], [null, null]])('budget %j becomes %j', async (budget, rupees) => {
    local.campaigns = [[{ ...ad('c1'), daily_budget: budget, lifetime_budget: budget, adsets: { data: [{ ...ad('s1'), daily_budget: budget }] } }]]
    const [top] = (await tree('7d')).campaigns
    expect(top).toMatchObject({ dailyBudget: rupees, lifetimeBudget: rupees })
    expect(top.adsets[0]).toMatchObject({ dailyBudget: rupees, lifetimeBudget: null })
  })
  it('a campaign with a lifetime budget only keeps dailyBudget null', async () => {
    local.campaigns = [[{ ...ad('c1'), daily_budget: '0', lifetime_budget: '9900000' }]]
    expect((await tree('7d')).campaigns[0]).toMatchObject({ dailyBudget: null, lifetimeBudget: 99000 })
  })
})

describe('tree: stats', () => {
  const oneAd = (ids = ['a1']) => [[{ ...ad('c1'), adsets: { data: [{ ...ad('s1'), ads: { data: ids.map(id => ad(id)) } }] } }]]
  it('7d and 30d read meta_ad_stats only, never live insights', async () => {
    local.campaigns = oneAd()
    await tree('7d')
    await tree('30d')
    expect(local.requests.some(r => r.path.endsWith('/insights'))).toBe(false)
  })
  it('duplicate stat docs for the same ad and day are summed (state: no dedupe by date)', async () => {
    local.campaigns = oneAd()
    fake.docs.set('meta_ad_stats/2026-03-10_a1', { date: '2026-03-10', adId: 'a1', spend: 100, metaLeads: 1 })
    fake.docs.set('meta_ad_stats/dup-2026-03-10_a1', { date: '2026-03-10', adId: 'a1', spend: 100, metaLeads: 1 })
    expect((await tree('7d')).campaigns[0]).toMatchObject({ spend: 200, leads: 2 })
  })
  it('stats for ads not in the tree are ignored, not added to any total', async () => {
    local.campaigns = oneAd()
    fake.docs.set('meta_ad_stats/2026-03-10_a1', { date: '2026-03-10', adId: 'a1', spend: 100, metaLeads: 1 })
    fake.docs.set('meta_ad_stats/2026-03-10_gone', { date: '2026-03-10', adId: 'deleted-ad', spend: 900, metaLeads: 9 })
    const result = await tree('7d')
    expect(result.campaigns).toHaveLength(1)
    expect(result.campaigns[0]).toMatchObject({ spend: 100, leads: 1 })
  })
  it('spend and metaLeads as strings are parsed; junk and missing are 0', async () => {
    local.campaigns = oneAd(['a1', 'a2', 'a3'])
    fake.docs.set('meta_ad_stats/1', { date: '2026-03-10', adId: 'a1', spend: '120.75', metaLeads: '3' })
    fake.docs.set('meta_ad_stats/2', { date: '2026-03-10', adId: 'a2', spend: '1,200', metaLeads: 'many' })
    fake.docs.set('meta_ad_stats/3', { date: '2026-03-10', adId: 'a3' })
    const ads = (await tree('7d')).campaigns[0].adsets[0].ads
    expect(ads.map(a => [a.spend, a.leads])).toEqual([[120.75, 3], [0, 0], [0, 0]])
  })
  it('a stat doc with no adId or a numeric adId is dropped', async () => {
    local.campaigns = oneAd(['123'])
    fake.docs.set('meta_ad_stats/1', { date: '2026-03-10', spend: 50, metaLeads: 1 })
    fake.docs.set('meta_ad_stats/2', { date: '2026-03-10', adId: 123, spend: 50, metaLeads: 1 })
    expect((await tree('7d')).campaigns[0]).toMatchObject({ spend: 0, leads: 0 })
  })
  it('7d: one second before IST midnight the window is 03-03..03-09', async () => {
    local.campaigns = oneAd()
    fake.docs.set('meta_ad_stats/a', { date: '2026-03-02', adId: 'a1', spend: 1, metaLeads: 0 })
    fake.docs.set('meta_ad_stats/b', { date: '2026-03-03', adId: 'a1', spend: 10, metaLeads: 0 })
    fake.docs.set('meta_ad_stats/c', { date: '2026-03-09', adId: 'a1', spend: 100, metaLeads: 0 })
    fake.docs.set('meta_ad_stats/d', { date: '2026-03-10', adId: 'a1', spend: 1000, metaLeads: 0 })
    const result = await tree('7d', new Date('2026-03-09T18:29:59Z'))
    expect(result).toMatchObject({ from: '2026-03-03', to: '2026-03-09' })
    expect(result.campaigns[0].spend).toBe(110)
  })
  it('7d: at IST midnight the window moves to 03-04..03-10', async () => {
    local.campaigns = oneAd()
    fake.docs.set('meta_ad_stats/b', { date: '2026-03-03', adId: 'a1', spend: 10, metaLeads: 0 })
    fake.docs.set('meta_ad_stats/c', { date: '2026-03-04', adId: 'a1', spend: 100, metaLeads: 0 })
    fake.docs.set('meta_ad_stats/d', { date: '2026-03-10', adId: 'a1', spend: 1000, metaLeads: 0 })
    const result = await tree('7d', new Date('2026-03-09T18:30:00Z'))
    expect(result).toMatchObject({ from: '2026-03-04', to: '2026-03-10' })
    expect(result.campaigns[0].spend).toBe(1100)
  })
  it('30d spans 30 IST days including today', async () => {
    expect(await tree('30d')).toMatchObject({ from: '2026-02-09', to: '2026-03-10' })
  })
  it('cpl with fractional spend rounds to paise at every level, null when leads = 0', async () => {
    local.campaigns = oneAd(['a1', 'a2', 'a3'])
    fake.docs.set('meta_ad_stats/1', { date: '2026-03-10', adId: 'a1', spend: 100.1, metaLeads: 3 })
    fake.docs.set('meta_ad_stats/2', { date: '2026-03-10', adId: 'a2', spend: 0.2, metaLeads: 0 })
    fake.docs.set('meta_ad_stats/3', { date: '2026-03-10', adId: 'a3', spend: 0, metaLeads: 0 })
    const [top] = (await tree('7d')).campaigns
    expect(top.adsets[0].ads.map(a => a.cpl)).toEqual([33.37, null, null])
    expect(top).toMatchObject({ spend: 100.3, leads: 3, cpl: 33.43 })
  })
  it('spend with no leads gives cpl null, not Infinity', async () => {
    local.campaigns = oneAd()
    fake.docs.set('meta_ad_stats/1', { date: '2026-03-10', adId: 'a1', spend: 500, metaLeads: 0 })
    expect((await tree('7d')).campaigns[0]).toMatchObject({ spend: 500, leads: 0, cpl: null })
  })
})

describe('tree: today (live insights)', () => {
  const oneAd = [[{ ...ad('c1'), adsets: { data: [{ ...ad('s1'), ads: { data: [ad('a1'), ad('a2')] } }] } }]]
  it('ignores meta_ad_stats and reads insights for today', async () => {
    local.campaigns = oneAd
    fake.docs.set('meta_ad_stats/1', { date: '2026-03-10', adId: 'a1', spend: 999, metaLeads: 9 })
    local.insights = [[{ ad_id: 'a1', spend: '12.5', actions: [] }]]
    const result = await tree('today')
    expect(result).toMatchObject({ from: '2026-03-10', to: '2026-03-10' })
    expect(result.campaigns[0]).toMatchObject({ spend: 12.5, leads: 0, cpl: null })
    const read = local.requests.find(r => r.path === '/act_1/insights')
    expect(new URL(read!.url).searchParams.get('date_preset')).toBe('today')
  })
  it('leads are the max of the two lead action types, other actions ignored', async () => {
    local.campaigns = oneAd
    local.insights = [[
      { ad_id: 'a1', spend: '30', actions: [{ action_type: 'lead', value: '1' }, { action_type: 'onsite_conversion.lead_grouped', value: '3' }, { action_type: 'offsite_conversion.fb_pixel_lead', value: '50' }] },
      { ad_id: 'a2', spend: '10', actions: [{ action_type: 'lead', value: 'x' }, { action_type: 'link_click', value: '9' }] },
    ]]
    const ads = (await tree('today')).campaigns[0].adsets[0].ads
    expect(ads.map(a => [a.leads, a.cpl])).toEqual([[3, 10], [0, null]])
  })
  it('insights rows spread over pages for the same ad are summed', async () => {
    local.campaigns = oneAd
    local.insights = [[{ ad_id: 'a1', spend: '1.1', actions: [{ action_type: 'lead', value: '1' }] }], [{ ad_id: 'a1', spend: '2.2', actions: [{ action_type: 'lead', value: '1' }] }]]
    expect((await tree('today')).campaigns[0]).toMatchObject({ spend: 3.3, leads: 2, cpl: 1.65 })
  })
})

describe('setSpendCap', () => {
  beforeEach(() => { local.account = { account_status: 1, currency: 'INR', spend_cap: '100000', amount_spent: '0' } })
  it.each([[NaN], [-1], [-0.01], [1e9], [100_000_001], [0.5], [1500.5], [0.5], [1500.5], ['500'], [Infinity], [null], [undefined], [true]])('amount %j is invalid-argument with no Graph call', async amount => {
    await expect(run({ action: 'setSpendCap', amount, confirm: true })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(local.requests).toEqual([])
    expect(fake.added).toEqual([])
  })
  it('the upper limit 100,000,000 itself is allowed', async () => {
    expect(await run({ action: 'setSpendCap', amount: 100_000_000, confirm: true })).toEqual({ applied: true, spendCap: 100_000_000, verified: 'rupees' })
  })
  it('0 removes the cap: POSTs 0, audits after null, returns spendCap null', async () => {
    expect(await run({ action: 'setSpendCap', amount: 0, confirm: true })).toEqual({ applied: true, spendCap: null, verified: 'rupees' })
    expect(local.posts).toEqual([{ spend_cap: 0 }])
    expect(fake.added[0].data).toMatchObject({ before: 1000, after: null, result: 'ok' })
    expect((fake.added[0].data.money as Data).text).toContain('Remove the account spending cap')
  })
  it.each([['true'], [1], ['yes'], [undefined], [false]])('confirm %j does not count: needsConfirm, no POST, no audit', async confirm => {
    const result = await run({ action: 'setSpendCap', amount: 5000, confirm })
    expect(result).toMatchObject({ needsConfirm: true })
    expect(local.posts).toEqual([])
    expect(local.requests.every(r => r.method === 'GET')).toBe(true)
    expect(fake.added).toEqual([])
  })
  it('the confirm text states no cap when the account has none', async () => {
    local.account = { spend_cap: '0' }
    const result = (await run({ action: 'setSpendCap', amount: 2500 })) as { money: string }
    expect(result.money).toContain('₹2,500')
    expect(result.money).toContain('Currently no cap')
  })
  it('the audit doc has the actor, the account and the money text, and no token', async () => {
    await run({ action: 'setSpendCap', amount: 5000, confirm: true })
    expect(fake.added).toHaveLength(1)
    expect(fake.added[0].path).toMatch(/^meta_audit\//)
    expect(fake.added[0].data).toMatchObject({ at: expect.any(Date), by: 'a@x.com', role: 'admin', source: 'user', action: 'setSpendCap', level: 'account', objectId: 'act_1', before: 1000, after: 5000, result: 'ok', money: { dailyDelta: 0, currency: 'INR' } })
    expectNoLeakAnywhere()
  })
  it.each([[{ status: 500, code: 2 }, 'unavailable'], [{ status: 429, code: 4 }, 'unavailable'], [{ status: 403, code: 200 }, 'permission-denied'], [{ status: 400, code: 100 }, 'unavailable']])('a failed POST %j is not retried, is audited as error and rethrown as %s, with no token', async (failure, code) => {
    local.postFail = failure
    const error = await run({ action: 'setSpendCap', amount: 5000, confirm: true }).catch(e => e as Error)
    expect(error).toMatchObject({ code })
    expect(local.posts).toHaveLength(1)
    expect(fake.added).toHaveLength(1)
    expect(fake.added[0].data).toMatchObject({ result: 'error', after: 5000 })
    expect(typeof fake.added[0].data.error).toBe('string')
    expectNoLeakAnywhere(error)
  })
  it('a failed current-cap read stops before any POST or audit', async () => {
    local.accountFail = { status: 500, code: 2 }
    await expect(run({ action: 'setSpendCap', amount: 5000, confirm: true })).rejects.toMatchObject({ code: 'unavailable' })
    expect(local.posts).toEqual([])
    expect(fake.added).toEqual([])
  })
  it('a network failure on POST is audited and not retried', async () => {
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      if (init?.method === 'POST') { local.posts.push({}); throw new TypeError(`socket hang up ${String(input)}`) }
      return stubFetch(input, init)
    })
    const error = await run({ action: 'setSpendCap', amount: 5000, confirm: true }).catch(e => e as Error)
    expect(error).toMatchObject({ code: 'unavailable' })
    expect(local.posts).toHaveLength(1)
    expect(fake.added[0].data).toMatchObject({ result: 'error' })
    expectNoLeakAnywhere(error)
  })
})

describe('lib units', () => {
  it('budgetRupees', () => {
    expect([budgetRupees('150000'), budgetRupees(150000), budgetRupees('0'), budgetRupees(undefined), budgetRupees(NaN), budgetRupees({})]).toEqual([1500, 1500, null, null, null, null])
  })
  it('leadsOfActions on empty and non-array input is 0', () => {
    expect([leadsOfActions(undefined), leadsOfActions(null), leadsOfActions([]), leadsOfActions('lead'), leadsOfActions([{ action_type: 'lead', value: '-2' }])]).toEqual([0, 0, 0, 0, 0])
  })
  it('statsByAd sums by ad', () => {
    expect([...statsByAd([{ adId: 'a', spend: 1, leads: 1 }, { adId: 'a', spend: 2, leads: 0 }, { adId: 'b', spend: 0, leads: 0 }])]).toEqual([['a', { spend: 3, leads: 1 }], ['b', { spend: 0, leads: 0 }]])
  })
  it('buildTree on an empty list and with an empty stats map', () => {
    expect(buildTree([], new Map())).toEqual([])
    expect(buildTree([{ id: 1, name: null }], new Map())[0]).toMatchObject({ id: '1', name: '', adsets: [], spend: 0, cpl: null })
  })
  it('healthOf with a string amount_spent and junk disable_reason', () => {
    expect(healthOf({ amount_spent: '99', disable_reason: 'x' }, false)).toMatchObject({ amountSpent: 0.99, disableReason: 0, tosAccepted: false })
  })
  it('rangeOf today is a single IST day, also just after UTC midnight', () => {
    expect(rangeOf('today', new Date('2026-03-09T18:30:00Z'))).toEqual({ from: '2026-03-10', to: '2026-03-10' })
    expect(rangeOf('today', new Date('2026-03-09T18:29:59Z'))).toEqual({ from: '2026-03-09', to: '2026-03-09' })
  })
})
