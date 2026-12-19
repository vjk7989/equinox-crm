import { describe, expect, it } from 'vitest'
import { baselineFromStats, evaluateAlerts, type AlertSettings, type TodayRow } from './metaAlertsLib'

const S: AlertSettings = { enabled: true, dailySpendCap: 3000, cplJumpPct: 50, cplBaselineDays: 7, minLeadsForCpl: 3, autoPauseOnCap: false, autoPauseOnCplJump: false }
const row = (campaignId: string, spend: unknown, leads: unknown, status = 'ACTIVE'): TodayRow => ({ campaignId, campaignName: `Camp ${campaignId}`, spend, leads, status })
const run = (today: TodayRow[], over: Partial<AlertSettings> = {}, baseline = new Map<string, { spend: number; leads: number }>(), sent: string[] = []) =>
  evaluateAlerts({ today, baseline, settings: { ...S, ...over }, alreadySent: new Set(sent), istDay: '2026-12-19' })
const BASE = new Map([['a', { spend: 1000, leads: 10 }]]) // CPL 100

describe('evaluateAlerts', () => {
  it('disabled returns nothing', () => expect(run([row('a', 9999, 0)], { enabled: false }, BASE)).toEqual({ alerts: [], toPause: [] }))

  it('spend cap fires at the limit with plain-English text', () => {
    const r = run([row('a', 2000, 1), row('b', 1250, 1)])
    expect(r.alerts).toEqual([{ id: '2026-12-19_spend-cap_account', kind: 'spend-cap', value: 3250, threshold: 3000, text: "Today's Meta spend ₹3,250 passed your ₹3,000 limit." }])
    expect(run([row('a', 3000, 0)]).alerts).toHaveLength(1)
    expect(run([row('a', 2999, 0)]).alerts).toHaveLength(0)
  })
  it('cap of 0 never fires', () => expect(run([row('a', 5000, 0)], { dailySpendCap: 0 }).alerts).toEqual([]))
  it('uses en-IN grouping', () => expect(run([row('a', 1234567, 0)]).alerts[0].text).toContain('₹12,34,567'))

  it('cpl jump fires above baseline x (1+pct)', () => {
    const r = run([row('a', 1000, 5)], {}, BASE) // CPL 200 > 150
    expect(r.alerts).toHaveLength(1)
    expect(r.alerts[0]).toMatchObject({ id: '2026-12-19_cpl-jump_a', kind: 'cpl-jump', campaignId: 'a', value: 200, threshold: 150 })
    expect(r.alerts[0].text).toContain('₹200')
  })
  it('cpl at exactly the threshold does not fire', () => expect(run([row('a', 750, 5)], {}, BASE).alerts).toEqual([]))
  it('needs minLeadsForCpl', () => expect(run([row('a', 1000, 2)], {}, BASE).alerts).toEqual([]))
  it('needs a baseline with leads', () => {
    expect(run([row('a', 1000, 5)]).alerts).toEqual([])
    expect(run([row('a', 1000, 5)], {}, new Map([['a', { spend: 500, leads: 0 }]])).alerts).toEqual([])
  })
  it('no leads and spend >= 2x baseline CPL fires', () => {
    expect(run([row('a', 200, 0)], {}, BASE).alerts).toHaveLength(1)
    expect(run([row('a', 199, 0)], {}, BASE).alerts).toHaveLength(0)
  })
  it('some leads below the minimum do not use the no-lead rule', () => expect(run([row('a', 2500, 2)], {}, BASE).alerts).toEqual([]))

  it('skips alerts already sent', () => {
    const r = run([row('a', 4000, 5)], {}, BASE, ['2026-12-19_spend-cap_account', '2026-12-19_cpl-jump_a'])
    expect(r.alerts).toEqual([])
  })
  it('does not pause for an alert already sent', () =>
    expect(run([row('a', 4000, 0)], { autoPauseOnCap: true }, BASE, ['2026-12-19_spend-cap_account', '2026-12-19_cpl-jump_a']).toPause).toEqual([]))

  it('warn only by default: nothing to pause', () => expect(run([row('a', 4000, 0)], {}, BASE).toPause).toEqual([]))
  it('autoPauseOnCap pauses every ACTIVE campaign only', () => {
    const r = run([row('a', 2000, 1), row('b', 1500, 1, 'PAUSED'), row('c', 10, 0, 'ACTIVE')], { autoPauseOnCap: true })
    expect(r.toPause.sort()).toEqual(['a', 'c'])
  })
  it('autoPauseOnCplJump pauses only the offending active campaign', () => {
    const base = new Map([['a', { spend: 1000, leads: 10 }], ['b', { spend: 1000, leads: 10 }]])
    const r = run([row('a', 1000, 5), row('b', 100, 5)], { autoPauseOnCplJump: true }, base)
    expect(r.toPause).toEqual(['a'])
  })
  it('does not pause a paused campaign that jumped', () => expect(run([row('a', 1000, 5, 'PAUSED')], { autoPauseOnCplJump: true }, BASE).toPause).toEqual([]))
  it('cpl pause flag does not pause on a cap alert and vice versa', () => {
    expect(run([row('a', 4000, 4)], { autoPauseOnCplJump: true }).toPause).toEqual([])
    expect(run([row('a', 1000, 5)], { autoPauseOnCap: true }, BASE).toPause).toEqual([])
  })
  it('status is matched case-insensitively', () => expect(run([row('a', 4000, 0, 'active')], { autoPauseOnCap: true }).toPause).toEqual(['a']))

  it('bad numbers count as 0 and never throw', () => {
    const bad = [row('a', NaN, NaN), row('b', -500, -1), row('c', 'abc', 'x'), row('d', undefined, null), row('e', '1500', '2')]
    expect(() => run(bad, {}, BASE)).not.toThrow()
    expect(run(bad).alerts).toEqual([])
    expect(run([row('a', '3500', 0)]).alerts[0].value).toBe(3500)
    expect(() => run([], { dailySpendCap: NaN, cplJumpPct: NaN, minLeadsForCpl: NaN })).not.toThrow()
  })
})

describe('baselineFromStats', () => {
  const docs = [
    { date: '2026-12-18', campaignId: 'a', adId: 'x', spend: 100, metaLeads: 2 },
    { date: '2026-12-18', campaignId: 'a', adId: 'y', spend: 50, metaLeads: 1 },
    { date: '2026-12-17', adId: 'z', spend: 70, metaLeads: 1 },
    { date: '2026-12-10', campaignId: 'a', spend: 999, metaLeads: 9 },
    { date: '2026-12-17', campaignId: 'b', spend: 'bad', metaLeads: -3 },
    { campaignId: 'a', spend: 5, metaLeads: 5 },
  ]
  it('sums spend and leads per campaign over the most recent days, mapping ads to campaigns', () => {
    const out = baselineFromStats(docs, new Map([['z', 'a']]), 2)
    expect(out.get('a')).toEqual({ spend: 220, leads: 4 })
    expect(out.get('b')).toEqual({ spend: 0, leads: 0 })
  })
  it('a wider window includes older days', () => expect(baselineFromStats(docs, new Map([['z', 'a']]), 7).get('a')).toEqual({ spend: 1219, leads: 13 }))
  it('skips docs with no campaign', () => expect(baselineFromStats(docs, new Map(), 2).has('')).toBe(false))
  it('empty input and zero days', () => {
    expect(baselineFromStats([], new Map(), 7).size).toBe(0)
    expect(baselineFromStats(docs, new Map(), 0).size).toBe(0)
  })
})
