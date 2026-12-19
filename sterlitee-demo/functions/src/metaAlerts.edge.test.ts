import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Edge cases for runSpendWatch. Unlike metaAlerts.test.ts, graphClient is real and fetch is stubbed,
// so URLs, paging and token scrubbing run through the production code path.
const fake = vi.hoisted(() => {
  type Data = Record<string, any>
  const docs = new Map<string, Data>()
  const state = { n: 0, txFail: 0 }
  // Same rule as the Admin SDK: a document path has an even number of non-empty segments, none '.' or '..'.
  const checkDoc = (path: string) => {
    const parts = path.split('/')
    if (parts.length % 2 !== 0 || parts.some(p => !p || p === '.' || p === '..')) throw new Error(`Value for argument "documentPath" must point to a document, but was "${path}".`)
  }
  const snap = (path: string) => ({ exists: docs.has(path), id: path.split('/').pop()!, data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) })
  const merge = (path: string, data: Data) => docs.set(path, { ...docs.get(path), ...structuredClone(data) })
  const ref = (path: string) => {
    checkDoc(path)
    return {
      path,
      id: path.split('/').pop()!,
      get: async () => snap(path),
      set: async (data: Data) => { docs.set(path, structuredClone(data)) },
      update: async (data: Data) => merge(path, data),
      create: async (data: Data) => {
        if (docs.has(path)) throw Object.assign(new Error('6 ALREADY_EXISTS: Document already exists'), { code: 6 })
        docs.set(path, structuredClone(data))
      },
    }
  }
  const query = (col: string, filters: [string, string, unknown][]) => ({
    where: (f: string, op: string, v: unknown) => query(col, [...filters, [f, op, v]]),
    get: async () => ({
      docs: [...docs.keys()].filter(p => p.startsWith(`${col}/`) && p.split('/').length === 2).filter(p => filters.every(([f, op, v]) => {
        const x = docs.get(p)![f]
        // Firestore drops docs missing the field from range and equality queries.
        if (x === undefined) return false
        return op === '==' ? x === v : op === '>=' ? x >= (v as string) : x < (v as string)
      })).map(snap),
    }),
  })
  const db = {
    doc: ref,
    collection: (col: string) => ({ ...query(col, []), add: async (data: Data) => { docs.set(`${col}/add${++state.n}`, structuredClone(data)) }, doc: () => ref(`${col}/auto${++state.n}`) }),
    runTransaction: async (fn: (t: unknown) => Promise<unknown>) => {
      if (state.txFail > 0) {
        state.txFail--
        throw new Error('10 ABORTED: Too much contention')
      }
      const ops: [string, Data][] = []
      const result = await fn({ get: async (r: { path: string }) => snap(r.path), update: (r: { path: string }, d: Data) => ops.push([r.path, d]) })
      ops.forEach(([p, d]) => merge(p, d))
      return result
    },
  }
  return { docs, db, state }
})

const TOKEN = 'EAABsbCS1iHgBAKZC+tok/en=ZDZD'
vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => '__ts' } }))
vi.mock('firebase-functions/params', () => ({ defineSecret: () => ({ value: () => 'EAABsbCS1iHgBAKZC+tok/en=ZDZD' }) }))
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentUpdated: (_o: unknown, h: unknown) => h }))
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (o: unknown, h: unknown) => Object.assign(h as object, { options: o }) }))

const { runSpendWatch, metaSpendWatch } = await import('./metaAlerts')

const BASE = 'https://graph.test'
const NOW = new Date('2026-12-19T06:00:00Z') // 11:30 IST
const DAY = '2026-12-19'
const CAP_ID = `${DAY}_spend-cap_account`

type Row = Record<string, unknown>
type Call = { method: string; url: URL; body: any }
const net = {
  calls: [] as Call[],
  insights: (_url: URL): { status?: number; body: unknown } => ({ body: { data: [] } }),
  campaigns: (): { status?: number; body: unknown } => ({ body: { data: [] } }),
  live: new Map<string, string>(),
  postFail: new Map<string, { status: number; body: unknown }>(),
  // Holds every object GET until `gate` of them are waiting, to force two runs to race.
  gate: 0,
  waiting: [] as (() => void)[],
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

async function fetchStub(input: URL | string, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input))
  const method = init?.method ?? 'GET'
  const body = init?.body ? JSON.parse(String(init.body)) : undefined
  net.calls.push({ method, url, body })
  const path = url.pathname.replace(/^\/+/, '')
  if (path === 'act_1/insights' || path === 'act_9/insights') {
    const r = net.insights(url)
    return json(r.body, r.status)
  }
  if (path === 'act_1/campaigns' || path === 'act_9/campaigns') {
    const r = net.campaigns()
    return json(r.body, r.status)
  }
  if (method === 'POST') {
    const fail = net.postFail.get(path)
    if (fail) return json(fail.body, fail.status)
    net.live.set(path, body.status)
    return json({ success: true })
  }
  if (net.gate > 0) {
    await new Promise<void>(resolve => {
      net.waiting.push(resolve)
      if (net.waiting.length >= net.gate) net.waiting.splice(0).forEach(r => r())
      setTimeout(resolve, 200)
    })
  }
  return json({ id: path, status: net.live.get(path) ?? 'ACTIVE' })
}

function today(rows: Row[], statuses: Row[] = rows.map(r => ({ id: r.campaign_id, status: 'ACTIVE' }))) {
  net.insights = () => ({ body: { data: rows } })
  net.campaigns = () => ({ body: { data: statuses } })
}
const spring = (spend: unknown, extra: Row = {}) => ({ campaign_id: '111', campaign_name: 'Spring', spend, actions: [], ...extra })
const rows = (p: string) => [...fake.docs.entries()].filter(([k]) => k.startsWith(p)).map(([k, d]) => ({ k, ...d }))
const notes = () => rows('notifications/')
const alertDocs = () => rows('meta_alerts/')
const changes = () => rows('meta_changes/')
const posts = () => net.calls.filter(c => c.method === 'POST')
const insightCalls = () => net.calls.filter(c => c.url.pathname.endsWith('/insights'))
const campaignCalls = () => net.calls.filter(c => c.url.pathname.endsWith('/campaigns'))
const setAlerts = (over: Record<string, unknown>) => fake.docs.set('shared_documents/crm_settings', { doc: { meta: { adAccountId: 'act_1' }, metaManage: { alerts: over } } })
const run = (now = NOW) => runSpendWatch(fake.db as never, TOKEN, now, BASE)
const logs = () => JSON.stringify([(console.error as any).mock.calls, (console.info as any).mock.calls, (console.warn as any).mock.calls].map(calls => calls.map((args: unknown[]) => args.map(a => (a instanceof Error ? `${a.message} ${a.stack}` : a)))))

beforeEach(() => {
  fake.docs.clear()
  fake.state.txFail = 0
  net.calls = []
  net.live = new Map()
  net.postFail = new Map()
  net.gate = 0
  net.waiting = []
  today([spring('100')])
  vi.stubGlobal('fetch', vi.fn(fetchStub))
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  delete process.env.META_AD_ACCOUNT_ID
  setAlerts({})
  fake.docs.set('allowlist/boss@x.com', { role: 'admin' })
  fake.docs.set('allowlist/exec@x.com', { role: 'executive' })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('metaSpendWatch schedule', () => {
  it('runs hourly in Asia/Kolkata with no retries and the page token secret', () => {
    const options = (metaSpendWatch as any).options
    expect(options).toMatchObject({ schedule: 'every 60 minutes', timeZone: 'Asia/Kolkata', retryCount: 0 })
    expect(options.secrets).toHaveLength(1)
  })
})

describe('runSpendWatch no-op', () => {
  it('alerts disabled: one info log, no Graph call, no writes', async () => {
    setAlerts({ enabled: false, dailySpendCap: 1 })
    const before = fake.docs.size
    await run()
    expect(net.calls).toHaveLength(0)
    expect(fake.docs.size).toBe(before)
    expect(console.info).toHaveBeenCalledTimes(1)
    expect(console.error).not.toHaveBeenCalled()
  })

  it('no ad account in settings or env: no Graph call', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { metaManage: { alerts: { dailySpendCap: 1 } } } })
    await run()
    expect(net.calls).toHaveLength(0)
    expect(console.info).toHaveBeenCalledTimes(1)
  })

  it('a malformed ad account id counts as none', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { meta: { adAccountId: '../act_1' } } })
    await run()
    expect(net.calls).toHaveLength(0)
  })

  it('falls back to META_AD_ACCOUNT_ID when settings have none', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: {} })
    process.env.META_AD_ACCOUNT_ID = 'act_9'
    await run()
    expect(insightCalls()[0].url.pathname).toBe('/act_9/insights')
  })
})

describe('runSpendWatch Graph calls', () => {
  it('sends exactly one insights and one campaigns request with the documented query', async () => {
    await run()
    expect(insightCalls()).toHaveLength(1)
    expect(campaignCalls()).toHaveLength(1)
    const q = Object.fromEntries(insightCalls()[0].url.searchParams)
    expect(q).toEqual({ level: 'campaign', date_preset: 'today', fields: 'campaign_id,campaign_name,spend,actions', limit: '500', access_token: TOKEN })
    expect(Object.fromEntries(campaignCalls()[0].url.searchParams)).toEqual({ fields: 'id,status', limit: '500', access_token: TOKEN })
    expect(posts()).toHaveLength(0)
  })

  it('a paging.next that loops forever stops after 5 pages and still sums them', async () => {
    let n = 0
    net.insights = () => ({ body: { data: [{ campaign_id: `c${++n}`, campaign_name: `C${n}`, spend: '700', actions: [] }], paging: { next: `${BASE}/act_1/insights?after=loop` } } })
    net.campaigns = () => ({ body: { data: [] } })
    await run()
    expect(insightCalls()).toHaveLength(5)
    expect(alertDocs()).toHaveLength(1)
    expect(alertDocs()[0]).toMatchObject({ kind: 'spend-cap', value: 3500 })
  })

  it('a paging.next to a foreign host is refused and the token is not sent there', async () => {
    net.insights = url => (url.hostname === 'graph.test' ? { body: { data: [spring('5000')], paging: { next: 'https://evil.example/steal' } } } : { body: { data: [] } })
    await run()
    expect(net.calls.some(c => c.url.hostname === 'evil.example')).toBe(false)
    expect(alertDocs()).toHaveLength(0)
    expect(console.error).toHaveBeenCalled()
  })

  it('insights fails while campaigns would work: logged, nothing written, campaigns never asked', async () => {
    today([spring('5000')])
    net.insights = () => ({ status: 500, body: { error: { message: 'Service temporarily unavailable', code: 2 } } })
    await expect(run()).resolves.toBeUndefined()
    expect(campaignCalls()).toHaveLength(0)
    expect(alertDocs()).toHaveLength(0)
    expect(notes()).toHaveLength(0)
    expect(console.error).toHaveBeenCalledWith('metaSpendWatch failed', 'Meta:', expect.stringContaining('temporarily unavailable'))
  })

  it('campaigns fails: the spend-cap alert still fires, nothing is paused', async () => {
    today([spring('5000')])
    net.campaigns = () => ({ status: 400, body: { error: { message: 'Unsupported get request', code: 100 } } })
    await expect(run()).resolves.toBeUndefined()
    expect(alertDocs()).toHaveLength(1)
    expect(alertDocs()[0]).toMatchObject({ kind: 'spend-cap', autoPaused: false })
    expect(posts()).toHaveLength(0)
    expect(console.error).toHaveBeenCalled()
  })

  it('spend as a decimal string is parsed', async () => {
    today([spring('3250.75')])
    await run()
    expect(alertDocs()[0]).toMatchObject({ value: 3250.75, threshold: 3000 })
  })

  it('spend just below and at the cap (both sides of the limit)', async () => {
    today([spring('2999.99')])
    await run()
    expect(alertDocs()).toHaveLength(0)
    today([spring('3000')])
    await run()
    expect(alertDocs()).toHaveLength(1)
  })

  it('non-numeric, negative or missing spend counts as 0', async () => {
    today([spring('abc'), { campaign_id: '222', spend: '-9000' }, { campaign_id: '333' }, { campaign_name: 'no id', spend: '9999' }])
    await run()
    expect(alertDocs()).toHaveLength(0)
  })

  it('a campaign in insights but missing from campaigns (status unknown) is never paused', async () => {
    setAlerts({ autoPauseOnCap: true })
    today([spring('2000'), { campaign_id: '999', campaign_name: 'Ghost', spend: '2000', actions: [] }], [{ id: '111', status: 'ACTIVE' }])
    await run()
    expect(alertDocs()[0]).toMatchObject({ kind: 'spend-cap', value: 4000, autoPaused: true })
    expect(changes().map(c => c.objectId)).toEqual(['111'])
    expect(posts().map(c => c.url.pathname)).toEqual(['/111'])
  })

  it('leads are counted with leadsOfActions (largest lead action, not the sum)', async () => {
    fake.docs.set('meta_ad_stats/2026-12-18_a', { date: '2026-12-18', campaignId: '111', spend: 500, metaLeads: 5 })
    today([spring('1000', { actions: [{ action_type: 'lead', value: '4' }, { action_type: 'onsite_conversion.lead_grouped', value: '4' }, { action_type: 'link_click', value: '99' }] })])
    await run()
    // 1000 / 4 = 250 > 100 * 1.5; a summed 8 leads would give 125 and no alert.
    expect(alertDocs()).toHaveLength(1)
    expect(alertDocs()[0]).toMatchObject({ kind: 'cpl-jump', campaignId: '111', value: 250, threshold: 150 })
  })
})

describe('runSpendWatch baseline', () => {
  const statsForBoundary = () => {
    fake.docs.set('meta_ad_stats/2026-12-17_a', { date: '2026-12-17', campaignId: '111', spend: 500, metaLeads: 5 })
    // Huge CPL on 12-18: if counted it hides the jump.
    fake.docs.set('meta_ad_stats/2026-12-18_a', { date: '2026-12-18', campaignId: '111', spend: 99999, metaLeads: 1 })
    today([spring('1000', { actions: [{ action_type: 'lead', value: '5' }] })])
  }

  it('at 18:29:59Z the IST day is still 12-18, so 12-18 stats are today and excluded', async () => {
    statsForBoundary()
    await run(new Date('2026-12-18T18:29:59Z'))
    expect(alertDocs().map(a => a.k)).toEqual(['meta_alerts/2026-12-18_cpl-jump_111'])
    expect(alertDocs()[0]).toMatchObject({ day: '2026-12-18', threshold: 150 })
  })

  it('at 18:30:00Z the IST day is 12-19, so 12-18 stats join the baseline', async () => {
    statsForBoundary()
    await run(new Date('2026-12-18T18:30:00Z'))
    expect(alertDocs()).toHaveLength(0)
  })

  it('stats older than cplBaselineDays are outside the window', async () => {
    setAlerts({ cplBaselineDays: 2 })
    fake.docs.set('meta_ad_stats/2026-12-16_a', { date: '2026-12-16', campaignId: '111', spend: 500, metaLeads: 5 })
    today([spring('1000', { actions: [{ action_type: 'lead', value: '5' }] })])
    await run()
    expect(alertDocs()).toHaveLength(0)
    fake.docs.set('meta_ad_stats/2026-12-17_a', { date: '2026-12-17', campaignId: '111', spend: 500, metaLeads: 5 })
    await run()
    expect(alertDocs()).toHaveLength(1)
  })

  it('a stat doc without a date is ignored without crashing', async () => {
    fake.docs.set('meta_ad_stats/nodate', { campaignId: '111', spend: 500, metaLeads: 5 })
    today([spring('1000', { actions: [{ action_type: 'lead', value: '5' }] })])
    await run()
    expect(alertDocs()).toHaveLength(0)
    expect(console.error).not.toHaveBeenCalled()
  })
})

describe('runSpendWatch alreadySent and the create claim', () => {
  it('an alert already sent today is not raised again and does not pause again', async () => {
    setAlerts({ autoPauseOnCap: true })
    fake.docs.set(`meta_alerts/${CAP_ID}`, { day: DAY, kind: 'spend-cap' })
    today([spring('5000')])
    await run()
    expect(notes()).toHaveLength(0)
    expect(changes()).toHaveLength(0)
    expect(posts()).toHaveLength(0)
  })

  it('yesterday\'s alerts do not block today\'s', async () => {
    fake.docs.set('meta_alerts/2026-12-18_spend-cap_account', { day: '2026-12-18', kind: 'spend-cap' })
    today([spring('5000')])
    await run()
    expect(alertDocs().map(a => a.k)).toContain(`meta_alerts/${CAP_ID}`)
  })

  it('ALREADY_EXISTS from create skips the alert silently with no notification', async () => {
    fake.docs.set(`meta_alerts/${CAP_ID}`, { day: 'not-today' })
    today([spring('5000')])
    await run()
    expect(notes()).toHaveLength(0)
    expect(fake.docs.get(`meta_alerts/${CAP_ID}`)).toEqual({ day: 'not-today' })
    expect(console.error).not.toHaveBeenCalled()
  })

  it('writes the alert with create() at meta_alerts/{id} and the documented fields', async () => {
    today([spring('5000')])
    await run()
    expect(alertDocs()).toHaveLength(1)
    expect(alertDocs()[0]).toMatchObject({ k: `meta_alerts/${CAP_ID}`, day: DAY, kind: 'spend-cap', campaignId: '', value: 5000, threshold: 3000, text: expect.any(String), autoPaused: false, at: NOW.toISOString(), notified: 1 })
  })
})

describe('runSpendWatch notifications', () => {
  it('recipients are allowlist users in notifyRoles plus notifyEmails, with the fixed doc id and kind', async () => {
    setAlerts({ notifyRoles: ['admin', 'executive'], notifyEmails: ['owner@x.com'] })
    today([spring('5000')])
    await run()
    expect(notes().map(n => n.k).sort()).toEqual(['boss@x.com', 'exec@x.com', 'owner@x.com'].map(e => `notifications/meta-alert-${CAP_ID}-${e}`))
    expect(notes().every(n => n.kind === 'meta_spend_alert' && n.read === false && n.leadId === '')).toBe(true)
    expect(alertDocs()[0].notified).toBe(3)
  })

  it('a notifyEmail that duplicates an allowlist user gives one notification, not two', async () => {
    setAlerts({ notifyEmails: ['boss@x.com', ' BOSS@X.COM '] })
    today([spring('5000')])
    await run()
    expect(notes()).toHaveLength(1)
    expect(alertDocs()[0].notified).toBe(1)
  })

  it('mixed-case allowlist ids and roles are matched and lowercased', async () => {
    fake.docs.delete('allowlist/boss@x.com')
    fake.docs.set('allowlist/Boss@X.com', { role: ' Admin ' })
    setAlerts({ notifyEmails: ['boss@x.com'] })
    today([spring('5000')])
    await run()
    expect(notes().map(n => [n.k, n.toEmail])).toEqual([[`notifications/meta-alert-${CAP_ID}-boss@x.com`, 'boss@x.com']])
  })

  it('notifyRoles empty: only notifyEmails are notified', async () => {
    setAlerts({ notifyRoles: [], notifyEmails: ['owner@x.com'] })
    today([spring('5000')])
    await run()
    expect(notes().map(n => n.toEmail)).toEqual(['owner@x.com'])
  })

  it('notifyRoles and notifyEmails both empty: the alert is still recorded with notified 0', async () => {
    setAlerts({ notifyRoles: [], notifyEmails: [] })
    today([spring('5000')])
    await run()
    expect(alertDocs()[0].notified).toBe(0)
    expect(notes()).toHaveLength(0)
  })

  it('allowlist entries with no role or an unknown role are skipped', async () => {
    fake.docs.set('allowlist/norole@x.com', {})
    fake.docs.set('allowlist/odd@x.com', { role: 42 })
    today([spring('5000')])
    await run()
    expect(notes().map(n => n.toEmail)).toEqual(['boss@x.com'])
  })

  // The allowlist has no inactive flag: offboarding deletes the doc (hr/offboard.ts). A stray `disabled` field is ignored.
  it('an allowlist doc carrying disabled: true is still notified (no such flag exists; removal is deletion)', async () => {
    fake.docs.set('allowlist/gone@x.com', { role: 'admin', disabled: true })
    today([spring('5000')])
    await run()
    expect(notes().map(n => n.toEmail).sort()).toEqual(['boss@x.com', 'gone@x.com'])
  })

  it('a notifyEmail with slashes never writes outside the notifications root', async () => {
    setAlerts({ notifyEmails: ['a/b/c@x.com', 'x/../../crm_settings@x.com'] })
    today([spring('5000')])
    await run()
    const written = [...fake.docs.keys()].filter(k => !k.startsWith('allowlist/') && !k.startsWith('shared_documents/'))
    expect(written.every(k => k.startsWith('meta_alerts/') || k.startsWith('notifications/'))).toBe(true)
  })

  // BUG metaAlerts.ts:90: notifyEmails accepts '/' (metaManageSettings.ts:105), so the doc id splits into path segments.
  // An odd segment count throws, record() rethrows, and the run stops: later recipients, later alerts and every pause are lost.
  it('a notifyEmail containing "/" does not break other recipients, other alerts or pauses', async () => {
    setAlerts({ autoPauseOnCap: true, notifyEmails: ['a/b@x.com'] })
    fake.docs.set('meta_ad_stats/2026-12-18_a', { date: '2026-12-18', campaignId: '111', spend: 500, metaLeads: 5 })
    today([spring('5000', { actions: [{ action_type: 'lead', value: '5' }] })])
    await run()
    expect(alertDocs()).toHaveLength(2)
    expect(notes().filter(n => n.toEmail === 'boss@x.com')).toHaveLength(2)
    expect(posts()).toHaveLength(1)
    expect(notes().every(n => n.k.split('/').length === 2)).toBe(true)
  })

  it('campaign-name HTML is stored as-is in the alert text and notification title (UI must escape it)', async () => {
    const name = '<img src=x onerror=alert(1)><b>Spring</b>'
    fake.docs.set('meta_ad_stats/2026-12-18_a', { date: '2026-12-18', campaignId: '111', spend: 500, metaLeads: 5 })
    today([{ campaign_id: '111', campaign_name: name, spend: '1000', actions: [{ action_type: 'lead', value: '5' }] }])
    await run()
    expect(alertDocs()[0].text).toContain(name)
    expect(notes()[0].title).toContain(name)
  })
})

describe('runSpendWatch auto-pause', () => {
  const twoActive = () => today([spring('2000'), { campaign_id: '222', campaign_name: 'Autumn', spend: '2000', actions: [] }])

  it('autoPause off (default): alerts but no meta_changes and no POST', async () => {
    twoActive()
    await run()
    expect(alertDocs()).toHaveLength(1)
    expect(changes()).toHaveLength(0)
    expect(posts()).toHaveLength(0)
  })

  it('autoPauseOnCap does not pause for a cpl-jump alert', async () => {
    setAlerts({ autoPauseOnCap: true, autoPauseOnCplJump: false })
    fake.docs.set('meta_ad_stats/2026-12-18_a', { date: '2026-12-18', campaignId: '111', spend: 500, metaLeads: 5 })
    today([spring('1000', { actions: [{ action_type: 'lead', value: '5' }] })])
    await run()
    expect(alertDocs()[0]).toMatchObject({ kind: 'cpl-jump', autoPaused: false })
    expect(posts()).toHaveLength(0)
  })

  it('one campaign failing to pause does not stop the others; nothing is ever resumed', async () => {
    setAlerts({ autoPauseOnCap: true })
    twoActive()
    net.postFail.set('111', { status: 400, body: { error: { message: 'Campaign is locked', code: 100 } } })
    await run()
    expect(posts().map(c => [c.url.pathname, c.body])).toEqual([['/111', { status: 'PAUSED' }], ['/222', { status: 'PAUSED' }]])
    expect(posts().some(c => c.body.status === 'ACTIVE')).toBe(false)
    const byObject = Object.fromEntries(changes().map(c => [c.objectId, c]))
    expect(byObject['111']).toMatchObject({ status: 'failed', source: 'auto-pause', requestedBy: 'system:spend-watch', before: 'ACTIVE', after: 'PAUSED', kind: 'status', field: 'status' })
    expect(byObject['222']).toMatchObject({ status: 'applied', source: 'auto-pause', objectName: 'Autumn' })
    expect(byObject['222'].created).toBe(NOW.toISOString())
  })

  it('applyMetaChange throwing is caught, logged and not rethrown', async () => {
    setAlerts({ autoPauseOnCap: true })
    twoActive()
    fake.state.txFail = 1
    await expect(run()).resolves.toBeUndefined()
    expect(console.error).toHaveBeenCalledWith('metaSpendWatch failed', '', expect.stringContaining('ABORTED'))
  })

  // BUG metaAlerts.ts:65-70: the pause loop has no per-campaign try/catch, so one throw from applyMetaChange
  // (e.g. a Firestore transaction abort) skips every later campaign and leaves an orphan 'approved' change.
  it('applyMetaChange throwing for one campaign still pauses the others', async () => {
    setAlerts({ autoPauseOnCap: true })
    twoActive()
    fake.state.txFail = 1
    await run()
    expect(posts().map(c => c.url.pathname)).toEqual(['/222'])
  })

  it('two concurrent runs: exactly one alert doc and one notification set', async () => {
    setAlerts({ notifyRoles: ['admin', 'executive'] })
    today([spring('5000')])
    await Promise.all([run(), run()])
    expect(alertDocs()).toHaveLength(1)
    expect(notes()).toHaveLength(2)
  })

  // BUG metaAlerts.ts:63-70 (record at 85): record() swallows ALREADY_EXISTS but the caller still walks toPause, so the run
  // that lost the alert claim also creates its own meta_changes doc. The claim in applyMetaChange is per change
  // doc, so it does not dedupe across runs: both GET ACTIVE, both POST PAUSED.
  it('two concurrent runs with auto-pause: one meta_change and one POST', async () => {
    setAlerts({ autoPauseOnCap: true })
    today([spring('5000')])
    net.gate = 2
    await Promise.all([run(), run()])
    expect(changes()).toHaveLength(1)
    expect(posts()).toHaveLength(1)
  })
})

describe('runSpendWatch token safety', () => {
  const leaks = (text: string) => [TOKEN, encodeURIComponent(TOKEN), new URLSearchParams({ t: TOKEN }).toString().slice(2)].filter(form => text.includes(form))

  it('a Graph error echoing the token is scrubbed from logs', async () => {
    net.insights = () => ({ status: 400, body: { error: { message: `Invalid OAuth access token ${TOKEN} (${encodeURIComponent(TOKEN)}) access_token=${TOKEN}`, code: 190 } } })
    await run()
    expect(console.error).toHaveBeenCalled()
    expect(leaks(logs())).toEqual([])
  })

  it('a network error carrying the full request URL is scrubbed', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: URL) => { throw new TypeError(`fetch failed ${String(input)}`) }))
    await run()
    expect(console.error).toHaveBeenCalled()
    expect(leaks(logs())).toEqual([])
  })

  it('a thrown fetch error mentioning the token is scrubbed too', async () => {
    net.campaigns = () => { throw new Error(`boom ${TOKEN}`) }
    await run()
    expect(console.error).toHaveBeenCalled()
    expect(leaks(logs())).toEqual([])
  })

  it('a failing pause POST echoing the token leaves it in no Firestore doc and no log', async () => {
    setAlerts({ autoPauseOnCap: true })
    today([spring('5000')])
    net.postFail.set('111', { status: 400, body: { error: { message: `bad token ${TOKEN}`, code: 190 } } })
    await run()
    expect(changes()[0].status).toBe('failed')
    expect(leaks(JSON.stringify([...fake.docs.entries()]))).toEqual([])
    expect(leaks(logs())).toEqual([])
  })
})
