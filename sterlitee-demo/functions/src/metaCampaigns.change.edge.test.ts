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
const signedIn = vi.hoisted(() => ({ actor: { email: 'm@x.com', role: 'marketing', isAdmin: false, isHr: false } as Data }))

const TOKEN = 'EAABsbCS1iHgBAKZC+tok/en=ZDZD'
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => 'SERVER_TIME' } }))
vi.mock('firebase-functions/params', () => ({ defineSecret: () => ({ value: () => TOKEN }) }))
vi.mock('firebase-functions/v2/https', () => ({
  onCall: (_options: unknown, handler: unknown) => handler,
  HttpsError: class extends Error { constructor(readonly code: string, message: string) { super(message) } },
}))
vi.mock('./hr/auth', () => ({ requireActor: async () => signedIn.actor }))
vi.mock('./crmApprovals', () => ({ submitServerApproval: approve }))
vi.mock('./metaChangeApply', () => ({ applyMetaChange: apply }))

import { metaCampaigns, runMetaCampaigns } from './metaCampaigns'
import { mayRunAdSync } from './metaAdsLib'

const live = {} as Record<string, Data>
const gets: URL[] = []
const posts: string[] = []
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const NOW = new Date('2026-03-10T06:00:00Z')
const marketing = { email: 'm@x.com', role: 'marketing', isAdmin: false, isHr: false }
const admin = { email: 'a@x.com', role: 'admin', isAdmin: true, isHr: true }
const run = (data: Data, who: Data = marketing) => runMetaCampaigns(fake.db as never, who as never, data, TOKEN, 'https://graph.test/v23.0', NOW)
const changes = () => [...fake.docs.entries()].filter(([path]) => path.startsWith('meta_changes/'))
const settings = (extra: Data = {}) => fake.docs.set('shared_documents/crm_settings', { doc: { meta: { adAccountId: 'act_1', pageId: '555' }, permissions: { marketingRoles: ['marketing'] }, ...extra } })
const nothingWritten = () => {
  expect(changes()).toEqual([])
  expect(apply).not.toHaveBeenCalled()
  expect(approve).not.toHaveBeenCalled()
  expect(posts).toEqual([])
}

beforeEach(() => {
  fake.reset()
  apply.mockClear()
  approve.mockClear()
  gets.length = 0
  posts.length = 0
  signedIn.actor = { ...marketing }
  for (const key of Object.keys(live)) delete live[key]
  settings()
  live['11'] = { name: 'Camp', status: 'ACTIVE', effective_status: 'ACTIVE', daily_budget: '100000' }
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    if ((init?.method ?? 'GET') !== 'GET') { posts.push(url.pathname); return json(200, { success: true }) }
    gets.push(url)
    const found = live[url.pathname.split('/').pop() as string]
    return found ? json(200, found) : json(404, { error: { message: 'gone', code: 100 } })
  })
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.spyOn(console, 'log').mockImplementation(() => undefined)
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

const raise = (amount: unknown, extra: Data = {}) => ({ action: 'setBudget', level: 'campaign', id: '11', field: 'daily_budget', amount, ...extra })
const setStatus = (id: string, status: string, extra: Data = {}, level = 'campaign') => ({ action: 'setStatus', level, id, status, ...extra })

// AC1
describe('input validation (edge)', () => {
  it.each([
    ['id with letters', setStatus('12a', 'PAUSED')],
    ['id negative', setStatus('-11', 'PAUSED')],
    ['id with dot', setStatus('1.1', 'PAUSED')],
    ['id as path traversal', setStatus('11/../act_1', 'PAUSED')],
    ['id empty', setStatus('', 'PAUSED')],
    ['id as a number type', { ...setStatus('11', 'PAUSED'), id: 11 }],
    ['id non-ASCII digits', setStatus('١١', 'PAUSED')],
    ['level missing', { action: 'setStatus', id: '11', status: 'PAUSED' }],
    ['level wrong case', setStatus('11', 'PAUSED', {}, 'Campaign')],
    ['level account', setStatus('11', 'PAUSED', {}, 'account')],
    ['setBudget level ad', { ...raise(500), level: 'ad' }],
    ['status lowercase', setStatus('11', 'active')],
    ['status ARCHIVED', setStatus('11', 'ARCHIVED')],
    ['status missing', { action: 'setStatus', level: 'campaign', id: '11' }],
    ['field missing', { ...raise(500), field: undefined }],
    ['field spend_cap', { ...raise(500), field: 'spend_cap' }],
    ['amount as string', raise('1100')],
    ['amount null', raise(null)],
    ['amount missing', raise(undefined)],
    ['amount Infinity', raise(Infinity)],
    ['amount -0', raise(-0)],
    ['amount 0', raise(0)],
    ['amount 10,000,000.01', raise(10_000_000.01)],
    ['amount boxed object', raise({ valueOf: () => 1100 })],
  ])('%s is invalid-argument, audited once, with no Graph call', async (_label, data) => {
    await expect(run(data as Data)).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(gets).toEqual([])
    expect(fake.audits).toHaveLength(1)
    expect(fake.audits[0]).toMatchObject({ result: 'error', action: (data as Data).action })
    nothingWritten()
  })

  it('amount exactly 10,000,000 passes validation (admin-only for marketing, applied for admin)', async () => {
    expect(await run(raise(10_000_000))).toMatchObject({ needsConfirm: true, verdict: 'admin-only' })
    expect(await run(raise(10_000_000, { confirm: true }), admin)).toMatchObject({ result: 'applied' })
    expect(apply).toHaveBeenCalledTimes(1)
  })

  it('id and level are trimmed before validation', async () => {
    expect(await run({ ...raise(1100), id: ' 11 ', level: ' campaign ' })).toMatchObject({ needsConfirm: true })
    expect(gets[0].pathname).toBe('/v23.0/11')
  })

  // BUG: text(data.id, 40) slices before the regex, so a 41+ digit id is silently retargeted to its first 40 digits.
  it('an id longer than 40 digits is rejected, not truncated to another object id', async () => {
    const id = '1'.repeat(40) + '9'
    await expect(run(setStatus(id, 'PAUSED'))).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(gets).toEqual([])
  })

  // BUG: 0.001 passes the > 0 check, but toMinor(0.001) is 0 paise, so applyMetaChange would POST daily_budget '0'.
  it('amount 0.001 (rounds to 0 paise) is rejected', async () => {
    await expect(run(raise(0.001, { confirm: true }))).rejects.toMatchObject({ code: 'invalid-argument' })
    nothingWritten()
  })
})

// AC2
describe('live read', () => {
  it.each([
    ['campaign', 'name,status,effective_status,daily_budget,lifetime_budget,stop_time'],
    ['adset', 'name,status,effective_status,daily_budget,lifetime_budget,end_time,campaign{daily_budget,lifetime_budget,stop_time}'],
    ['ad', 'name,status,effective_status,adset{daily_budget,lifetime_budget,end_time,campaign{daily_budget,lifetime_budget,stop_time}}'],
  ])('%s reads once with its own field list', async (level, fields) => {
    live['11'] = { name: 'X', status: 'PAUSED', daily_budget: '100000', adset: { daily_budget: '100000' } }
    await run(setStatus('11', 'ACTIVE', {}, level))
    expect(gets).toHaveLength(1)
    expect(gets[0].searchParams.get('fields')).toBe(fields)
  })

  it('a nested campaign with budgets as minor-unit strings is read as rupees', async () => {
    live['44'] = { name: 'Ad', status: 'PAUSED', adset: { campaign: { daily_budget: '250050' } } }
    expect(await run(setStatus('44', 'ACTIVE', {}, 'ad'))).toMatchObject({ money: { dailyDelta: 2500.5 } })
  })

  it("a nested campaign budget of '0' means no campaign budget, so an adset budget may be changed", async () => {
    live['22'] = { name: 'Set', status: 'ACTIVE', daily_budget: '50000', campaign: { daily_budget: '0', lifetime_budget: '0' } }
    expect(await run({ action: 'setBudget', level: 'adset', id: '22', field: 'daily_budget', amount: 550 })).toMatchObject({ needsConfirm: true, verdict: 'ok' })
  })

  it.each([
    [100, 400, 'Unsupported get request'],
    [190, 401, `Invalid OAuth access token ${TOKEN}`],
  ])('a Graph #%i on the live read is unavailable, scrubbed, and is audited as an error and writes nothing', async (code, status, message) => {
    vi.stubGlobal('fetch', async (input: string | URL | Request) => {
      gets.push(new URL(String(input)))
      return json(status, { error: { message: `${message} ${encodeURIComponent(TOKEN)} access_token=${TOKEN}`, code } })
    })
    const error = (await run(raise(1100, { confirm: true })).catch(e => e)) as { code: string; message: string }
    expect(error.code).toBe(code === 190 ? 'failed-precondition' : 'unavailable')
    expect(error.message).not.toContain(TOKEN)
    expect(error.message).not.toContain(encodeURIComponent(TOKEN))
    expect(error.message).not.toContain('EAABsbCS1iHgBAKZC')
    expect(gets).toHaveLength(1)
    expect(fake.audits).toHaveLength(1)
    expect(fake.audits[0]).toMatchObject({ result: 'error', objectId: '11' })
    expect(JSON.stringify(fake.audits)).not.toContain('EAABsbCS1iHgBAKZC')
    nothingWritten()
  })
})

// AC3
describe('stale check (edge)', () => {
  it("expectedBefore as a string '1000' matches a live 1000", async () => {
    expect(await run(raise(1100, { confirm: true, expectedBefore: '1000' }))).toMatchObject({ result: 'applied' })
  })

  it('expectedBefore sent in minor units (100000) by mistake is stale, audited, and writes nothing', async () => {
    expect(await run(raise(1100, { confirm: true, expectedBefore: 100000 }))).toMatchObject({ result: 'aborted' })
    expect(fake.audits).toHaveLength(1)
    expect(fake.audits[0]).toMatchObject({ result: 'stale', before: 1000, after: 1100 })
    nothingWritten()
  })

  it('expectedBefore missing skips the check and proceeds', async () => {
    expect(await run(raise(1100, { confirm: true }))).toMatchObject({ result: 'applied' })
  })

  it('expectedBefore null is treated as 0 and is stale', async () => {
    expect(await run(raise(1100, { confirm: true, expectedBefore: null }))).toMatchObject({ result: 'aborted' })
  })

  it('a difference within half a paisa is not stale; one paisa is', async () => {
    expect(await run(raise(1100, { expectedBefore: 1000.004 }))).toMatchObject({ needsConfirm: true })
    expect(await run(raise(1100, { expectedBefore: 1000.01 }))).toMatchObject({ result: 'aborted' })
  })

  // BUG: Number('abc') is NaN and Math.abs(NaN - x) > 0.005 is false, so a garbage expectedBefore passes the stale check.
  it.each([['abc'], ['1,000'], [{}], [NaN]])('a non-numeric expectedBefore %j is stale, not a pass', async expectedBefore => {
    live['11'] = { name: 'Camp', status: 'ACTIVE', daily_budget: '500000' }
    expect(await run(raise(5100, { confirm: true, expectedBefore }))).toMatchObject({ result: 'aborted' })
    nothingWritten()
  })

  it('status expectedBefore is case-insensitive both ways (live lowercase too)', async () => {
    live['11'] = { name: 'Camp', status: 'active', daily_budget: '100000' }
    expect(await run(setStatus('11', 'PAUSED', { confirm: true, expectedBefore: 'Active' }))).toMatchObject({ result: 'applied' })
  })

  it('status expectedBefore as a non-string is stale', async () => {
    expect(await run(setStatus('11', 'PAUSED', { confirm: true, expectedBefore: 1 }))).toMatchObject({ result: 'aborted' })
    expect(fake.audits[0]).toMatchObject({ result: 'stale' })
  })
})

// AC4
describe('refusals (edge)', () => {
  it('a lifetime budget on an adset inside a lifetime-budget campaign is refused, audited', async () => {
    live['22'] = { name: 'Set', status: 'ACTIVE', lifetime_budget: '50000', campaign: { lifetime_budget: '1000000' } }
    await expect(run({ action: 'setBudget', level: 'adset', id: '22', field: 'lifetime_budget', amount: 600 })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(fake.audits).toHaveLength(1)
    expect(fake.audits[0]).toMatchObject({ result: 'error', objectId: '22' })
    nothingWritten()
  })

  it('a refusal happens even without confirm (preview), so the preview cannot show a budget edit that will be refused', async () => {
    live['11'] = { name: 'Camp', status: 'ACTIVE' }
    await expect(run(raise(500))).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(fake.audits).toHaveLength(1)
  })

  it("a campaign whose budgets are '0' has no budget to change", async () => {
    live['11'] = { name: 'Camp', status: 'ACTIVE', daily_budget: '0', lifetime_budget: '0' }
    await expect(run(raise(500, { confirm: true }))).rejects.toMatchObject({ code: 'failed-precondition' })
  })
})

// AC5
describe('money (edge)', () => {
  it('a lifetime budget whose end time is in the past is spread over one day (whole budget per day)', async () => {
    live['33'] = { name: 'Life', status: 'ACTIVE', lifetime_budget: '1000000', stop_time: '2026-03-01T00:00:00Z' }
    const result = (await run({ action: 'setBudget', level: 'campaign', id: '33', field: 'lifetime_budget', amount: 10500 })) as { money: { dailyDelta: number }; verdict: string }
    expect(result.money.dailyDelta).toBe(500)
    expect(result.verdict).toBe('admin-only')
  })

  it('a lifetime budget with an unparseable end time is treated as the whole budget per day', async () => {
    live['33'] = { name: 'Life', status: 'ACTIVE', lifetime_budget: '100000', stop_time: 'not-a-date' }
    expect(await run({ action: 'setBudget', level: 'campaign', id: '33', field: 'lifetime_budget', amount: 1100 })).toMatchObject({ money: { dailyDelta: 100 } })
  })

  it('a resume of an adset under a lifetime campaign uses the campaign stop_time', async () => {
    live['22'] = { name: 'Set', status: 'PAUSED', campaign: { lifetime_budget: '1000000', stop_time: '2026-03-20T06:00:00Z' } }
    expect(await run(setStatus('22', 'ACTIVE', {}, 'adset'))).toMatchObject({ money: { dailyDelta: 1000 } })
  })

  it('an ad uses the adset budget before the campaign budget', async () => {
    live['44'] = { name: 'Ad', status: 'PAUSED', adset: { daily_budget: '30000', campaign: { daily_budget: '900000' } } }
    expect(await run(setStatus('44', 'ACTIVE', {}, 'ad'))).toMatchObject({ money: { dailyDelta: 300 } })
  })
})

// AC5 / fail-closed money
describe('unknown money', () => {
  it('an ad with no adset or campaign budget fails closed: approval for marketing, never ok', async () => {
    live['44'] = { name: 'Ad', status: 'PAUSED', adset: { campaign: {} } }
    const result = (await run(setStatus('44', 'ACTIVE', {}, 'ad'))) as { verdict: string; money: { dailyDelta: number; text: string } }
    expect(result.verdict).toBe('approval')
    expect(Number.isNaN(result.money.dailyDelta)).toBe(true)
    expect(result.money.text).toMatch(/can't be calculated/)
  })

  it('a campaign without campaign budget (budgets on adsets) is also unknown money on resume', async () => {
    live['11'] = { name: 'Camp', status: 'PAUSED' }
    expect(await run(setStatus('11', 'ACTIVE'))).toMatchObject({ verdict: 'approval' })
  })

  it('unknown money with a missing adset object fails closed too', async () => {
    live['44'] = { name: 'Ad', status: 'PAUSED' }
    expect(await run(setStatus('44', 'ACTIVE', {}, 'ad'))).toMatchObject({ verdict: 'approval' })
  })

  it('unknown money that needs approval is refused, so no NaN amount is ever sent', async () => {
    live['44'] = { name: 'Ad', status: 'PAUSED', adset: { campaign: {} } }
    await expect(run(setStatus('44', 'ACTIVE', { confirm: true }, 'ad'))).rejects.toMatchObject({ code: 'failed-precondition', message: "Spend can't be calculated for this item. Change it at ad set or campaign level." })
    expect(approve).not.toHaveBeenCalled()
    expect(fake.audits[0]).toMatchObject({ result: 'error' })
  })

  it('pausing with unknown money is still ok (lowering never needs approval)', async () => {
    live['44'] = { name: 'Ad', status: 'ACTIVE', adset: { campaign: {} } }
    expect(await run(setStatus('44', 'PAUSED', { confirm: true }, 'ad'))).toMatchObject({ result: 'applied' })
  })
})

// AC6
describe('confirm must be exactly true', () => {
  it.each([['true'], [1], [{}], ['yes'], [null]])('confirm %j only previews: no doc, no apply, no approval, no audit', async confirm => {
    expect(await run(raise(3000, { confirm }))).toMatchObject({ needsConfirm: true, verdict: 'approval' })
    expect(await run(setStatus('11', 'PAUSED', { confirm }))).toMatchObject({ needsConfirm: true, verdict: 'ok' })
    nothingWritten()
    expect(fake.audits).toEqual([])
  })

  it('preview of an admin-only change does not audit or throw', async () => {
    expect(await run(raise(12000))).toMatchObject({ needsConfirm: true, verdict: 'admin-only' })
    expect(fake.audits).toEqual([])
  })
})

// AC7
describe('verdicts (edge)', () => {
  it("'ok' creates exactly one approved user doc and applies it once with that id", async () => {
    expect(await run(raise(1100, { confirm: true }))).toEqual({ result: 'applied', changeId: 'auto-1' })
    expect(changes()).toHaveLength(1)
    expect(fake.docs.get('meta_changes/auto-1')).toMatchObject({ status: 'approved', source: 'user', currencyOffset: 100, requestedBy: 'm@x.com', approvedBy: 'm@x.com' })
    expect(apply).toHaveBeenCalledTimes(1)
    expect(apply.mock.calls[0][1]).toMatchObject({ id: 'auto-1', after: 1100, source: 'user' })
    expect(approve).not.toHaveBeenCalled()
  })

  it("'approval' submits the rounded daily delta and the doc id as subject", async () => {
    await run(raise(3000.6, { confirm: true }))
    expect(approve).toHaveBeenCalledTimes(1)
    expect(approve.mock.calls[0][1]).toMatchObject({ type: 'meta-budget', subjectId: 'auto-1', amount: 2001, requestedBy: 'm@x.com' })
    expect(apply).not.toHaveBeenCalled()
  })

  it("'approval' submit failure marks failed, rethrows the same error, and has no approvalId", async () => {
    const boom = new Error('approvals down')
    approve.mockRejectedValueOnce(boom)
    await expect(run(raise(3000, { confirm: true }))).rejects.toBe(boom)
    const doc = fake.docs.get('meta_changes/auto-1') as Data
    expect(doc).toMatchObject({ status: 'failed' })
    expect(doc.approvalId).toBeUndefined()
    expect(apply).not.toHaveBeenCalled()
  })

  it("'admin-only' is audited with before/after and denied with no doc", async () => {
    await expect(run(raise(10_001, { confirm: true }))).rejects.toMatchObject({ code: 'permission-denied' })
    expect(fake.audits).toHaveLength(1)
    expect(fake.audits[0]).toMatchObject({ result: 'error', before: 1000, after: 10_001 })
    nothingWritten()
  })

  it('a marketing raise of exactly 20% is ok; one paisa more is approval', async () => {
    expect(await run(raise(1200))).toMatchObject({ verdict: 'ok' })
    expect(await run(raise(1200.01))).toMatchObject({ verdict: 'approval' })
  })

  it('a marketing raise of exactly ₹2000 (under 20%) is ok; one paisa more is approval', async () => {
    settings({ metaManage: { guardrails: { hardMaxDailyBudget: 50_000 } } })
    live['11'] = { name: 'Camp', status: 'ACTIVE', daily_budget: '2000000' }
    expect(await run(raise(22_000))).toMatchObject({ verdict: 'ok' })
    expect(await run(raise(22_000.01))).toMatchObject({ verdict: 'approval' })
  })

  it('a marketing resume of exactly ₹2000/day is ok; ₹2000.01 is approval', async () => {
    live['11'] = { name: 'Camp', status: 'PAUSED', daily_budget: '200000' }
    expect(await run(setStatus('11', 'ACTIVE'))).toMatchObject({ verdict: 'ok' })
    live['11'] = { name: 'Camp', status: 'PAUSED', daily_budget: '200001' }
    expect(await run(setStatus('11', 'ACTIVE'))).toMatchObject({ verdict: 'approval' })
  })

  it('a marketing resume above the hard max is admin-only', async () => {
    live['11'] = { name: 'Camp', status: 'PAUSED', daily_budget: '1000100' }
    await expect(run(setStatus('11', 'ACTIVE', { confirm: true }))).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it('an admin is ok even for 10x the hard max and for unknown money', async () => {
    expect(await run(raise(100_000, { confirm: true }), admin)).toMatchObject({ result: 'applied' })
    live['44'] = { name: 'Ad', status: 'PAUSED', adset: {} }
    expect(await run(setStatus('44', 'ACTIVE', {}, 'ad'), admin)).toMatchObject({ verdict: 'ok' })
  })
})

// AC8
describe('no-op', () => {
  it('pausing an already-paused object is unchanged and writes nothing, even with a matching expectedBefore', async () => {
    live['11'] = { name: 'Camp', status: 'PAUSED', daily_budget: '100000' }
    expect(await run(setStatus('11', 'PAUSED', { confirm: true, expectedBefore: 'paused' }))).toEqual({ result: 'unchanged' })
    nothingWritten()
    expect(fake.audits).toEqual([])
  })

  it('a budget equal to the live value is unchanged with or without confirm', async () => {
    expect(await run(raise(1000))).toEqual({ result: 'unchanged' })
    expect(await run(raise(1000, { confirm: true }))).toEqual({ result: 'unchanged' })
    nothingWritten()
  })

  // Behaviour: the comparison uses `status`, not `effective_status`.
  it('resuming an ACTIVE object whose effective_status is CAMPAIGN_PAUSED is unchanged (status, not effective_status, is used)', async () => {
    live['22'] = { name: 'Set', status: 'ACTIVE', effective_status: 'CAMPAIGN_PAUSED', daily_budget: '500000', campaign: {} }
    expect(await run(setStatus('22', 'ACTIVE', { confirm: true }, 'adset'))).toEqual({ result: 'unchanged' })
    nothingWritten()
  })

  it('a stale status beats the no-op (stale is checked first)', async () => {
    live['11'] = { name: 'Camp', status: 'PAUSED', daily_budget: '100000' }
    expect(await run(setStatus('11', 'PAUSED', { confirm: true, expectedBefore: 'ACTIVE' }))).toMatchObject({ result: 'aborted' })
  })
})

// AC9
describe('role normalisation', () => {
  it("' Admin ' is treated as admin for the verdict", async () => {
    expect(await run(raise(12_000, { confirm: true }), { ...admin, role: ' Admin ' })).toMatchObject({ result: 'applied' })
  })

  it("' MARKETING ' is not admin: a 3000 raise needs approval", async () => {
    expect(await run(raise(3000), { ...marketing, role: ' MARKETING ' })).toMatchObject({ verdict: 'approval' })
  })

  it('an empty role gets no admin shortcut', async () => {
    expect(await run(raise(12_000), { ...marketing, role: '' })).toMatchObject({ verdict: 'admin-only' })
  })
})

describe('callable gate (mayRunAdSync)', () => {
  const call = (data: Data) => (metaCampaigns as unknown as (request: { data: Data }) => Promise<unknown>)({ data })

  it('executive is denied before any Graph call', async () => {
    signedIn.actor = { email: 'e@x.com', role: 'executive', isAdmin: false, isHr: false }
    await expect(call(raise(1100, { confirm: true }))).rejects.toMatchObject({ code: 'permission-denied' })
    expect(gets).toEqual([])
    nothingWritten()
  })

  it('marketing (listed) and admin pass the gate', async () => {
    expect(await call(raise(1100))).toMatchObject({ needsConfirm: true })
    signedIn.actor = { ...admin }
    expect(await call(raise(1100))).toMatchObject({ needsConfirm: true })
  })

  it('mayRunAdSync: executive false, marketing true when listed, false when not', () => {
    expect(mayRunAdSync('executive', { marketingRoles: ['marketing'] })).toBe(false)
    expect(mayRunAdSync('marketing', { marketingRoles: ['marketing'] })).toBe(true)
    expect(mayRunAdSync('marketing', {})).toBe(false)
    expect(mayRunAdSync('admin', undefined)).toBe(true)
  })

  // Behaviour: the gate compares the raw role, so ' admin ' is denied at the callable even though change() would trim it.
  it("the gate does not trim: ' admin ' is denied at the callable", async () => {
    signedIn.actor = { ...admin, role: ' admin ' }
    await expect(call(raise(1100))).rejects.toMatchObject({ code: 'permission-denied' })
  })
})

describe('concurrency', () => {
  it("two concurrent identical 'ok' confirms create one doc and apply once; the second gets the existing state", async () => {
    const results = await Promise.all([run(raise(1100, { confirm: true, expectedBefore: 1000 })), run(raise(1100, { confirm: true, expectedBefore: 1000 }))])
    expect(results[0]).toEqual({ result: 'applied', changeId: 'auto-1' })
    expect(results[1]).toEqual({ result: 'applying', changeId: 'auto-1' })
    expect(changes()).toHaveLength(1)
    expect(apply).toHaveBeenCalledTimes(1)
  })

  it("two concurrent identical 'approval' confirms create one pending doc and one approval request", async () => {
    const results = await Promise.all([run(raise(3000, { confirm: true })), run(raise(3000, { confirm: true }))])
    expect(results[0]).toMatchObject({ result: 'pending-approval', changeId: 'auto-1' })
    expect(results[1]).toMatchObject({ result: 'pending-approval', changeId: 'auto-1' })
    expect(changes()).toHaveLength(1)
    expect(approve).toHaveBeenCalledTimes(1)
  })

  it('a different amount or another minute is a different change', async () => {
    await run(raise(1100, { confirm: true }))
    await run(raise(1150, { confirm: true }))
    expect(changes()).toHaveLength(2)
  })

  it('a failed approval submit is audited as an error', async () => {
    approve.mockRejectedValueOnce(new Error('boom'))
    await expect(run(raise(3000, { confirm: true }))).rejects.toThrow('boom')
    expect(fake.audits.at(-1)).toMatchObject({ result: 'error' })
  })
})

describe('token and HTML hygiene', () => {
  it('no token in docs, audits, approval summaries, results or console across ok, approval, refusal and stale paths', async () => {
    const results: unknown[] = []
    results.push(await run(raise(1100, { confirm: true })))
    results.push(await run(raise(3000, { confirm: true })))
    results.push(await run(raise(1100, { confirm: true, expectedBefore: 5 })))
    results.push(await run(raise(99_999, { confirm: true })).catch(e => ({ code: e.code, message: e.message })))
    results.push(await run(raise(5, { field: 'lifetime_budget', confirm: true })).catch(e => ({ code: e.code, message: e.message })))
    const consoleCalls = [console.warn, console.error, console.log].flatMap(fn => (fn as unknown as { mock: { calls: unknown[] } }).mock.calls)
    const blob = JSON.stringify([fake.audits, [...fake.docs.values()], approve.mock.calls, results, consoleCalls])
    for (const form of [TOKEN, encodeURIComponent(TOKEN), 'EAABsbCS1iHgBAKZC']) expect(blob).not.toContain(form)
    for (const url of gets) expect(url.searchParams.get('access_token')).toBe(TOKEN)
  })

  // Behaviour: the name is stored verbatim (trimmed, max 200 chars); escaping is the UI's job.
  it('an objectName with HTML is stored verbatim, capped at 200 chars, and never executed or rewritten', async () => {
    const html = '<img src=x onerror=alert(1)><script>alert(2)</script>'
    live['11'] = { name: `  ${html}${' y'.repeat(200)}`, status: 'ACTIVE', daily_budget: '100000' }
    await run(raise(3000, { confirm: true }))
    const name = (fake.docs.get('meta_changes/auto-1') as Data).objectName as string
    expect(name.startsWith(html)).toBe(true)
    expect(name).toHaveLength(200)
    expect((approve.mock.calls[0][1] as Data).summary).toContain('<script>')
    expect(fake.audits[0]).toMatchObject({ objectName: name })
  })
})
