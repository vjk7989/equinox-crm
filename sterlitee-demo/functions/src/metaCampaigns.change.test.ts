import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Data = Record<string, unknown>

const fake = vi.hoisted(() => {
  const docs = new Map<string, Data>()
  const audits: Data[] = []
  let autoId = 0
  const aliases = new Map<string, string>()
  const db = {
    doc: (raw: string) => { const path = aliases.has(raw) ? `${raw.split('/')[0]}/${aliases.get(raw)}` : raw; return {
      path,
      get: async () => ({ exists: docs.has(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) }),
      update: async (data: Data) => { docs.set(path, { ...(docs.get(path) ?? {}), ...data }) },
    } },
    collection: (name: string) => ({
      // A given id maps to a stable auto-N alias so tests can keep short ids; create() fails on an existing doc like Firestore.
      doc: (key?: string) => {
        const alias = key ? aliases.get(`${name}/${key}`) ?? aliases.set(`${name}/${key}`, `auto-${++autoId}`).get(`${name}/${key}`) : `auto-${++autoId}`
        const path = `${name}/${alias}`
        return {
          path, id: alias as string, set: async (data: Data) => { docs.set(path, data) },
          create: async (data: Data) => { if (docs.has(path)) throw Object.assign(new Error('6 ALREADY_EXISTS'), { code: 6 }); docs.set(path, data) },
        }
      },
      add: async (data: Data) => { if (name === 'meta_audit') audits.push(data) },
    }),
  }
  return { docs, audits, db, reset: () => { docs.clear(); audits.length = 0; autoId = 0; aliases.clear() } }
})
const apply = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => 'applied'))
const approve = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => ({ id: 'appr-1', status: 'pending' })))

const TOKEN = 'sys-token-SECRET-123'
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => 'SERVER_TIME' } }))
vi.mock('firebase-functions/params', () => ({ defineSecret: () => ({ value: () => TOKEN }) }))
vi.mock('firebase-functions/v2/https', () => ({
  onCall: (_options: unknown, handler: unknown) => handler,
  HttpsError: class extends Error { constructor(readonly code: string, message: string) { super(message) } },
}))
vi.mock('./hr/auth', () => ({ requireActor: async () => ({}) }))
vi.mock('./crmApprovals', () => ({ submitServerApproval: approve }))
vi.mock('./metaChangeApply', () => ({ applyMetaChange: apply }))

import { runMetaCampaigns } from './metaCampaigns'

const live = {} as Record<string, Data>
const gets: string[] = []
const posts: string[] = []
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const NOW = new Date('2026-03-10T06:00:00Z')
const marketing = { email: 'm@x.com', role: 'marketing', isAdmin: false, isHr: false }
const admin = { email: 'a@x.com', role: 'admin', isAdmin: true, isHr: true }
const run = (data: Data, who = marketing) => runMetaCampaigns(fake.db as never, who as never, data, TOKEN, 'https://graph.test/v23.0', NOW)
const changes = () => [...fake.docs.entries()].filter(([path]) => path.startsWith('meta_changes/'))

beforeEach(() => {
  fake.reset()
  apply.mockClear()
  approve.mockClear()
  gets.length = 0
  posts.length = 0
  for (const key of Object.keys(live)) delete live[key]
  fake.docs.set('shared_documents/crm_settings', { doc: { meta: { adAccountId: 'act_1', pageId: '555' } } })
  live['11'] = { name: 'Camp', status: 'ACTIVE', effective_status: 'ACTIVE', daily_budget: '100000' }
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    if ((init?.method ?? 'GET') !== 'GET') { posts.push(url.pathname); return json(200, { success: true }) }
    gets.push(url.pathname)
    const found = live[url.pathname.split('/').pop() as string]
    return found ? json(200, found) : json(404, { error: { message: 'gone', code: 100 } })
  })
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

const raise = (amount: number, extra: Data = {}) => ({ action: 'setBudget', level: 'campaign', id: '11', field: 'daily_budget', amount, ...extra })

describe('validation', () => {
  it.each([
    [{ action: 'setStatus', level: 'campaign', id: 'abc', status: 'PAUSED' }],
    [{ action: 'setStatus', level: 'account', id: '11', status: 'PAUSED' }],
    [{ action: 'setStatus', level: 'campaign', id: '11', status: 'DELETED' }],
    [{ action: 'setBudget', level: 'ad', id: '11', field: 'daily_budget', amount: 5 }],
    [raise(0)],
    [raise(-5)],
    [raise(10_000_001)],
    [{ ...raise(5), field: 'budget' }],
    [raise(NaN)],
  ])('%j is invalid-argument, audited, with no Graph call', async data => {
    await expect(run(data)).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(gets).toEqual([])
    expect(fake.audits).toHaveLength(1)
    expect(fake.audits[0]).toMatchObject({ result: 'error' })
  })
})

describe('preview', () => {
  it('without confirm returns needsConfirm, money and verdict and writes nothing', async () => {
    const result = (await run(raise(1100))) as Data
    expect(result).toMatchObject({ needsConfirm: true, verdict: 'ok', money: { dailyDelta: 100, currency: 'INR' } })
    expect(changes()).toEqual([])
    expect(posts).toEqual([])
    expect(apply).not.toHaveBeenCalled()
    expect(fake.audits).toEqual([])
  })
})

describe('guardrail verdicts', () => {
  it('a small raise is applied directly: approved doc, then applyMetaChange once', async () => {
    expect(await run(raise(1100, { confirm: true, expectedBefore: 1000 }))).toEqual({ result: 'applied', changeId: 'auto-1' })
    const [[path, doc]] = changes()
    expect(path).toBe('meta_changes/auto-1')
    expect(doc).toMatchObject({ status: 'approved', kind: 'budget', level: 'campaign', objectId: '11', field: 'daily_budget', before: 1000, after: 1100, requestedBy: 'm@x.com', approvedBy: 'm@x.com', source: 'user', currencyOffset: 100 })
    expect(apply).toHaveBeenCalledTimes(1)
    expect(apply.mock.calls[0][1]).toMatchObject({ id: 'auto-1', objectId: '11', before: 1000, after: 1100 })
    expect(posts).toEqual([])
  })
  it('a big raise creates a pending change and an approval, never applies', async () => {
    const result = (await run(raise(3000, { confirm: true }))) as Data
    expect(result).toEqual({ result: 'pending-approval', changeId: 'auto-1', approvalId: 'appr-1' })
    expect(fake.docs.get('meta_changes/auto-1')).toMatchObject({ status: 'pending', approvalId: 'appr-1', before: 1000, after: 3000 })
    expect(approve.mock.calls[0][1]).toMatchObject({ type: 'meta-budget', subjectId: 'auto-1', amount: 2000, requestedBy: 'm@x.com' })
    expect(apply).not.toHaveBeenCalled()
    expect(fake.audits[0]).toMatchObject({ result: 'pending-approval', approvalId: 'appr-1', changeId: 'auto-1', action: 'setBudget', by: 'm@x.com' })
  })
  it('lowering a budget never needs approval', async () => {
    expect(await run(raise(200, { confirm: true }))).toMatchObject({ result: 'applied' })
    expect(approve).not.toHaveBeenCalled()
  })
  it('above the hard maximum only an admin may go, and the refusal is audited', async () => {
    await expect(run(raise(12000, { confirm: true }))).rejects.toMatchObject({ code: 'permission-denied', message: 'Only an admin can set a daily budget above ₹10,000' })
    expect(changes()).toEqual([])
    expect(fake.audits[0]).toMatchObject({ result: 'error', objectId: '11' })
    expect(await run(raise(12000, { confirm: true }), admin)).toMatchObject({ result: 'applied' })
  })
  it('a failed approval request marks the change failed and rethrows', async () => {
    approve.mockRejectedValueOnce(new Error('boom'))
    await expect(run(raise(3000, { confirm: true }))).rejects.toThrow('boom')
    expect(fake.docs.get('meta_changes/auto-1')).toMatchObject({ status: 'failed' })
  })
})

describe('live checks', () => {
  it('aborts when the live budget differs from expectedBefore', async () => {
    const result = await run(raise(1100, { confirm: true, expectedBefore: 900 }))
    expect(result).toEqual({ result: 'aborted', message: 'Changed on Meta since you loaded it. Refresh and try again.' })
    expect(changes()).toEqual([])
    expect(fake.audits[0]).toMatchObject({ result: 'stale' })
  })
  it('aborts when the live status differs from expectedBefore (case-insensitive match otherwise)', async () => {
    expect(await run({ action: 'setStatus', level: 'campaign', id: '11', status: 'PAUSED', confirm: true, expectedBefore: 'PAUSED' })).toMatchObject({ result: 'aborted' })
    expect(await run({ action: 'setStatus', level: 'campaign', id: '11', status: 'PAUSED', confirm: true, expectedBefore: 'active' })).toMatchObject({ result: 'applied' })
  })
  it('refuses an ad set budget when the campaign owns the budget', async () => {
    live['22'] = { name: 'Set', status: 'ACTIVE', daily_budget: '50000', campaign: { daily_budget: '100000' } }
    await expect(run({ action: 'setBudget', level: 'adset', id: '22', field: 'daily_budget', amount: 600, confirm: true })).rejects.toMatchObject({ code: 'failed-precondition', message: 'This campaign controls its budget at campaign level.' })
    expect(fake.audits).toHaveLength(1)
  })
  it('an ad set with its own budget under a campaign without one can be changed', async () => {
    live['22'] = { name: 'Set', status: 'ACTIVE', daily_budget: '50000', campaign: { name: 'x' } }
    expect(await run({ action: 'setBudget', level: 'adset', id: '22', field: 'daily_budget', amount: 600, confirm: true })).toMatchObject({ result: 'applied' })
    expect(gets[0]).toBe('/v23.0/22')
  })
  it('a lifetime budget is judged by its daily equivalent over the remaining days', async () => {
    live['33'] = { name: 'Life', status: 'ACTIVE', lifetime_budget: '1000000', stop_time: '2026-03-20T06:00:00Z' }
    const result = (await run({ action: 'setBudget', level: 'campaign', id: '33', field: 'lifetime_budget', amount: 20000 })) as { money: { dailyDelta: number }; verdict: string }
    expect(result.money.dailyDelta).toBe(1000)
    expect(result.verdict).toBe('approval')
  })
  it('a budget field the object does not have is a failed-precondition', async () => {
    await expect(run({ ...raise(5), field: 'lifetime_budget', confirm: true })).rejects.toMatchObject({ code: 'failed-precondition' })
  })
  it('the same value is unchanged, with no change doc', async () => {
    expect(await run(raise(1000, { confirm: true }))).toEqual({ result: 'unchanged' })
    expect(await run({ action: 'setStatus', level: 'campaign', id: '11', status: 'ACTIVE', confirm: true })).toEqual({ result: 'unchanged' })
    expect(changes()).toEqual([])
  })
})

describe('status', () => {
  it('pausing is applied without approval', async () => {
    expect(await run({ action: 'setStatus', level: 'campaign', id: '11', status: 'PAUSED', confirm: true })).toMatchObject({ result: 'applied' })
    expect(fake.docs.get('meta_changes/auto-1')).toMatchObject({ kind: 'status', field: 'status', before: 'ACTIVE', after: 'PAUSED', money: { dailyDelta: -1000 } })
  })
  it('resuming a big campaign needs approval', async () => {
    live['11'] = { name: 'Camp', status: 'PAUSED', daily_budget: '500000' }
    expect(await run({ action: 'setStatus', level: 'campaign', id: '11', status: 'ACTIVE', confirm: true })).toMatchObject({ result: 'pending-approval' })
    expect(fake.docs.get('meta_changes/auto-1')).toMatchObject({ field: 'status', before: 'PAUSED', after: 'ACTIVE', money: { dailyDelta: 5000 } })
  })
  it('resuming an ad uses its ad set budget', async () => {
    live['44'] = { name: 'Ad', status: 'PAUSED', adset: { daily_budget: '50000', campaign: {} } }
    const result = (await run({ action: 'setStatus', level: 'ad', id: '44', status: 'ACTIVE' })) as { money: { dailyDelta: number }; verdict: string }
    expect(result).toMatchObject({ money: { dailyDelta: 500 }, verdict: 'ok' })
  })
  it('resuming an ad with a campaign-level budget uses the campaign budget', async () => {
    live['44'] = { name: 'Ad', status: 'PAUSED', adset: { campaign: { daily_budget: '400000' } } }
    expect(await run({ action: 'setStatus', level: 'ad', id: '44', status: 'ACTIVE' })).toMatchObject({ money: { dailyDelta: 4000 }, verdict: 'approval' })
  })
})

describe('safety', () => {
  it('never sends a POST itself and never leaks the token', async () => {
    await run(raise(1100, { confirm: true }))
    await run(raise(3000, { confirm: true }))
    expect(posts).toEqual([])
    expect(JSON.stringify([fake.audits, [...fake.docs.values()]])).not.toContain(TOKEN)
  })
  it('a Graph #200 on the live read is permission-denied', async () => {
    vi.stubGlobal('fetch', async () => json(403, { error: { message: `no ${TOKEN}`, code: 200 } }))
    const error = await run(raise(1100, { confirm: true })).catch(e => e as Error)
    expect(error).toMatchObject({ code: 'permission-denied' })
    expect((error as Error).message).not.toContain(TOKEN)
  })
})
