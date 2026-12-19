import { describe, expect, it } from 'vitest'
import { baselineFromStats, evaluateAlerts, type AlertSettings, type Baseline, type TodayRow } from './metaAlertsLib'

const DAY = '2026-12-19'
const CAP_ID = `${DAY}_spend-cap_account`
const S: AlertSettings = { enabled: true, dailySpendCap: 3000, cplJumpPct: 50, cplBaselineDays: 7, minLeadsForCpl: 3, autoPauseOnCap: false, autoPauseOnCplJump: false }
const row = (campaignId: string, spend: unknown, leads: unknown, status = 'ACTIVE', campaignName = `Camp ${campaignId}`): TodayRow => ({ campaignId, campaignName, spend, leads, status })
const run = (today: TodayRow[], over: Partial<AlertSettings> = {}, baseline = new Map<string, Baseline>(), sent: string[] = [], istDay = DAY) =>
  evaluateAlerts({ today, baseline, settings: { ...S, ...over }, alreadySent: new Set(sent), istDay })
const BASE = new Map([['a', { spend: 1000, leads: 10 }]]) // CPL 100
const NO_CAP = { dailySpendCap: 0 }

describe('evaluateAlerts: disabled', () => {
  it('returns nothing even when every rule would fire and pause', () =>
    expect(run([row('a', 1e6, 0)], { enabled: false, autoPauseOnCap: true, autoPauseOnCplJump: true }, BASE)).toEqual({ alerts: [], toPause: [] }))
  it('empty / non-array today does not throw', () => {
    expect(run([])).toEqual({ alerts: [], toPause: [] })
    expect(() => run(null as unknown as TodayRow[])).not.toThrow()
    expect(() => run([null, undefined, 5] as unknown as TodayRow[], {}, BASE)).not.toThrow()
  })
})

describe('evaluateAlerts: spend-cap boundaries', () => {
  it('fires at exactly the cap with the account id', () => {
    const r = run([row('a', 1500.15, 0), row('b', 1499.85, 0)])
    expect(r.alerts).toHaveLength(1)
    expect(r.alerts[0]).toMatchObject({ id: CAP_ID, kind: 'spend-cap', threshold: 3000 })
    expect(r.alerts[0].campaignId).toBeUndefined()
  })
  it('does not fire one paisa below the cap', () => expect(run([row('a', 2999.99, 0)]).alerts).toEqual([]))
  it('fires one paisa above the cap', () => expect(run([row('a', 3000.01, 0)]).alerts).toHaveLength(1))
  it.each([[0], [-100], [NaN], [Infinity], ['abc']])('cap %s never fires', cap =>
    expect(run([row('a', 1e7, 0)], { dailySpendCap: cap as number }).alerts).toEqual([]))
  it('cap given as a numeric string is honoured', () => {
    expect(run([row('a', 500, 0)], { dailySpendCap: '500' as unknown as number }).alerts).toHaveLength(1)
    expect(run([row('a', 499, 0)], { dailySpendCap: '500' as unknown as number }).alerts).toEqual([])
  })
  it('bad spend values count as 0 in the total', () => {
    const r = run([row('a', 3000, 0), row('b', NaN, 0), row('c', -9999, 0), row('d', 'x', 0), row('e', Infinity, 0)])
    expect(r.alerts[0].value).toBe(3000)
  })
})

describe('evaluateAlerts: cpl thresholds', () => {
  it('pct 0 fires just above the baseline CPL, not at it', () => {
    expect(run([row('a', 303, 3)], { ...NO_CAP, cplJumpPct: 0 }, BASE).alerts).toHaveLength(1) // 101 > 100
    expect(run([row('a', 300, 3)], { ...NO_CAP, cplJumpPct: 0 }, BASE).alerts).toEqual([])
  })
  it('negative pct is treated as 0 (no alert below baseline)', () => {
    expect(run([row('a', 270, 3)], { ...NO_CAP, cplJumpPct: -50 }, BASE).alerts).toEqual([]) // 90 < 100
    const r = run([row('a', 303, 3)], { ...NO_CAP, cplJumpPct: -50 }, BASE)
    expect(r.alerts[0].threshold).toBe(100)
  })
  it('pct 1000 needs CPL above 11x baseline', () => {
    expect(run([row('a', 3300, 3)], { ...NO_CAP, cplJumpPct: 1000 }, BASE).alerts).toEqual([]) // 1100 = limit
    expect(run([row('a', 3303, 3)], { ...NO_CAP, cplJumpPct: 1000 }, BASE).alerts).toHaveLength(1)
  })
  it('minLeads 0 with 0 leads uses the no-lead rule, never divides by zero', () => {
    const r = run([row('a', 500, 0)], { ...NO_CAP, minLeadsForCpl: 0 }, BASE)
    expect(r.alerts).toHaveLength(1)
    expect(Number.isFinite(r.alerts[0].value)).toBe(true)
    expect(r.alerts[0].value).toBe(500)
    expect(r.alerts[0].threshold).toBe(200)
  })
  it('baseline with 0 leads but spend > 0 never fires', () =>
    expect(run([row('a', 9999, 0), row('a2', 9999, 5)], NO_CAP, new Map([['a', { spend: 500, leads: 0 }], ['a2', { spend: 500, leads: 0 }]])).alerts).toEqual([]))
  it('baseline with leads but 0 spend never fires', () =>
    expect(run([row('a', 9999, 0)], NO_CAP, new Map([['a', { spend: 0, leads: 5 }]])).alerts).toEqual([]))
  it('missing baseline for the campaign never fires', () =>
    expect(run([row('zz', 9999, 0), row('zz', 9999, 5)], NO_CAP, BASE).alerts).toEqual([]))
  it('baseline with garbage numbers never fires and never throws', () => {
    const bad = new Map([['a', { spend: NaN, leads: 'x' as unknown as number }]])
    expect(() => run([row('a', 9999, 0)], NO_CAP, bad)).not.toThrow()
    expect(run([row('a', 9999, 0)], NO_CAP, bad).alerts).toEqual([])
  })
  it('1-2 leads with a huge CPL does not fire (below minLeads, as designed)', () => {
    expect(run([row('a', 1e6, 1)], NO_CAP, BASE).alerts).toEqual([])
    expect(run([row('a', 1e6, 2)], NO_CAP, BASE).alerts).toEqual([])
  })
  it('0 spend with 0 leads does not fire', () => expect(run([row('a', 0, 0)], NO_CAP, BASE).alerts).toEqual([]))
  it('leads as numeric strings are honoured', () => expect(run([row('a', '1000', '5')], NO_CAP, BASE).alerts).toHaveLength(1))
  it('negative leads count as 0 and use the no-lead rule', () => expect(run([row('a', 200, -5)], NO_CAP, BASE).alerts[0].value).toBe(200))
  it('cpl-jump id uses the campaign id', () => expect(run([row('c-9', 1000, 5)], NO_CAP, new Map([['c-9', { spend: 1000, leads: 10 }]])).alerts[0].id).toBe(`${DAY}_cpl-jump_c-9`))
})

describe('evaluateAlerts: statuses', () => {
  const all = { autoPauseOnCap: true }
  it('lowercase and mixed-case active is paused', () =>
    expect(run([row('a', 2000, 0, 'active'), row('b', 2000, 0, 'Active')], all).toPause.sort()).toEqual(['a', 'b']))
  it.each(['WITH_ISSUES', 'IN_PROCESS', 'PAUSED', 'CAMPAIGN_PAUSED', 'ARCHIVED', 'DELETED', ''])('status %j is not paused', status =>
    expect(run([row('a', 5000, 0, status)], all).toPause).toEqual([]))
  it('missing status does not throw and is not paused', () =>
    expect(run([{ campaignId: 'a', campaignName: 'A', spend: 5000, leads: 0 } as unknown as TodayRow], all).toPause).toEqual([]))
  it('cpl pause skips a WITH_ISSUES campaign but still alerts', () => {
    const r = run([row('a', 1000, 5, 'WITH_ISSUES')], { ...NO_CAP, autoPauseOnCplJump: true }, BASE)
    expect(r.alerts).toHaveLength(1)
    expect(r.toPause).toEqual([])
  })
})

describe('evaluateAlerts: duplicates', () => {
  // Bug: the cpl loop checks alreadySent but not ids raised earlier in the same run (metaAlertsLib.ts:50).
  it('same campaignId twice in today gives one cpl-jump alert, not two with the same id', () => {
    const r = run([row('a', 1000, 5), row('a', 1000, 5)], NO_CAP, BASE)
    const ids = r.alerts.map(a => a.id)
    expect(new Set(ids).size).toBe(ids.length)
  })
  it('same campaignId twice gives no duplicate in toPause', () => {
    const r = run([row('a', 1000, 5), row('a', 1000, 5)], { autoPauseOnCap: true, autoPauseOnCplJump: true }, BASE)
    expect(r.toPause).toEqual(['a'])
  })
  it('a campaign hit by both spend-cap and cpl-jump appears once in toPause', () => {
    const r = run([row('a', 4000, 5), row('b', 10, 0)], { autoPauseOnCap: true, autoPauseOnCplJump: true }, BASE)
    expect(r.alerts.map(a => a.kind).sort()).toEqual(['cpl-jump', 'spend-cap'])
    expect(r.toPause.sort()).toEqual(['a', 'b'])
  })
})

describe('evaluateAlerts: alreadySent', () => {
  // Stated behaviour: a cap alert already sent today raises no alert and pauses nothing, so a later hourly
  // run never re-pauses (even a campaign someone resumed by hand after the first pause).
  it('spend-cap id already sent: no alert and no auto-pause', () => {
    const r = run([row('a', 5000, 0), row('b', 100, 0)], { autoPauseOnCap: true }, new Map(), [CAP_ID])
    expect(r).toEqual({ alerts: [], toPause: [] })
  })
  it('second hourly run after the pause does not re-pause', () => {
    const first = run([row('a', 5000, 0)], { autoPauseOnCap: true })
    expect(first.toPause).toEqual(['a'])
    const second = run([row('a', 5200, 0)], { autoPauseOnCap: true }, new Map(), first.alerts.map(a => a.id))
    expect(second).toEqual({ alerts: [], toPause: [] })
  })
  it('cap already sent but a fresh cpl-jump still pauses only that campaign', () => {
    const r = run([row('a', 4000, 5), row('b', 10, 0)], { autoPauseOnCap: true, autoPauseOnCplJump: true }, BASE, [CAP_ID])
    expect(r.alerts.map(a => a.kind)).toEqual(['cpl-jump'])
    expect(r.toPause).toEqual(['a'])
  })
  it('an id from a different istDay allows the alert again', () => {
    const r = run([row('a', 4000, 5)], {}, BASE, ['2026-12-18_spend-cap_account', '2026-12-18_cpl-jump_a'])
    expect(r.alerts.map(a => a.id).sort()).toEqual([`${DAY}_cpl-jump_a`, CAP_ID])
  })
  it('a new istDay with yesterday in alreadySent fires on the new day id', () => {
    const r = run([row('a', 4000, 0)], {}, new Map(), [CAP_ID], '2026-12-20')
    expect(r.alerts[0].id).toBe('2026-12-20_spend-cap_account')
  })
})

describe('evaluateAlerts: text', () => {
  // The lib passes campaignName through verbatim; the consumer must escape it before rendering as HTML.
  it('campaignName with HTML and newlines is passed through verbatim and does not break other fields', () => {
    const name = '<b>Diwali</b>\n<script>x()</script>'
    const r = run([row('a', 1000, 5, 'ACTIVE', name)], NO_CAP, BASE)
    expect(r.alerts[0].text.startsWith(name + ':')).toBe(true)
    expect(r.alerts[0].id).toBe(`${DAY}_cpl-jump_a`)
  })
  it('empty campaignName falls back to the campaign id', () =>
    expect(run([row('a', 1000, 5, 'ACTIVE', '')], NO_CAP, BASE).alerts[0].text.startsWith('a:')).toBe(true))
  it('very large spend 1e9 uses en-IN grouping', () => {
    const r = run([row('a', 1e9, 0)], {}, BASE)
    const cap = r.alerts.find(a => a.kind === 'spend-cap')!
    expect(cap.text).toBe("Today's Meta spend ₹1,00,00,00,000 passed your ₹3,000 limit.")
    expect(r.alerts.find(a => a.kind === 'cpl-jump')!.text).toContain('₹1,00,00,00,000 spent today with no leads')
  })
  it('paise are rounded to whole rupees in text but kept in value', () => {
    const r = run([row('a', 3000.6, 0)])
    expect(r.alerts[0].value).toBe(3000.6)
    expect(r.alerts[0].text).toContain('₹3,001')
  })
})

describe('evaluateAlerts: purity', () => {
  it('does not mutate today, baseline, settings or alreadySent', () => {
    const today = [row('a', 4000, 5), row('b', 'x', NaN, 'paused')]
    const baseline = new Map([['a', { spend: 1000, leads: 10 }]])
    const settings = { ...S, autoPauseOnCap: true, autoPauseOnCplJump: true }
    const alreadySent = new Set(['old'])
    const snap = JSON.stringify({ today, baseline: [...baseline], settings, sent: [...alreadySent] })
    evaluateAlerts({ today, baseline, settings, alreadySent, istDay: DAY })
    expect(JSON.stringify({ today, baseline: [...baseline], settings, sent: [...alreadySent] })).toBe(snap)
  })
})

describe('baselineFromStats: edges', () => {
  const docs = [
    { date: '2026-12-16', campaignId: 'a', spend: 10, metaLeads: 1 },
    { date: '2026-12-18', campaignId: 'a', spend: 100, metaLeads: 2 },
    { date: '2026-12-17', campaignId: 'a', spend: 50, metaLeads: 1 },
  ]
  it.each([[0], [-3], [NaN], [-Infinity]])('days %s gives an empty map', days =>
    expect(baselineFromStats(docs, new Map(), days).size).toBe(0))
  it('fractional days floor down', () => expect(baselineFromStats(docs, new Map(), 1.9).get('a')).toEqual({ spend: 100, leads: 2 }))
  it('days larger than the data uses every date', () => expect(baselineFromStats(docs, new Map(), 999).get('a')).toEqual({ spend: 160, leads: 4 }))
  it('unsorted string dates pick the most recent ones', () =>
    expect(baselineFromStats(docs, new Map(), 2).get('a')).toEqual({ spend: 150, leads: 3 }))
  it('days counts distinct dates, not docs', () => {
    const many = [...docs, { date: '2026-12-18', campaignId: 'b', spend: 7, metaLeads: 1 }]
    const out = baselineFromStats(many, new Map(), 1)
    expect(out.get('a')).toEqual({ spend: 100, leads: 2 })
    expect(out.get('b')).toEqual({ spend: 7, leads: 1 })
  })
  // No dedupe: two docs for the same ad and day are both summed. The caller must pass one doc per ad per day.
  it('duplicate docs for the same ad and day are both summed', () => {
    const dup = [{ date: '2026-12-18', adId: 'x', spend: 100, metaLeads: 2 }, { date: '2026-12-18', adId: 'x', spend: 100, metaLeads: 2 }]
    expect(baselineFromStats(dup, new Map([['x', 'a']]), 7).get('a')).toEqual({ spend: 200, leads: 4 })
  })
  // The lib does not know today: a doc dated today counts as the most recent day and pushes the oldest
  // baseline day out. The caller must filter today's docs before calling.
  it('docs from today are included unless the caller excludes them', () => {
    const withToday = [...docs, { date: DAY, campaignId: 'a', spend: 9000, metaLeads: 0 }]
    expect(baselineFromStats(withToday, new Map(), 2).get('a')).toEqual({ spend: 9100, leads: 2 })
    expect(baselineFromStats(withToday.filter(d => d.date !== DAY), new Map(), 2).get('a')).toEqual({ spend: 150, leads: 3 })
  })
  it('an ad missing from campaignOfAd is skipped', () => {
    const out = baselineFromStats([{ date: '2026-12-18', adId: 'ghost', spend: 100, metaLeads: 1 }, { date: '2026-12-18', spend: 5, metaLeads: 1 }], new Map([['x', 'a']]), 7)
    expect(out.size).toBe(0)
  })
  it('a non-string campaignId falls back to the ad mapping', () =>
    expect(baselineFromStats([{ date: '2026-12-18', campaignId: 42, adId: 'x', spend: 3, metaLeads: 1 }], new Map([['x', 'a']]), 7).get('a')).toEqual({ spend: 3, leads: 1 }))
  it('docs with non-string dates are ignored and never throw', () => {
    const odd = [{ date: 20261218, campaignId: 'a', spend: 1, metaLeads: 1 }, { date: null, campaignId: 'a', spend: 1, metaLeads: 1 }, null] as unknown as typeof docs
    expect(() => baselineFromStats(odd, new Map(), 7)).not.toThrow()
    expect(baselineFromStats(odd, new Map(), 7).size).toBe(0)
  })
  it('non-array statDocs gives an empty map', () => expect(baselineFromStats(null as unknown as typeof docs, new Map(), 7).size).toBe(0))
  it('does not mutate its inputs', () => {
    const input = docs.map(d => ({ ...d }))
    const map = new Map([['x', 'a']])
    const snap = JSON.stringify({ input, map: [...map] })
    baselineFromStats(input, map, 2)
    expect(JSON.stringify({ input, map: [...map] })).toBe(snap)
  })
})

describe('evaluateAlerts: status whitespace', () => {
  it('a padded " ACTIVE " status counts as active', () => {
    const r = evaluateAlerts({ today: [{ campaignId: 'a', campaignName: 'A', spend: 4000, leads: 0, status: ' ACTIVE ' }], baseline: new Map(), settings: { enabled: true, dailySpendCap: 3000, cplJumpPct: 50, cplBaselineDays: 7, minLeadsForCpl: 3, autoPauseOnCap: true, autoPauseOnCplJump: false }, alreadySent: new Set(), istDay: '2026-12-19' })
    expect(r.toPause).toEqual(['a'])
  })
})
