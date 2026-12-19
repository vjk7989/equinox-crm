import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Firestore } from 'firebase-admin/firestore'
import { createGraphFake } from './graphFake'

// W2.1 edge cases. The callable has no base seam, so pages() is wrapped to aim at the fake.
const state = vi.hoisted(() => ({
  base: '',
  actor: { email: 'x@example.com', isAdmin: false, isHr: false, role: 'exec' },
  settings: undefined as Record<string, unknown> | undefined,
  store: new Map<string, Record<string, unknown>>(),
  commits: 0,
}))

vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_options: unknown, handler: unknown) => handler }))
vi.mock('firebase-functions/v2/https', () => ({
  onCall: (_options: unknown, handler: unknown) => handler,
  HttpsError: class extends Error {
    constructor(readonly code: string, message: string) { super(message) }
  },
}))
vi.mock('firebase-functions/params', () => ({ defineSecret: () => ({ value: () => 'TOKEN-SECRET' }) }))
vi.mock('./hr/auth', () => ({ requireActor: async () => state.actor }))
vi.mock('./graphClient', async importOriginal => {
  const actual = await importOriginal<typeof import('./graphClient')>()
  return { ...actual, pages: (path: string, options: Parameters<typeof actual.pages>[1]) => actual.pages(path, { ...options, base: options.base ?? state.base }) }
})
vi.mock('firebase-admin/firestore', () => ({
  getFirestore: () => ({
    doc: (path: string) => ({ path, get: async () => ({ data: () => (path === 'shared_documents/crm_settings' ? state.settings : undefined) }) }),
    batch: () => {
      const ops: [string, Record<string, unknown>][] = []
      return {
        set: (ref: { path: string }, data: Record<string, unknown>) => void ops.push([ref.path, data]),
        commit: async () => { state.commits++; ops.forEach(([path, data]) => state.store.set(path, { ...state.store.get(path), ...data })) },
      }
    },
  }),
}))

const { syncAdStats, metaAdsSyncNow, metaAdsDaily } = await import('./metaAds')
const { summarize, parseInsightRow, mayRunAdSync, adAccountIdOf, lastSevenDays, istDay } = await import('./metaAdsLib')
const { getFirestore } = await import('firebase-admin/firestore')

const fake = createGraphFake()
const NOW = new Date('2026-12-19T03:00:00Z')
const callNow = metaAdsSyncNow as unknown as (request: unknown) => Promise<unknown>
const runDaily = metaAdsDaily as unknown as () => Promise<void>
const db = () => getFirestore() as unknown as Firestore

const row = (adId: string | undefined, day: string, extra: Record<string, unknown> = {}) => ({
  date_start: day, campaign_id: 'C1', campaign_name: 'Spring', adset_id: 'S1', adset_name: 'Pune', ad_id: adId, ad_name: `Ad ${adId}`, spend: '10.25', impressions: '100', clicks: '4', ...extra,
})
const stat = (over: Partial<Record<string, unknown>> = {}) => ({ date: '2026-12-18', campaignId: 'C1', campaignName: 'Spring', adsetId: 'S1', adsetName: 'Pune', adId: 'A1', adName: 'Ad 1', spend: 100, impressions: 0, clicks: 0, metaLeads: 0, ...over }) as Parameters<typeof summarize>[0][number]
const RANGE = { from: '2026-12-13', to: '2026-12-19' }

beforeAll(async () => { await fake.start(); state.base = fake.base })
afterAll(() => fake.stop())
beforeEach(() => {
  fake.reset()
  state.store.clear()
  state.commits = 0
  state.settings = { doc: { meta: { adAccountId: 'act_123' }, permissions: { marketingRoles: ['marketing'] } } }
  state.actor = { email: 'x@example.com', isAdmin: false, isHr: false, role: 'exec' }
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs() })

describe('parseInsightRow: spend', () => {
  it.each([
    ['1234.567', 1234.567],
    ['0', 0],
    [undefined, 0],
    ['abc', 0],
    ['', 0],
    [null, 0],
    ['Infinity', 0],
  ])('spend %j -> %j as a number', (spend, expected) => {
    const parsed = parseInsightRow(row('A', '2026-12-18', { spend }))
    expect(parsed?.spend).toBe(expected)
    expect(typeof parsed?.spend).toBe('number')
  })
})

describe('parseInsightRow: actions', () => {
  it('missing, empty or non-array actions give 0 leads', () => {
    for (const actions of [undefined, [], 'lead', { action_type: 'lead', value: '3' }, null]) expect(parseInsightRow(row('A', '2026-12-18', { actions }))?.metaLeads).toBe(0)
  })

  it('takes the max of lead and lead_grouped, not the sum', () => {
    const actions = [{ action_type: 'lead', value: '3' }, { action_type: 'onsite_conversion.lead_grouped', value: '5' }, { action_type: 'link_click', value: '99' }]
    expect(parseInsightRow(row('A', '2026-12-18', { actions }))?.metaLeads).toBe(5)
  })

  it('value strings are parsed; non-numeric values, null entries and other types count 0', () => {
    expect(parseInsightRow(row('A', '2026-12-18', { actions: [{ action_type: 'lead', value: '7' }] }))?.metaLeads).toBe(7)
    expect(parseInsightRow(row('A', '2026-12-18', { actions: [{ action_type: 'lead', value: 'x' }] }))?.metaLeads).toBe(0)
    expect(parseInsightRow(row('A', '2026-12-18', { actions: [null, { value: '4' }, { action_type: 'offsite_conversion.fb_pixel_lead', value: '9' }] }))?.metaLeads).toBe(0)
  })

  it('a negative value never drives metaLeads below 0', () => {
    expect(parseInsightRow(row('A', '2026-12-18', { actions: [{ action_type: 'lead', value: '-2' }] }))?.metaLeads).toBe(0)
  })
})

describe('parseInsightRow: identity', () => {
  it('a row without ad_id, with a non-string ad_id, or without date_start is dropped', () => {
    expect(parseInsightRow(row(undefined, '2026-12-18'))).toBeNull()
    expect(parseInsightRow(row('', '2026-12-18'))).toBeNull()
    expect(parseInsightRow({ ...row('A', ''), date_start: undefined })).toBeNull()
    expect(parseInsightRow({ ...row('A', '2026-12-18'), ad_id: 123 })).toBeNull()
    expect(parseInsightRow(null)).toBeNull()
    expect(parseInsightRow(undefined)).toBeNull()
  })
})

describe('istDay and lastSevenDays at the IST midnight boundary', () => {
  it('18:29:59Z is still the same India day, 18:30Z is the next', () => {
    expect(istDay('2026-12-18T18:29:59.999Z')).toBe('2026-12-18')
    expect(istDay('2026-12-18T18:30:00.000Z')).toBe('2026-12-19')
    expect(istDay('2026-12-18T23:59:00+05:30')).toBe('2026-12-18')
    expect(istDay('2026-12-19T00:00:00+05:30')).toBe('2026-12-19')
  })

  it('the 7-day window flips at IST midnight', () => {
    expect(lastSevenDays(new Date('2026-12-18T18:29:59Z'))).toEqual({ from: '2026-12-12', to: '2026-12-18' })
    expect(lastSevenDays(new Date('2026-12-18T18:30:00Z'))).toEqual({ from: '2026-12-13', to: '2026-12-19' })
  })

  it('the window crosses a year boundary', () => {
    expect(lastSevenDays(new Date('2027-01-02T06:00:00Z'))).toEqual({ from: '2026-12-27', to: '2027-01-02' })
  })
})

describe('summarize edges', () => {
  it('stats on range.from and range.to are included, one day either side excluded', () => {
    const stats = ['2026-12-12', '2026-12-13', '2026-12-19', '2026-12-20'].map((date, index) => stat({ date, adId: `A${index}` }))
    expect(summarize(stats, [], [], RANGE, 'ad').map(item => item.id)).toEqual(['A1', 'A2'])
  })

  it('a lead created at 23:59 IST on range.to counts; 00:00 IST the next day does not', () => {
    const attribution = { adId: 'A1' }
    const leads = [
      { id: 'in', created: '2026-12-19T18:29:00Z', attribution },
      { id: 'out', created: '2026-12-19T18:30:00Z', attribution },
      { id: 'early-out', created: '2026-12-12T18:29:59Z', attribution },
      { id: 'early-in', created: '2026-12-12T18:30:00Z', attribution },
    ]
    expect(summarize([], leads, [], RANGE, 'ad')).toEqual([expect.objectContaining({ id: 'A1', crmLeads: 2 })])
  })

  it('range from > to yields nothing', () => {
    const leads = [{ id: 'L', created: '2026-12-18T10:00:00Z', attribution: { adId: 'A1' } }]
    expect(summarize([stat()], leads, [{ leadId: 'L' }], { from: '2026-12-19', to: '2026-12-13' }, 'ad')).toEqual([])
  })

  it('leads with no attribution, or attribution only at another level, are ignored at this level', () => {
    const leads = [
      { id: 'L1', created: '2026-12-18T10:00:00Z' },
      { id: 'L2', created: '2026-12-18T10:00:00Z', attribution: {} },
      { id: 'L3', created: '2026-12-18T10:00:00Z', attribution: { campaignId: 'C1' } },
    ]
    expect(summarize([], leads, [], RANGE, 'ad')).toEqual([])
    expect(summarize([], leads, [], RANGE, 'adset')).toEqual([])
    expect(summarize([], leads, [], RANGE, 'campaign')).toEqual([expect.objectContaining({ id: 'C1', crmLeads: 1, spend: 0, cpl: 0 })])
  })

  it('a lead attributed to an ad with no stats gets a row with spend 0 and an empty name', () => {
    const rows = summarize([], [{ id: 'L', created: '2026-12-18T10:00:00Z', attribution: { adId: 'Z' } }], [], RANGE, 'ad')
    expect(rows).toEqual([{ id: 'Z', name: '', spend: 0, metaLeads: 0, crmLeads: 1, cpl: 0, siteVisits: 0, bookings: 0, costPerBooking: null }])
  })

  it('several deals for one lead count as one booking; deals without leadId are ignored', () => {
    const leads = [{ id: 'L', created: '2026-12-18T10:00:00Z', attribution: { adId: 'A1' } }]
    const [only] = summarize([stat({ spend: 300 })], leads, [{ leadId: 'L' }, { leadId: 'L' }, { leadId: 'L' }, {}, { leadId: '' }], RANGE, 'ad')
    expect(only).toMatchObject({ bookings: 1, costPerBooking: 300 })
  })

  it('a deal for a lead outside the range does not book', () => {
    const leads = [{ id: 'L', created: '2026-11-01T10:00:00Z', attribution: { adId: 'A1' } }]
    expect(summarize([stat()], leads, [{ leadId: 'L' }], RANGE, 'ad')[0]).toMatchObject({ crmLeads: 0, bookings: 0, cpl: null, costPerBooking: null })
  })

  it('cpl is the unrounded spend/crmLeads (100/3)', () => {
    const leads = ['a', 'b', 'c'].map(id => ({ id, created: '2026-12-18T10:00:00Z', attribution: { adId: 'A1' } }))
    const [only] = summarize([stat({ spend: 100 })], leads, [], RANGE, 'ad')
    expect(only.cpl).toBeCloseTo(33.3333, 4)
    expect(only.cpl).toBe(100 / 3)
  })

  it('spend sums across days without float drift beyond 1e-9', () => {
    const [only] = summarize([stat({ spend: 0.1 }), stat({ spend: 0.2, date: '2026-12-19' })], [], [], RANGE, 'ad')
    expect(only.spend).toBeCloseTo(0.3, 9)
  })

  it('empty inputs give an empty array', () => {
    expect(summarize([], [], [], RANGE, 'ad')).toEqual([])
  })

  it('a lead with a missing or unparseable created is skipped, not a crash', () => {
    const leads = [{ id: 'bad', created: '', attribution: { adId: 'A1' } }, { id: 'worse', created: 'not a date', attribution: { adId: 'A1' } }]
    expect(() => summarize([stat()], leads, [], RANGE, 'ad')).not.toThrow()
  })
})

describe('mayRunAdSync and adAccountIdOf edges', () => {
  it('marketingRoles must be an array containing the role', () => {
    expect(mayRunAdSync('marketing', { marketingRoles: ['sales', 'marketing'] })).toBe(true)
    for (const permissions of [null, undefined, 'marketing', { marketingRoles: 'marketing' }, { marketingRoles: { marketing: true } }, { marketingRoles: null }, { marketingRoles: [] }, { marketingRoles: ['Marketing'] }])
      expect(mayRunAdSync('marketing', permissions)).toBe(false)
  })

  it('admin passes even with garbage permissions', () => {
    expect(mayRunAdSync('admin', 'garbage')).toBe(true)
  })

  it('rejects inner spaces, wrong prefix and case; trims outer whitespace', () => {
    for (const bad of ['act_ 123', 'act_12 3', 'ACT_123', 'acct_123', 'act-123', 'act_123/insights', 'act_123\nact_456', '', null]) expect(adAccountIdOf(bad)).toBe('')
    expect(adAccountIdOf('\tact_123\n')).toBe('act_123')
  })
})

describe('syncAdStats paging, batching and idempotency', () => {
  it('follows 3 pages of insights and writes every row', async () => {
    fake.setPages('insights', [[row('A1', '2026-12-17')], [row('A2', '2026-12-18')], [row('A3', '2026-12-19')]])
    expect(await syncAdStats(db(), 'TOKEN-SECRET', 'act_123', NOW, fake.base)).toEqual({ fetched: 3, written: 3 })
    expect(fake.requests).toHaveLength(3)
    expect([...state.store.keys()].sort()).toEqual(['meta_ad_stats/2026-12-17_A1', 'meta_ad_stats/2026-12-18_A2', 'meta_ad_stats/2026-12-19_A3'])
  })

  it('rows without ad_id are fetched but not written', async () => {
    fake.setPages('insights', [[row('A1', '2026-12-18'), row(undefined, '2026-12-18')]])
    expect(await syncAdStats(db(), 'T', 'act_123', NOW, fake.base)).toEqual({ fetched: 2, written: 1 })
  })

  it.each([[400, 1], [401, 2], [800, 2], [801, 3]])('%i rows commit in %i batches', async (count, commits) => {
    fake.setPages('insights', [Array.from({ length: count }, (_, index) => row(`A${index}`, '2026-12-18'))])
    expect(await syncAdStats(db(), 'T', 'act_123', NOW, fake.base)).toEqual({ fetched: count, written: count })
    expect(state.commits).toBe(commits)
    expect(state.store.size).toBe(count)
  })

  it('no rows: no commit', async () => {
    expect(await syncAdStats(db(), 'T', 'act_123', NOW, fake.base)).toEqual({ fetched: 0, written: 0 })
    expect(state.commits).toBe(0)
  })

  it('a re-run overwrites the same doc with the latest spend and leaves one doc', async () => {
    fake.setPages('insights', [[row('A1', '2026-12-18', { spend: '10' })]])
    await syncAdStats(db(), 'T', 'act_123', NOW, fake.base)
    fake.setPages('insights', [[row('A1', '2026-12-18', { spend: '25.5', actions: [{ action_type: 'lead', value: '2' }] })]])
    await syncAdStats(db(), 'T', 'act_123', new Date('2026-12-19T04:00:00Z'), fake.base)
    expect(state.store.size).toBe(1)
    expect(state.store.get('meta_ad_stats/2026-12-18_A1')).toMatchObject({ spend: 25.5, metaLeads: 2, adAccountId: 'act_123', synced: '2026-12-19T04:00:00.000Z' })
  })

  it('queries level=ad, every listed field, time_increment=1 and the India 7-day range', async () => {
    await syncAdStats(db(), 'T', 'act_123', new Date('2026-12-18T18:30:00Z'), fake.base)
    const query = fake.requests[0].query
    expect(query).toMatchObject({ level: 'ad', time_increment: '1' })
    for (const field of ['campaign_id', 'campaign_name', 'adset_id', 'adset_name', 'ad_id', 'ad_name', 'spend', 'impressions', 'clicks', 'actions']) expect(query.fields.split(',')).toContain(field)
    expect(JSON.parse(query.time_range)).toEqual({ since: '2026-12-13', until: '2026-12-19' })
  })
})

describe('metaAdsSyncNow', () => {
  it('admin may run it', async () => {
    state.actor = { ...state.actor, role: 'admin', isAdmin: true }
    fake.setPages('insights', [[row('A1', '2026-12-18')]])
    expect(await callNow({})).toEqual({ fetched: 1, written: 1 })
    expect(fake.requests[0].path).toBe('/act_123/insights')
  })

  it('a role listed in marketingRoles may run it', async () => {
    state.actor = { ...state.actor, role: 'marketing' }
    expect(await callNow({})).toEqual({ fetched: 0, written: 0 })
  })

  it('anyone else gets permission-denied and Graph is not called', async () => {
    await expect(callNow({})).rejects.toMatchObject({ code: 'permission-denied' })
    state.settings = { doc: { meta: { adAccountId: 'act_123' }, permissions: { marketingRoles: 'exec' } } }
    await expect(callNow({})).rejects.toMatchObject({ code: 'permission-denied' })
    state.settings = undefined
    await expect(callNow({})).rejects.toMatchObject({ code: 'permission-denied' })
    expect(fake.requests).toHaveLength(0)
  })

  it('a malformed adAccountId in settings is a skipped no-op', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    state.actor = { ...state.actor, role: 'admin' }
    vi.stubEnv('META_AD_ACCOUNT_ID', '')
    for (const adAccountId of ['act_ 123', '123', 'ACT_123', 42]) {
      state.settings = { doc: { meta: { adAccountId } } }
      expect(await callNow({})).toEqual({ skipped: 'no-ad-account', fetched: 0, written: 0 })
    }
    expect(fake.requests).toHaveLength(0)
  })

  it('falls back to META_AD_ACCOUNT_ID when settings have none', async () => {
    state.actor = { ...state.actor, role: 'admin' }
    state.settings = { doc: {} }
    vi.stubEnv('META_AD_ACCOUNT_ID', 'act_999')
    await callNow({})
    expect(fake.requests[0].path).toBe('/act_999/insights')
  })

  it('a Graph error becomes unavailable with the token scrubbed', async () => {
    state.actor = { ...state.actor, role: 'admin' }
    fake.inject('insights', { status: 400, code: 100 })
    const error = (await callNow({}).catch((e: unknown) => e)) as { code: string; message: string }
    expect(error.code).toBe('unavailable')
    expect(error.message).toMatch(/^Meta: /)
    expect(error.message).not.toContain('TOKEN-SECRET')
  })
})

describe('metaAdsDaily', () => {
  it('runs with the settings ad account', async () => {
    fake.setPages('insights', [[row('A1', '2026-12-18')]])
    await runDaily()
    expect(fake.requests[0].path).toBe('/act_123/insights')
    expect(state.store.size).toBe(1)
  })

  it('swallows a Graph error and logs it without the token', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    fake.inject('insights', { status: 400, code: 100 })
    await expect(runDaily()).resolves.toBeUndefined()
    expect(logged).toHaveBeenCalled()
    expect(JSON.stringify(logged.mock.calls)).not.toContain('TOKEN-SECRET')
  })

  it('without an ad account it is a logged no-op', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.stubEnv('META_AD_ACCOUNT_ID', '')
    state.settings = undefined
    await runDaily()
    expect(warn).toHaveBeenCalled()
    expect(fake.requests).toHaveLength(0)
  })
})

describe('browser safety', () => {
  it('metaAdsLib imports nothing', async () => {
    const { readFileSync } = await import('node:fs')
    const source = readFileSync(new URL('./metaAdsLib.ts', import.meta.url), 'utf8')
    expect(source).not.toMatch(/^\s*import\s/m)
    expect(source).not.toMatch(/require\(|process\.|Buffer/)
  })
})
