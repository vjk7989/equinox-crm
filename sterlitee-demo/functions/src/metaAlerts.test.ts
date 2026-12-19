import { beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => {
  type Data = Record<string, any>
  const docs = new Map<string, Data>()
  const state = { n: 0 }
  const snap = (path: string) => ({ exists: docs.has(path), id: path.split('/').pop()!, data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) })
  const merge = (path: string, data: Data) => docs.set(path, { ...docs.get(path), ...structuredClone(data) })
  const ref = (path: string) => ({
    path,
    id: path.split('/').pop()!,
    get: async () => snap(path),
    set: async (data: Data) => { docs.set(path, structuredClone(data)) },
    update: async (data: Data) => merge(path, data),
    create: async (data: Data) => {
      if (docs.has(path)) throw Object.assign(new Error('6 ALREADY_EXISTS'), { code: 6 })
      docs.set(path, structuredClone(data))
    },
  })
  const query = (col: string, filters: [string, string, unknown][]) => ({
    where: (f: string, op: string, v: unknown) => query(col, [...filters, [f, op, v]]),
    get: async () => ({
      docs: [...docs.keys()].filter(p => p.startsWith(`${col}/`)).filter(p => filters.every(([f, op, v]) => {
        const x = docs.get(p)![f]
        return op === '==' ? x === v : op === '>=' ? x >= (v as string) : x < (v as string)
      })).map(snap),
    }),
  })
  const db = {
    doc: ref,
    collection: (col: string) => ({ ...query(col, []), add: async (data: Data) => { docs.set(`${col}/add${++state.n}`, structuredClone(data)) }, doc: () => ref(`${col}/auto${++state.n}`) }),
    runTransaction: async (fn: (t: unknown) => Promise<unknown>) => {
      const ops: [string, Data][] = []
      const result = await fn({ get: async (r: { path: string }) => snap(r.path), update: (r: { path: string }, d: Data) => ops.push([r.path, d]) })
      ops.forEach(([p, d]) => merge(p, d))
      return result
    },
  }
  return { docs, db }
})
const graphMock = vi.hoisted(() => vi.fn())
const pagesMock = vi.hoisted(() => vi.fn())

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => '__ts' } }))
vi.mock('firebase-functions/params', () => ({ defineSecret: () => ({ value: () => 'EAAsecrettoken123456' }) }))
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentUpdated: (_o: unknown, h: unknown) => h }))
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (o: unknown, h: unknown) => Object.assign(h as object, { options: o }) }))
vi.mock('./graphClient', async () => ({ ...(await vi.importActual<object>('./graphClient')), graph: graphMock, pages: pagesMock }))

const { runSpendWatch, metaSpendWatch } = await import('./metaAlerts')
const { GraphError } = await import('./graphClient')

const NOW = new Date('2026-12-19T06:00:00Z') // 11:30 IST
const DAY = '2026-12-19'
const rows = () => (p: string) => [...fake.docs.entries()].filter(([k]) => k.startsWith(p)).map(([k, d]) => ({ k, ...d }))
const notes = () => rows()('notifications/')
const alerts = () => rows()('meta_alerts/')
const posts = () => graphMock.mock.calls.filter(([, o]) => o.method === 'POST')
const setAlerts = (over: Record<string, unknown>) => fake.docs.set('shared_documents/crm_settings', { doc: { meta: { adAccountId: 'act_1' }, metaManage: { alerts: over } } })

function meta(spend: string, campaignStatus = 'ACTIVE', leads?: string) {
  pagesMock.mockResolvedValue([{ campaign_id: '111', campaign_name: 'Spring', spend, actions: leads ? [{ action_type: 'lead', value: leads }] : [] }])
  graphMock.mockImplementation(async (path: string, o: any) => {
    if (o.method === 'POST') return { success: true }
    if (path.endsWith('/campaigns')) return { data: [{ id: '111', status: campaignStatus }] }
    return { status: 'ACTIVE' }
  })
}

beforeEach(() => {
  fake.docs.clear()
  graphMock.mockReset()
  pagesMock.mockReset()
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  setAlerts({})
  fake.docs.set('allowlist/boss@x.com', { role: 'admin' })
  fake.docs.set('allowlist/exec@x.com', { role: 'executive' })
})

describe('metaSpendWatch config', () => {
  it('is scheduled hourly in IST with no retry', () => {
    expect((metaSpendWatch as any).options).toMatchObject({ schedule: 'every 60 minutes', timeZone: 'Asia/Kolkata', retryCount: 0, region: 'asia-south1' })
  })
})

describe('runSpendWatch', () => {
  it('is a no-op when alerts are disabled', async () => {
    setAlerts({ enabled: false })
    await runSpendWatch(fake.db as never, 'tok', NOW)
    expect(graphMock).not.toHaveBeenCalled()
    expect(pagesMock).not.toHaveBeenCalled()
    expect(console.info).toHaveBeenCalled()
  })

  it('is a no-op without an ad account', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: {} })
    delete process.env.META_AD_ACCOUNT_ID
    await runSpendWatch(fake.db as never, 'tok', NOW)
    expect(pagesMock).not.toHaveBeenCalled()
  })

  it('queries today campaign insights and statuses once', async () => {
    meta('100')
    await runSpendWatch(fake.db as never, 'tok', NOW)
    expect(pagesMock).toHaveBeenCalledTimes(1)
    expect(pagesMock.mock.calls[0][0]).toBe('act_1/insights')
    expect(pagesMock.mock.calls[0][1].query).toMatchObject({ level: 'campaign', date_preset: 'today', limit: 500 })
    expect(pagesMock.mock.calls[0][2]).toBe(5)
    expect(graphMock.mock.calls.filter(([p]) => p === 'act_1/campaigns')).toHaveLength(1)
    expect(alerts()).toEqual([])
  })

  it('spend cap: alert doc plus notifications to admins only, no pause by default', async () => {
    meta('3250')
    await runSpendWatch(fake.db as never, 'tok', NOW)
    expect(alerts()).toHaveLength(1)
    expect(alerts()[0]).toMatchObject({ k: `meta_alerts/${DAY}_spend-cap_account`, campaignName: '', day: DAY, kind: 'spend-cap', autoPaused: false, notified: 1, value: 3250, threshold: 3000 })
    expect(notes()).toHaveLength(1)
    expect(notes()[0]).toMatchObject({ toEmail: 'boss@x.com', kind: 'meta_spend_alert', read: false, leadId: '' })
    expect(notes()[0].title).toContain('₹3,250')
    expect(posts()).toHaveLength(0)
  })

  it('notifies extra emails too', async () => {
    setAlerts({ notifyEmails: ['Owner@X.com'] })
    meta('3250')
    await runSpendWatch(fake.db as never, 'tok', NOW)
    expect(notes().map(n => n.toEmail).sort()).toEqual(['boss@x.com', 'owner@x.com'])
  })

  it('does not alert twice in the same IST day', async () => {
    meta('3250')
    await runSpendWatch(fake.db as never, 'tok', NOW)
    await runSpendWatch(fake.db as never, 'tok', NOW)
    expect(alerts()).toHaveLength(1)
    expect(notes()).toHaveLength(1)
  })

  it('a concurrent create losing the race sends nothing', async () => {
    meta('3250')
    fake.docs.set(`meta_alerts/${DAY}_spend-cap_account`, { day: 'other' })
    await runSpendWatch(fake.db as never, 'tok', NOW)
    expect(notes()).toHaveLength(0)
  })

  it('cpl jump uses the baseline from earlier days only', async () => {
    meta('1000', 'ACTIVE', '5')
    fake.docs.set('meta_ad_stats/2026-12-18_a1', { date: '2026-12-18', campaignId: '111', spend: 500, metaLeads: 5 })
    fake.docs.set('meta_ad_stats/2026-12-19_a1', { date: DAY, campaignId: '111', spend: 99999, metaLeads: 1 })
    await runSpendWatch(fake.db as never, 'tok', NOW)
    expect(alerts().map(a => a.k)).toEqual([`meta_alerts/${DAY}_cpl-jump_111`])
    expect(alerts()[0].campaignName).toBe('Spring')
  })

  it('auto-pause: creates an approved change and applies it with source auto-pause', async () => {
    setAlerts({ autoPauseOnCap: true })
    meta('3250')
    await runSpendWatch(fake.db as never, 'tok', NOW)
    const change = rows()('meta_changes/')[0]
    expect(change).toMatchObject({ kind: 'status', after: 'PAUSED', requestedBy: 'system:spend-watch', status: 'applied' })
    expect(posts()).toHaveLength(1)
    expect(posts()[0][1].body).toEqual({ status: 'PAUSED' })
    expect(rows()('meta_audit/')[0]).toMatchObject({ source: 'auto-pause', result: 'ok' })
    expect(alerts()[0].autoPaused).toBe(true)
  })

  it('never pauses or resumes without the flag, and skips campaigns not ACTIVE', async () => {
    setAlerts({ autoPauseOnCap: true })
    meta('3250', 'PAUSED')
    await runSpendWatch(fake.db as never, 'tok', NOW)
    expect(rows()('meta_changes/')).toHaveLength(0)
    expect(posts()).toHaveLength(0)
  })

  it('a GraphError is logged scrubbed and not thrown', async () => {
    pagesMock.mockRejectedValue(new GraphError('boom EAAsecrettoken123456', 500, 1, 0, '', true))
    await expect(runSpendWatch(fake.db as never, 'EAAsecrettoken123456', NOW)).resolves.toBeUndefined()
    expect(JSON.stringify((console.error as any).mock.calls)).not.toContain('EAAsecrettoken123456')
    expect(console.error).toHaveBeenCalled()
  })
})
