import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Firestore } from 'firebase-admin/firestore'
import { createGraphFake } from './graphFake'

vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_options: unknown, handler: unknown) => handler }))
vi.mock('firebase-functions/v2/https', () => ({ onCall: (_options: unknown, handler: unknown) => handler, HttpsError: class extends Error {} }))
vi.mock('firebase-functions/params', () => ({ defineSecret: () => ({ value: () => 'TOKEN-SECRET' }) }))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => ({}) }))

const { syncAdStats } = await import('./metaAds')
const { summarize, parseInsightRow, mayRunAdSync, adAccountIdOf, lastSevenDays } = await import('./metaAdsLib')

const fake = createGraphFake()
const NOW = new Date('2026-12-19T03:00:00Z')

function fakeDb() {
  const store = new Map<string, Record<string, unknown>>()
  const db = {
    doc: (path: string) => ({ path }),
    batch: () => {
      const ops: [string, Record<string, unknown>][] = []
      return { set: (ref: { path: string }, data: Record<string, unknown>) => void ops.push([ref.path, data]), commit: async () => ops.forEach(([path, data]) => store.set(path, { ...store.get(path), ...data })) }
    },
  }
  return { db: db as unknown as Firestore, store }
}

const row = (adId: string, day: string, extra: Record<string, unknown> = {}) => ({
  date_start: day, campaign_id: 'C1', campaign_name: 'Spring', adset_id: 'S1', adset_name: 'Pune', ad_id: adId, ad_name: `Ad ${adId}`, spend: '1234.50', impressions: '1000', clicks: '40',
  actions: [{ action_type: 'link_click', value: '40' }, { action_type: 'lead', value: '3' }], ...extra,
})

beforeAll(() => fake.start())
afterAll(() => fake.stop())
beforeEach(() => fake.reset())

describe('syncAdStats', () => {
  it('pages insights, stores INR numbers and lead counts per date_ad, and is idempotent', async () => {
    fake.setPages('insights', [[row('A1', '2026-12-18')], [row('A2', '2026-12-19', { actions: [{ action_type: 'onsite_conversion.lead_grouped', value: '2' }] })]])
    const { db, store } = fakeDb()
    expect(await syncAdStats(db, 'TOKEN-SECRET', 'act_123', NOW, fake.base)).toEqual({ fetched: 2, written: 2 })
    await syncAdStats(db, 'TOKEN-SECRET', 'act_123', NOW, fake.base)
    expect([...store.keys()].sort()).toEqual(['meta_ad_stats/2026-12-18_A1', 'meta_ad_stats/2026-12-19_A2'])
    expect(store.get('meta_ad_stats/2026-12-18_A1')).toMatchObject({ spend: 1234.5, metaLeads: 3, adsetId: 'S1', campaignName: 'Spring', impressions: 1000, clicks: 40 })
    expect(store.get('meta_ad_stats/2026-12-19_A2')).toMatchObject({ metaLeads: 2 })
    const first = fake.requests[0]
    expect(first.path).toBe('/act_123/insights')
    expect(first.query).toMatchObject({ level: 'ad', time_increment: '1' })
    expect(JSON.parse(first.query.time_range)).toEqual({ since: '2026-12-13', until: '2026-12-19' })
    expect(first.query.fields).toContain('ad_name')
  })

  it('is a logged no-op without an ad account', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { db, store } = fakeDb()
    expect(await syncAdStats(db, 'T', '', NOW, fake.base)).toEqual({ skipped: 'no-ad-account', fetched: 0, written: 0 })
    expect(fake.requests).toHaveLength(0)
    expect(store.size).toBe(0)
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('a Graph failure surfaces without the token', async () => {
    fake.inject('insights', { status: 400, code: 100 })
    const { db } = fakeDb()
    const error = await syncAdStats(db, 'TOKEN-SECRET', 'act_123', NOW, fake.base).catch((e: Error) => e)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).not.toContain('TOKEN-SECRET')
  })
})

describe('metaAdsLib', () => {
  it('validates the ad account and the role', () => {
    expect(adAccountIdOf(' act_29444053621955224 ')).toBe('act_29444053621955224')
    for (const bad of ['29444', 'act_', 'act_1x', undefined, 5]) expect(adAccountIdOf(bad)).toBe('')
    expect(mayRunAdSync('admin', undefined)).toBe(true)
    expect(mayRunAdSync('exec', { marketingRoles: ['exec'] })).toBe(true)
    expect(mayRunAdSync('exec', {})).toBe(false)
    expect(mayRunAdSync('exec', { marketingRoles: 'exec' })).toBe(false)
  })

  it('parses rows and the 7-day window', () => {
    expect(parseInsightRow({ ad_id: 'A' })).toBeNull()
    expect(parseInsightRow(row('A', '2026-12-19', { actions: undefined, spend: 'x' }))).toMatchObject({ spend: 0, metaLeads: 0 })
    expect(lastSevenDays(NOW)).toEqual({ from: '2026-12-13', to: '2026-12-19' })
  })

  it('summarizes per level with null for zero divisors', () => {
    const stat = (adId: string, adsetId: string, spend: number, metaLeads: number, date = '2026-12-18') => ({ date, campaignId: 'C1', campaignName: 'Spring', adsetId, adsetName: adsetId, adId, adName: adId, spend, impressions: 0, clicks: 0, metaLeads })
    const stats = [stat('A1', 'S1', 600, 3), stat('A1', 'S1', 400, 2, '2026-12-19'), stat('A2', 'S2', 500, 0), stat('A9', 'S9', 99, 9, '2026-12-01')]
    const at = '2026-12-18T10:00:00Z'
    const leads = [
      { id: 'L1', created: at, attribution: { campaignId: 'C1', adsetId: 'S1', adId: 'A1' }, siteVisits: 1 },
      { id: 'L2', created: at, attribution: { campaignId: 'C1', adsetId: 'S1', adId: 'A1' }, siteVisits: 2 },
      { id: 'L3', created: '2026-11-01T10:00:00Z', attribution: { campaignId: 'C1', adsetId: 'S1', adId: 'A1' } },
      { id: 'L4', created: at },
    ]
    const range = { from: '2026-12-13', to: '2026-12-19' }
    const ads = summarize(stats, leads, [{ leadId: 'L1' }, { leadId: 'L3' }], range, 'ad')
    expect(ads.find(item => item.id === 'A1')).toEqual({ id: 'A1', name: 'A1', spend: 1000, metaLeads: 5, crmLeads: 2, cpl: 500, siteVisits: 3, bookings: 1, costPerBooking: 1000 })
    expect(ads.find(item => item.id === 'A2')).toMatchObject({ spend: 500, crmLeads: 0, cpl: null, bookings: 0, costPerBooking: null })
    expect(ads.find(item => item.id === 'A9')).toBeUndefined()
    const campaigns = summarize(stats, leads, [], range, 'campaign')
    expect(campaigns).toEqual([{ id: 'C1', name: 'Spring', spend: 1500, metaLeads: 5, crmLeads: 2, cpl: 750, siteVisits: 3, bookings: 0, costPerBooking: null }])
  })
})
