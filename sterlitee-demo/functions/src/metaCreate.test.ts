import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Data = Record<string, unknown>

const fake = vi.hoisted(() => {
  const docs = new Map<string, Data>()
  const audits: Data[] = []
  let autoId = 0
  let queue: Promise<unknown> = Promise.resolve()
  const db = {
    doc: (path: string) => ({
      path,
      get: async () => ({ exists: docs.has(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) }),
      update: async (data: Data) => { docs.set(path, { ...(docs.get(path) ?? {}), ...data }) },
    }),
    // Transactions run one at a time, like a contended Firestore transaction would resolve.
    runTransaction: async (work: (tx: unknown) => Promise<unknown>) => {
      const turn = queue.then(async () => work({
        get: async (ref: { get: () => Promise<unknown> }) => ref.get(),
        update: (ref: { update: (data: Data) => Promise<void> }, data: Data) => { void ref.update(data) },
      }))
      queue = turn.catch(() => undefined)
      return turn
    },
    collection: (name: string) => ({
      doc: () => {
        const id = `${name === 'meta_builds' ? 'b' : 'c'}${++autoId}`
        return { path: `${name}/${id}`, id, set: async (data: Data) => { docs.set(`${name}/${id}`, data) } }
      },
      add: async (data: Data) => { if (name === 'meta_audit') audits.push(data) },
    }),
  }
  return { docs, audits, db, reset: () => { docs.clear(); audits.length = 0; autoId = 0 } }
})
const approve = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => ({ id: 'appr-1', status: 'pending' })))

const TOKEN = 'sys-token-SECRET-123'
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => 'SERVER_TIME', delete: () => 'DELETE' } }))
vi.mock('firebase-functions/params', () => ({ defineSecret: () => ({ value: () => TOKEN }) }))
vi.mock('firebase-functions/v2/https', () => ({
  onCall: (_options: unknown, handler: unknown) => handler,
  HttpsError: class extends Error { constructor(readonly code: string, message: string) { super(message) } },
}))
vi.mock('./hr/auth', () => ({ requireActor: async () => ({}) }))
vi.mock('./crmApprovals', () => ({ submitServerApproval: approve }))

import { runMetaCreate } from './metaCreate'

type Call = { method: string; path: string; body: Data | undefined }
const calls: Call[] = []
const fail = { match: null as null | RegExp, code: 100 }
const estimateBody = { value: { data: [] } as Data }
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const NOW = new Date('2026-03-10T06:00:00Z')
const marketing = { email: 'm@x.com', role: 'marketing', isAdmin: false, isHr: false }
const other = { email: 'o@x.com', role: 'marketing', isAdmin: false, isHr: false }
const admin = { email: 'a@x.com', role: 'admin', isAdmin: true, isHr: true }
const run = (data: Data, who = marketing) => runMetaCreate(fake.db as never, who as never, data, TOKEN, 'https://graph.test/v23.0', NOW)

const good = {
  campaignName: 'Camp', startTime: '2026-03-12T09:00', dailyBudget: 1000, lat: 17.4, lng: 78.4, formId: '123', imageHash: 'H1', primaryText: 'Buy', headline: 'Head', cta: 'SIGN_UP',
}
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]).toString('base64')

beforeEach(() => {
  fake.reset()
  approve.mockClear()
  calls.length = 0
  fail.match = null
  estimateBody.value = { data: [] }
  fake.docs.set('shared_documents/crm_settings', { doc: { meta: { adAccountId: 'act_1', pageId: '555' } } })
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    const path = url.pathname.replace('/v23.0', '')
    const method = init?.method ?? 'GET'
    const body = init?.body ? (JSON.parse(String(init.body)) as Data) : undefined
    calls.push({ method, path, body })
    if (fail.match?.test(`${method} ${path}`)) return json(400, { error: { message: `bad ${url.searchParams.get('access_token')}`, code: fail.code, error_user_msg: 'Fix this' } })
    if (path === '/act_1/delivery_estimate') return json(200, estimateBody.value)
    if (path === '/act_1/campaigns') return json(200, { id: 'C1' })
    if (path === '/act_1/adsets') return json(200, body?.execution_options ? { success: true } : { id: 'S1' })
    if (path === '/act_1/adcreatives') return json(200, { id: 'CR1' })
    if (path === '/act_1/ads') return json(200, { id: 'A1' })
    if (path === '/act_1/adimages') return json(200, { images: { 'x.png': { hash: 'HASH9', url: `https://scontent.test/i.png?a=1&access_token=${TOKEN}` } } })
    return json(200, { success: true })
  })
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

const posts = () => calls.filter(c => c.method === 'POST').map(c => c.path)
const build = () => fake.docs.get('meta_builds/b1') as Data
const built = async (who = marketing) => { await run({ action: 'build', ...good }, who); calls.length = 0; fake.audits.length = 0 }

describe('uploadImage', () => {
  it('uploads a PNG, returns hash and a url without the token, and audits', async () => {
    const result = await run({ action: 'uploadImage', base64: PNG, name: 'x.png' })
    expect(result).toEqual({ hash: 'HASH9', url: 'https://scontent.test/i.png?a=1' })
    expect(calls[0]).toMatchObject({ method: 'POST', path: '/act_1/adimages', body: { bytes: PNG, name: 'x.png' } })
    expect(fake.audits[0]).toMatchObject({ action: 'uploadImage', result: 'ok' })
    expect(JSON.stringify(fake.audits)).not.toContain(TOKEN)
  })
  it('accepts a JPEG data URL', async () => {
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16)]).toString('base64')
    expect(await run({ action: 'uploadImage', base64: `data:image/jpeg;base64,${jpeg}`, name: 'a.jpg' })).toMatchObject({ hash: 'HASH9' })
  })
  it.each([
    ['not an image', Buffer.from('hello world, definitely not an image').toString('base64')],
    ['empty', ''],
    ['too big', Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(5 * 1024 * 1024)]).toString('base64')],
  ])('rejects %s without calling Meta', async (_label, base64) => {
    await expect(run({ action: 'uploadImage', base64, name: 'x' })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(calls).toEqual([])
  })
})

describe('build', () => {
  it('creates campaign, validates then creates the ad set, creative and ad, all PAUSED', async () => {
    const result = (await run({ action: 'build', ...good })) as Data
    expect(result).toMatchObject({ buildId: 'b1', campaignId: 'C1', adsetId: 'S1', creativeId: 'CR1', adId: 'A1' })
    expect(posts()).toEqual(['/act_1/campaigns', '/act_1/adsets', '/act_1/adsets', '/act_1/adcreatives', '/act_1/ads'])
    expect(calls[1].body).toMatchObject({ execution_options: ['validate_only'], status: 'PAUSED' })
    expect(calls[2].body).not.toHaveProperty('execution_options')
    expect(JSON.stringify(calls.map(c => c.body))).not.toContain('ACTIVE')
    expect(calls[2].body).toMatchObject({ campaign_id: 'C1', daily_budget: '100000', start_time: '2026-03-12T09:00:00+05:30' })
    expect(build()).toMatchObject({ status: 'built', by: 'm@x.com', formId: '123', campaignId: 'C1', adsetId: 'S1', creativeId: 'CR1', adId: 'A1' })
    expect(fake.audits.filter(a => a.result === 'ok')).toHaveLength(5)
  })
  it('applies housing rules and returns the warnings', async () => {
    const result = (await run({ action: 'build', ...good, ageMin: 30, genders: [1], radiusKm: 3 })) as { warnings: string[] }
    expect(result.warnings).toHaveLength(3)
    expect(calls[2].body?.targeting).toMatchObject({ age_min: 18, age_max: 65 })
    expect(fake.docs.get('meta_builds/b1')?.warnings).toHaveLength(3)
  })
  it('fills defaults for radius, cta and names, but never a budget', async () => {
    const { dailyBudget: _budget, ...rest } = good
    await run({ action: 'build', ...rest, dailyBudget: 750 })
    expect(calls[2].body).toMatchObject({ daily_budget: '75000', name: 'Camp ad set' })
  })
  it.each([[undefined], [null], [NaN], [0], [0.5], ['1000']])('budget %j is refused with no default and no Meta call', async dailyBudget => {
    await expect(run({ action: 'build', ...good, dailyBudget })).rejects.toMatchObject({ code: 'invalid-argument', message: 'Enter a budget.' })
    expect(calls).toEqual([])
  })
  it('a lifetime budget with no end time is refused, and a null lifetime budget is not turned into a daily default', async () => {
    const { dailyBudget: _budget, ...rest } = good
    await expect(run({ action: 'build', ...rest, lifetimeBudget: null })).rejects.toMatchObject({ message: 'Enter a budget.' })
    expect(calls).toEqual([])
  })
  it.each([[{ lat: 'x', lng: 78 }], [{ lat: NaN, lng: 78 }], [{ lat: 17, lng: null }], [{ lat: 17 }]])('location %j is refused, not replaced by the settings location', async place => {
    const { lat: _lat, lng: _lng, ...rest } = good
    await expect(run({ action: 'build', ...rest, ...place })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(calls).toEqual([])
  })
  it('with no coordinates at all the settings location is used', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { meta: { adAccountId: 'act_1', pageId: '555' }, metaManage: { campaign: { location: { lat: 18.1, lng: 79.2, label: 'X' } } } } })
    const { lat: _lat, lng: _lng, ...rest } = good
    await run({ action: 'build', ...rest })
    expect(JSON.stringify(calls[2].body)).toContain('18.1')
  })
  it('a start time more than 5 minutes in the past is refused; 4 minutes back is fine', async () => {
    await expect(run({ action: 'build', ...good, startTime: '2026-03-10T11:20' })).rejects.toMatchObject({ code: 'invalid-argument', message: 'Start time is in the past.' })
    expect(calls).toEqual([])
    await run({ action: 'build', ...good, startTime: '2026-03-10T11:26' })
    expect(posts()).toHaveLength(5)
  })
  it('invalid input is invalid-argument with the problems joined, and nothing is created', async () => {
    await expect(run({ action: 'build', ...good, formId: '', headline: '' })).rejects.toMatchObject({ code: 'invalid-argument', message: expect.stringContaining('Pick a lead form.') })
    expect(calls).toEqual([])
    expect(fake.docs.has('meta_builds/b1')).toBe(false)
  })
  it('a failed validate_only stops before the ad set exists and keeps the campaign', async () => {
    fail.match = /POST \/act_1\/adsets/
    const error = await run({ action: 'build', ...good }).catch(e => e as Error)
    expect(error).toMatchObject({ code: 'unavailable' })
    expect(posts()).toEqual(['/act_1/campaigns', '/act_1/adsets'])
    expect(build()).toMatchObject({ status: 'failed', failedStep: 'adset', campaignId: 'C1' })
    expect(build().adsetId).toBeUndefined()
    expect((error as Error).message + JSON.stringify([fake.audits, [...fake.docs.values()]])).not.toContain(TOKEN)
  })
  it('a failure at the creative keeps the earlier ids; resume creates only what is missing', async () => {
    fail.match = /POST \/act_1\/adcreatives/
    await expect(run({ action: 'build', ...good })).rejects.toMatchObject({ code: 'unavailable' })
    expect(build()).toMatchObject({ status: 'failed', failedStep: 'creative', campaignId: 'C1', adsetId: 'S1' })
    fail.match = null
    calls.length = 0
    expect(await run({ action: 'resume', buildId: 'b1' })).toMatchObject({ campaignId: 'C1', adsetId: 'S1', creativeId: 'CR1', adId: 'A1' })
    expect(posts()).toEqual(['/act_1/adcreatives', '/act_1/ads'])
    expect(build()).toMatchObject({ status: 'built' })
  })
  it('a write is never retried', async () => {
    fail.match = /POST \/act_1\/campaigns/
    fail.code = 4
    await expect(run({ action: 'build', ...good })).rejects.toMatchObject({ code: 'unavailable' })
    expect(posts()).toEqual(['/act_1/campaigns'])
    fail.code = 100
  })
  it('#200 is permission-denied', async () => {
    fail.match = /POST \/act_1\/campaigns/
    fail.code = 200
    await expect(run({ action: 'build', ...good })).rejects.toMatchObject({ code: 'permission-denied' })
    fail.code = 100
  })
  it('needs an ad account', async () => {
    fake.docs.set('shared_documents/crm_settings', { doc: { meta: {} } })
    await expect(run({ action: 'build', ...good })).rejects.toMatchObject({ code: 'failed-precondition' })
  })
  it('only the builder or an admin can resume', async () => {
    fail.match = /POST \/act_1\/ads$/
    await expect(run({ action: 'build', ...good })).rejects.toThrow()
    fail.match = null
    await expect(run({ action: 'resume', buildId: 'b1' }, other)).rejects.toMatchObject({ code: 'permission-denied' })
    expect(await run({ action: 'resume', buildId: 'b1' }, admin)).toMatchObject({ adId: 'A1' })
  })
  it('a finished build cannot be resumed', async () => {
    await built()
    await expect(run({ action: 'resume', buildId: 'b1' })).rejects.toMatchObject({ code: 'failed-precondition' })
  })
})

describe('discard', () => {
  it('DELETEs the created objects last first and marks the build discarded', async () => {
    await built()
    expect(await run({ action: 'discard', buildId: 'b1' })).toEqual({ discarded: true })
    expect(calls.map(c => `${c.method} ${c.path}`)).toEqual(['DELETE /A1', 'DELETE /CR1', 'DELETE /S1', 'DELETE /C1'])
    expect(build()).toMatchObject({ status: 'discarded' })
    expect(fake.audits).toHaveLength(4)
  })
  it('discards a partial build, and a stranger is refused', async () => {
    fail.match = /POST \/act_1\/adcreatives/
    await expect(run({ action: 'build', ...good })).rejects.toThrow()
    fail.match = null
    calls.length = 0
    await expect(run({ action: 'discard', buildId: 'b1' }, other)).rejects.toMatchObject({ code: 'permission-denied' })
    expect(calls).toEqual([])
    await run({ action: 'discard', buildId: 'b1' }, admin)
    expect(calls.map(c => c.path)).toEqual(['/S1', '/C1'])
  })
  it('a failed DELETE is audited, rethrown and does not mark the build discarded', async () => {
    await built()
    fail.match = /DELETE \/CR1/
    await expect(run({ action: 'discard', buildId: 'b1' })).rejects.toMatchObject({ code: 'unavailable' })
    expect(build()).toMatchObject({ status: 'failed', adId: null, creativeId: 'CR1' })
    expect(fake.audits.at(-1)).toMatchObject({ result: 'error' })
  })
})

describe('publish', () => {
  it('only a built build', async () => {
    fail.match = /POST \/act_1\/ads$/
    await expect(run({ action: 'build', ...good })).rejects.toThrow()
    fail.match = null
    await expect(run({ action: 'publish', buildId: 'b1', confirm: true })).rejects.toMatchObject({ code: 'failed-precondition' })
  })
  it('without confirm it only previews', async () => {
    await built()
    const result = (await run({ action: 'publish', buildId: 'b1' })) as Data
    expect(result).toMatchObject({ needsConfirm: true, verdict: 'approval', money: { dailyDelta: 1000, currency: 'INR' } })
    expect(calls).toEqual([])
  })
  it('a non-admin activates the ad and ad set only, and the campaign waits for approval', async () => {
    await built()
    const result = (await run({ action: 'publish', buildId: 'b1', confirm: true })) as Data
    expect(result).toEqual({ result: 'pending-approval', changeId: 'c2', approvalId: 'appr-1' })
    expect(calls.map(c => `${c.path} ${JSON.stringify(c.body)}`)).toEqual(['/A1 {"status":"ACTIVE"}', '/S1 {"status":"ACTIVE"}'])
    expect(fake.docs.get('meta_changes/c2')).toMatchObject({ kind: 'publish', level: 'campaign', objectId: 'C1', field: 'status', before: 'PAUSED', after: 'ACTIVE', buildId: 'b1', status: 'pending', approvalId: 'appr-1', requestedBy: 'm@x.com' })
    expect(approve.mock.calls[0][1]).toMatchObject({ type: 'meta-budget', subjectId: 'c2', requestedBy: 'm@x.com' })
    expect(build()).toMatchObject({ status: 'pending-approval', approvalId: 'appr-1' })
    expect(fake.audits.at(-1)).toMatchObject({ result: 'pending-approval', approvalId: 'appr-1', changeId: 'c2' })
  })
  it('an admin publishes directly: ad, ad set, campaign', async () => {
    await built(admin)
    expect(await run({ action: 'publish', buildId: 'b1', confirm: true }, admin)).toEqual({ result: 'published' })
    expect(calls.map(c => c.path)).toEqual(['/A1', '/S1', '/C1'])
    expect(build()).toMatchObject({ status: 'published' })
    expect(approve).not.toHaveBeenCalled()
    expect(fake.audits.at(-1)).toMatchObject({ action: 'publish', result: 'ok' })
  })
  it('if the campaign fails to activate, the ad set and ad are paused again', async () => {
    await built(admin)
    fail.match = /POST \/C1/
    await expect(run({ action: 'publish', buildId: 'b1', confirm: true }, admin)).rejects.toMatchObject({ code: 'unavailable' })
    expect(calls.map(c => `${c.path} ${(c.body as Data).status}`)).toEqual(['/A1 ACTIVE', '/S1 ACTIVE', '/C1 ACTIVE', '/S1 PAUSED', '/A1 PAUSED'])
    expect(build()).toMatchObject({ status: 'failed' })
  })
  it('a failed approval request pauses the activated children', async () => {
    await built()
    approve.mockRejectedValueOnce(new Error('boom'))
    await expect(run({ action: 'publish', buildId: 'b1', confirm: true })).rejects.toThrow('boom')
    expect(calls.map(c => `${c.path} ${(c.body as Data).status}`)).toEqual(['/A1 ACTIVE', '/S1 ACTIVE', '/S1 PAUSED', '/A1 PAUSED'])
  })
  it('someone else cannot publish the build', async () => {
    await built()
    await expect(run({ action: 'publish', buildId: 'b1', confirm: true }, other)).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it('never leaks the token', async () => {
    await built()
    await run({ action: 'publish', buildId: 'b1', confirm: true })
    expect(JSON.stringify([fake.audits, [...fake.docs.values()]])).not.toContain(TOKEN)
  })
})

describe('actions', () => {
  it('unknown action is invalid-argument', async () => {
    await expect(run({ action: 'nope' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})

describe('estimate', () => {
  it('builds housing-compliant targeting and maps the response', async () => {
    estimateBody.value = { data: [{ estimate_mau_lower_bound: 100000, estimate_mau_upper_bound: 120000, daily_outcomes_curve: [{ reach: 800 }, { reach: 2500 }, { reach: 1500 }] }] }
    const result = await run({ action: 'estimate', location: { lat: 17.4, lng: 78.4 }, radiusKm: 5, ageMin: 30, ageMax: 40 })
    expect(result).toEqual({ dailyReachLow: 800, dailyReachHigh: 2500, monthlyAudience: 120000 })
    expect(calls.find(c => c.path === '/act_1/delivery_estimate')?.method).toBe('GET')
  })
  it('sends targeting_spec with the housing rules applied', async () => {
    let seen = ''
    const inner = globalThis.fetch
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input))
      if (url.pathname.endsWith('/delivery_estimate')) seen = url.searchParams.get('targeting_spec') ?? ''
      return inner(input, init)
    })
    await run({ action: 'estimate', location: { lat: 17.4, lng: 78.4 }, radiusKm: 5, ageMin: 30, ageMax: 40 })
    const spec = JSON.parse(seen) as Data
    expect(spec).toMatchObject({ age_min: 18, age_max: 65, geo_locations: { custom_locations: [{ latitude: 17.4, longitude: 78.4, radius: 25, distance_unit: 'kilometer' }] } })
  })
  it('returns nulls when the response has no numbers', async () => {
    expect(await run({ action: 'estimate', location: { lat: 17.4, lng: 78.4 } })).toEqual({ dailyReachLow: null, dailyReachHigh: null, monthlyAudience: null })
  })
  it('rejects a bad location or radius without calling Meta', async () => {
    await expect(run({ action: 'estimate', location: { lat: 95, lng: 78 } })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(run({ action: 'estimate', location: { lat: 17, lng: 78 }, radiusKm: 200 })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(calls).toEqual([])
  })
})

describe('refresh', () => {
  const pending = async () => {
    await built()
    await run({ action: 'publish', buildId: 'b1', confirm: true })
    calls.length = 0
    fake.audits.length = 0
  }
  it('an applied change marks the build published and audits', async () => {
    await pending()
    fake.docs.set('meta_changes/c2', { ...(fake.docs.get('meta_changes/c2') as Data), status: 'applied' })
    expect(await run({ action: 'refresh', buildId: 'b1' })).toEqual({ status: 'published' })
    expect(build()).toMatchObject({ status: 'published' })
    expect(fake.audits[0]).toMatchObject({ action: 'publish:refresh', result: 'ok', after: 'published' })
    expect(calls).toEqual([])
  })
  it.each(['rejected', 'failed', 'stale'])('a %s change pauses campaign and children and sets the build back to built', async state => {
    await pending()
    fake.docs.set('meta_changes/c2', { ...(fake.docs.get('meta_changes/c2') as Data), status: state })
    expect(await run({ action: 'refresh', buildId: 'b1' })).toEqual({ status: 'built' })
    expect(calls.map(c => `${c.path} ${(c.body as Data).status}`)).toEqual(['/C1 PAUSED', '/S1 PAUSED', '/A1 PAUSED'])
    expect(build()).toMatchObject({ status: 'built' })
    expect(fake.audits.at(-1)).toMatchObject({ action: 'publish:refresh', after: 'built' })
  })
  it('a still-pending change leaves the build alone, and so does any other build status', async () => {
    await pending()
    expect(await run({ action: 'refresh', buildId: 'b1' })).toEqual({ status: 'pending-approval' })
    expect(build()).toMatchObject({ status: 'pending-approval' })
    fake.docs.set('meta_builds/b1', { ...build(), status: 'built' })
    expect(await run({ action: 'refresh', buildId: 'b1' })).toEqual({ status: 'built' })
  })
  it('a failed pause keeps the build pending so refresh can be retried', async () => {
    await pending()
    fake.docs.set('meta_changes/c2', { ...(fake.docs.get('meta_changes/c2') as Data), status: 'rejected' })
    fail.match = /POST \/A1/
    await expect(run({ action: 'refresh', buildId: 'b1' })).rejects.toMatchObject({ code: 'unavailable' })
    expect(build()).toMatchObject({ status: 'pending-approval' })
  })
  it('someone else cannot refresh the build', async () => {
    await pending()
    await expect(run({ action: 'refresh', buildId: 'b1' }, other)).rejects.toMatchObject({ code: 'permission-denied' })
  })
})

describe('locks and rollback records', () => {
  it('a live lock refuses a second caller; a stale lock can be taken over', async () => {
    await built(admin)
    fake.docs.set('meta_builds/b1', { ...build(), status: 'publishing', lockUntil: NOW.getTime() + 60_000 })
    await expect(run({ action: 'publish', buildId: 'b1', confirm: true }, admin)).rejects.toMatchObject({ code: 'failed-precondition', message: 'This build is already being processed.' })
    fake.docs.set('meta_builds/b1', { ...build(), status: 'publishing', lockUntil: NOW.getTime() - 1 })
    expect(await run({ action: 'publish', buildId: 'b1', confirm: true }, admin)).toEqual({ result: 'published' })
    expect(build().lockUntil).toBe('DELETE')
  })
  it('records stillActive when a rollback pause fails', async () => {
    await built(admin)
    const inner = globalThis.fetch
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input)).pathname
      const status = init?.body ? (JSON.parse(String(init.body)) as Data).status : undefined
      if (path.endsWith('/S1') && status === 'ACTIVE') return json(400, { error: { message: 'no', code: 100 } })
      if (path.endsWith('/A1') && status === 'PAUSED') return json(400, { error: { message: 'no', code: 100 } })
      return inner(input, init)
    })
    await expect(run({ action: 'publish', buildId: 'b1', confirm: true }, admin)).rejects.toMatchObject({ code: 'unavailable' })
    expect(build()).toMatchObject({ status: 'failed', stillActive: ['A1'] })
  })
  it('an incomplete build cannot be published', async () => {
    await built(admin)
    fake.docs.set('meta_builds/b1', { ...build(), creativeId: null })
    await expect(run({ action: 'publish', buildId: 'b1', confirm: true }, admin)).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(calls).toEqual([])
  })
})
