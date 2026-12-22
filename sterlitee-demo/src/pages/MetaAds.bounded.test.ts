import { describe, expect, it, vi } from 'vitest'
import { summarize, type AdStat } from '../../functions/src/metaAdsLib'

type Constraint = [string, '>=' | '<=', string]
const STATS = ['2026-11-30', '2026-12-01', '2026-12-15', '2026-12-31', '2027-01-01'].map((date, index) => ({
  date, campaignId: 'c1', campaignName: 'Camp', adsetId: 's1', adsetName: 'Set', adId: 'a1', adName: 'Ad', spend: 10 ** index, impressions: 0, clicks: 0, metaLeads: index,
}))
const seen: Constraint[][] = []
vi.mock('firebase/firestore', async original => ({
  ...(await original<object>()),
  collection: (_db: unknown, name: string) => name,
  where: (...args: Constraint) => args,
  query: (name: string, ...constraints: Constraint[]) => ({ name, constraints }),
  getDocs: async ({ constraints }: { constraints: Constraint[] }) => {
    seen.push(constraints)
    const rows = STATS.filter(row => constraints.every(([, op, value]) => (op === '>=' ? row.date >= value : row.date <= value)))
    return { docs: rows.map(row => ({ id: row.date, data: () => row })) }
  },
}))
vi.mock('../firebase', () => ({ db: {}, functions: {}, auth: {}, storage: {} }))

const { isDay, readStats } = await import('./MetaAds')

describe('Meta Ads reads only the chosen dates', () => {
  it('queries by date and gives the same figures as reading everything', async () => {
    const range = { from: '2026-12-01', to: '2026-12-31' }
    const rows = await readStats(range)
    expect(seen[0]).toEqual([['date', '>=', range.from], ['date', '<=', range.to]])
    expect(rows).toHaveLength(3)
    expect(summarize(rows as unknown as AdStat[], [], [], range, 'campaign')).toEqual(summarize(STATS, [], [], range, 'campaign'))
  })
})

describe('dates the reader is still typing', () => {
  it('are not treated as a range', () => {
    for (const value of ['', '0002-12-01', '0202-12-01']) expect(isDay(value)).toBe(false)
    expect(isDay('2026-12-01')).toBe(true)
  })
})
