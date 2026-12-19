import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Edge cases for estimate, refresh and the transactional claim() in metaCreate.ts.
// `it.fails` marks a real defect: the test states the correct behaviour and fails today.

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
const caller = vi.hoisted(() => ({ actor: {} as Record<string, unknown> }))

const TOKEN = 'EAABsbCS1iHgBAKZC+tok/en=ZDZD'
const TOKEN_PREFIX = 'EAABsbCS1iHgBAKZC'
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => 'SERVER_TIME', delete: () => 'DELETE' } }))
vi.mock('firebase-functions/params', () => ({ defineSecret: () => ({ value: () => 'EAABsbCS1iHgBAKZC+tok/en=ZDZD' }) }))
vi.mock('firebase-functions/v2/https', () => ({
  onCall: (_options: unknown, handler: unknown) => handler,
  HttpsError: class extends Error { constructor(readonly code: string, message: string) { super(message) } },
}))
vi.mock('./hr/auth', () => ({ requireActor: async () => caller.actor }))
vi.mock('./crmApprovals', () => ({ submitServerApproval: approve }))

import { metaCreate, runMetaCreate } from './metaCreate'

type Call = { method: string; path: string; body: Data | undefined; url: string }
const calls: Call[] = []
const net = {
  fail: null as null | ((call: Call) => boolean),
  code: 100,
  override: null as null | ((call: Call) => Response | undefined),
  estimate: { data: [] } as unknown,
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const NOW = new Date('2026-03-10T06:00:00Z')
const LOCK_MS = 5 * 60_000
const marketing = { email: 'm@x.com', role: 'marketing', isAdmin: false, isHr: false }
const other = { email: 'o@x.com', role: 'marketing', isAdmin: false, isHr: false }
const admin = { email: 'a@x.com', role: 'admin', isAdmin: true, isHr: true }
const run = (data: Data, who: Data = marketing) => runMetaCreate(fake.db as never, who as never, data, TOKEN, 'https://graph.test/v23.0', NOW)

const good = {
  campaignName: 'Camp', startTime: '2026-03-12T09:00', dailyBudget: 1000, lat: 17.4, lng: 78.4, formId: '123', imageHash: 'H1', primaryText: 'Buy', headline: 'Head', cta: 'SIGN_UP',
}

const settings = (extra: Data = {}) => fake.docs.set('shared_documents/crm_settings', { doc: { meta: { adAccountId: 'act_1', pageId: '555' }, permissions: { marketingRoles: ['marketing'] }, ...extra } })
const campaignSettings = (campaign: Data) => settings({ metaManage: { campaign } })
const NON_HOUSING = { specialAdCategories: [] }

beforeEach(() => {
  fake.reset()
  approve.mockClear()
  calls.length = 0
  net.fail = null
  net.code = 100
  net.override = null
  net.estimate = { data: [] }
  settings()
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    const path = url.pathname.replace('/v23.0', '')
    const method = init?.method ?? 'GET'
    const body = init?.body ? (JSON.parse(String(init.body)) as Data) : undefined
    const call = { method, path, body, url: url.href }
    calls.push(call)
    const echoed = url.searchParams.get('access_token') ?? ''
    if (net.fail?.(call)) {
      return json(400, { error: { message: `bad ${echoed} ${encodeURIComponent(echoed)} access_token=${echoed}`, code: net.code, error_user_msg: `token was ${echoed}` } })
    }
    const replaced = net.override?.(call)
    if (replaced) return replaced
    if (path === '/act_1/delivery_estimate') return json(200, net.estimate)
    if (path === '/act_1/campaigns') return json(200, { id: 'C1' })
    if (path === '/act_1/adsets') return json(200, body?.execution_options ? { success: true } : { id: 'S1' })
    if (path === '/act_1/adcreatives') return json(200, { id: 'CR1' })
    if (path === '/act_1/ads') return json(200, { id: 'A1' })
    return json(200, { success: true })
  })
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

const statusCalls = () => calls.map(c => `${c.method} ${c.path} ${String(c.body?.status ?? '')}`.trim())
const buildDoc = (id = 'b1') => fake.docs.get(`meta_builds/${id}`) as Data
const setBuild = (patch: Data) => fake.docs.set('meta_builds/b1', { ...buildDoc(), ...patch })
const built = async (who: Data = marketing, extra: Data = {}) => { await run({ action: 'build', ...good, ...extra }, who); calls.length = 0; fake.audits.length = 0 }
const leakFree = (...extra: unknown[]) => expect(JSON.stringify([fake.audits, [...fake.docs.values()], ...extra])).not.toContain(TOKEN_PREFIX)
// The fake stores FieldValue.delete() as the string 'DELETE'.
const noLiveLock = () => expect([undefined, 'DELETE']).toContain(buildDoc().lockUntil)
const errorOf = (promise: Promise<unknown>) => promise.then(() => { throw new Error('expected a rejection') }, e => e as Error & { code: string })

const estimate = (data: Data = {}, who: Data = marketing) => run({ action: 'estimate', location: { lat: 17.4, lng: 78.4 }, ...data }, who)
const estimateCall = () => calls.find(c => c.path === '/act_1/delivery_estimate') as Call
const sentSpec = () => JSON.parse(new URL(estimateCall().url).searchParams.get('targeting_spec') ?? 'null') as Data
const spot = () => (sentSpec().geo_locations as { custom_locations: Data[] }).custom_locations[0]

describe('estimate: inputs and defaults', () => {
  it('no location and no radius fall back to the settings defaults', async () => {
    campaignSettings({ location: { lat: 12.9, lng: 77.6, label: 'Blr' }, radiusKm: 30 })
    await run({ action: 'estimate' })
    expect(spot()).toMatchObject({ latitude: 12.9, longitude: 77.6, radius: 30, distance_unit: 'kilometer' })
    expect(sentSpec()).toMatchObject({ age_min: 18, age_max: 65 })
  })
  it('no location and no default location is invalid-argument with no Meta call', async () => {
    await expect(run({ action: 'estimate' })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(calls).toEqual([])
  })
  it('calls GET act_/delivery_estimate with optimization_goal=LEAD_GENERATION and only the expected query keys', async () => {
    await estimate({ radiusKm: 30 })
    const url = new URL(estimateCall().url)
    expect(estimateCall().method).toBe('GET')
    expect(url.pathname).toBe('/v23.0/act_1/delivery_estimate')
    expect([...url.searchParams.keys()].sort()).toEqual(['access_token', 'optimization_goal', 'targeting_spec'])
    expect(url.searchParams.get('optimization_goal')).toBe('LEAD_GENERATION')
  })
  it('targeting comes from adsetPayload: same targeting shape as a real build', async () => {
    await estimate({ radiusKm: 30 })
    expect(sentSpec()).toEqual({
      geo_locations: { custom_locations: [{ latitude: 17.4, longitude: 78.4, radius: 30, distance_unit: 'kilometer' }] },
      age_min: 18, age_max: 65, targeting_automation: { advantage_audience: 1 },
    })
  })
  it('a city label with &, #, ?, = and quotes cannot break the query string and is not sent', async () => {
    const label = 'Hyd & Sec #1 ?x=1 "q" \u00e9'
    await estimate({ location: { lat: 17.4, lng: 78.4, label, city: label }, city: label, radiusKm: 30 })
    const url = new URL(estimateCall().url)
    expect(url.hash).toBe('')
    expect([...url.searchParams.keys()].sort()).toEqual(['access_token', 'optimization_goal', 'targeting_spec'])
    expect(url.searchParams.get('access_token')).toBe(TOKEN)
    expect(JSON.stringify(sentSpec())).not.toContain('Hyd')
  })
  it('the targeting_spec JSON is percent-encoded in the raw URL', async () => {
    await estimate({ radiusKm: 30 })
    const raw = estimateCall().url.split('?')[1]
    expect(raw).not.toMatch(/[{}"\s#]/)
    expect(raw).toContain('targeting_spec=%7B')
  })
})

describe('estimate: housing rules', () => {
  it('housing overrides the user ages, genders, small radius and detailed targeting', async () => {
    await estimate({ ageMin: 13, ageMax: 99, genders: [1], radiusKm: 3, detailedTargeting: { interests: [1] }, exclusions: { x: 1 } })
    expect(sentSpec()).toMatchObject({ age_min: 18, age_max: 65 })
    expect(sentSpec()).not.toHaveProperty('genders')
    expect(sentSpec()).not.toHaveProperty('flexible_spec')
    expect(spot().radius).toBe(25)
  })
  it('housing with an inverted age range still sends 18 to 65', async () => {
    await estimate({ ageMin: 60, ageMax: 20 })
    expect(sentSpec()).toMatchObject({ age_min: 18, age_max: 65 })
  })
  it('without housing the user ages and a 1 km radius are sent as given', async () => {
    campaignSettings(NON_HOUSING)
    await estimate({ ageMin: 30, ageMax: 40, radiusKm: 1 })
    expect(sentSpec()).toMatchObject({ age_min: 30, age_max: 40 })
    expect(spot().radius).toBe(1)
  })
  // Behaviour (gap, not counted as a bug): with no housing category, an inverted range or an age under 18 is not
  // checked locally and goes to Meta, which rejects it as 'unavailable' instead of a local invalid-argument.
  it('without housing, ageMin > ageMax and an age under 18 are passed to Meta unchecked', async () => {
    campaignSettings(NON_HOUSING)
    await estimate({ ageMin: 40, ageMax: 30 })
    expect(sentSpec()).toMatchObject({ age_min: 40, age_max: 30 })
    calls.length = 0
    await estimate({ ageMin: 13, ageMax: 17 })
    expect(sentSpec()).toMatchObject({ age_min: 13, age_max: 17 })
  })
  it('string or NaN ages fall back to 18 and 65', async () => {
    campaignSettings(NON_HOUSING)
    await estimate({ ageMin: '30', ageMax: Number.NaN })
    expect(sentSpec()).toMatchObject({ age_min: 18, age_max: 65 })
  })
})

describe('estimate: location and radius bounds', () => {
  it.each([[90, 0], [-90, 0], [0, 180], [0, -180], [0, 0]])('lat %s, lng %s is accepted', async (lat, lng) => {
    await estimate({ location: { lat, lng }, radiusKm: 30 })
    expect(spot()).toMatchObject({ latitude: lat, longitude: lng })
  })
  it.each([[90.0001, 0], [-90.0001, 0], [0, 180.0001], [0, -180.0001], [1e9, 1e9]])('lat %s, lng %s is invalid-argument with no Meta call', async (lat, lng) => {
    await expect(estimate({ location: { lat, lng }, radiusKm: 30 })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(calls).toEqual([])
  })
  it.each([[Number.NaN, 78], [17, Number.POSITIVE_INFINITY], ['17.4', '78.4'], [null, null]])('lat %j, lng %j with no default location is invalid-argument', async (lat, lng) => {
    await expect(estimate({ location: { lat, lng }, radiusKm: 30 })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(calls).toEqual([])
  })
  // Behaviour (risk): a string coordinate is not rejected; it silently becomes the default location, and a
  // half-valid pair mixes the user's lat with the default lng. The same rule applies in build (inputOf).
  it('string coordinates silently fall back to the default location', async () => {
    campaignSettings({ location: { lat: 12.9, lng: 77.6, label: '' } })
    await estimate({ location: { lat: '17.4', lng: '78.4' }, radiusKm: 30 })
    expect(spot()).toMatchObject({ latitude: 12.9, longitude: 77.6 })
    calls.length = 0
    await estimate({ location: { lat: 17.4, lng: 'x' }, radiusKm: 30 })
    expect(spot()).toMatchObject({ latitude: 17.4, longitude: 77.6 })
  })
  it('a location that is not an object is treated as missing', async () => {
    await expect(run({ action: 'estimate', location: 'Hyderabad' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it.each([[0], [0.99], [80.01], [1000], [-1]])('radius %s is invalid-argument with no Meta call (even under housing)', async radiusKm => {
    await expect(estimate({ radiusKm })).rejects.toMatchObject({ code: 'invalid-argument', message: 'Radius must be between 1 and 80 km.' })
    expect(calls).toEqual([])
  })
  it.each([[1, 25], [25, 25], [80, 80]])('radius %s is accepted and sent as %s under housing', async (radiusKm, sent) => {
    await estimate({ radiusKm })
    expect(spot().radius).toBe(sent)
  })
  it('a string radius falls back to the settings radius', async () => {
    campaignSettings({ radiusKm: 40 })
    await estimate({ radiusKm: '5' })
    expect(spot().radius).toBe(40)
  })
})

describe('estimate: Meta response and errors', () => {
  it.each([
    ['no data key', {}],
    ['empty data', { data: [] }],
    ['data is an object', { data: { a: 1 } }],
    ['data is a string', { data: 'abc' }],
    ['curve is not an array', { data: [{ daily_outcomes_curve: 'x' }] }],
    ['non-numeric reach and mau', { data: [{ daily_outcomes_curve: [{ reach: 'abc' }, {}], estimate_mau_upper_bound: 'n/a', estimate_mau_lower_bound: 'n/a' }] }],
  ])('%s gives null fields', async (_label, body) => {
    net.estimate = body
    expect(await estimate()).toEqual({ dailyReachLow: null, dailyReachHigh: null, monthlyAudience: null })
  })
  it('numeric strings count, junk is dropped, and a non-numeric upper bound falls back to the lower', async () => {
    net.estimate = { data: [{ daily_outcomes_curve: [{ reach: '1500' }, { reach: 'abc' }, { reach: 900 }], estimate_mau_upper_bound: 'n/a', estimate_mau_lower_bound: 5000 }] }
    expect(await estimate()).toEqual({ dailyReachLow: 900, dailyReachHigh: 1500, monthlyAudience: 5000 })
  })
  // BUG metaCreate.ts:355: Number(null) is 0, so a null reach point is counted as a reach of 0 and dailyReachLow becomes 0.
  // Fix: map with a strict parser, e.g. `typeof point.reach === 'number' ? num(point.reach) : typeof point.reach === 'string' && point.reach.trim() ? num(Number(point.reach)) : undefined`.
  it('a null reach point is ignored, not counted as 0', async () => {
    net.estimate = { data: [{ daily_outcomes_curve: [{ reach: null }, { reach: 800 }, { reach: 2500 }] }] }
    expect(await estimate()).toMatchObject({ dailyReachLow: 800, dailyReachHigh: 2500 })
  })
  // BUG metaCreate.ts:359: Number(null) is 0, so a null estimate_mau_upper_bound returns monthlyAudience 0 instead of
  // the lower bound (or null). Same for '' and false. Fix: the same strict parser as above for both bounds.
  it('a null upper bound falls back to the lower bound', async () => {
    net.estimate = { data: [{ estimate_mau_upper_bound: null, estimate_mau_lower_bound: 5000 }] }
    expect(await estimate()).toMatchObject({ monthlyAudience: 5000 })
  })
  it('a Graph error is unavailable, scrubbed, and writes no audit (estimate is a read)', async () => {
    net.fail = c => c.path === '/act_1/delivery_estimate'
    const error = await errorOf(estimate())
    expect(error.code).toBe('unavailable')
    expect(error.message).toMatch(/^Meta: /)
    expect(fake.audits).toEqual([])
    leakFree(error.message)
  })
  it('Graph #200 on the estimate is permission-denied', async () => {
    net.fail = c => c.path === '/act_1/delivery_estimate'
    net.code = 200
    await expect(estimate()).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it('a network error carrying the token URL is scrubbed', async () => {
    vi.stubGlobal('fetch', async (input: string | URL | Request) => { throw new Error(`connect failed ${String(input)}`) })
    const error = await errorOf(estimate())
    expect(error.code).toBe('unavailable')
    leakFree(error.message)
  })
})

describe('estimate and refresh: callers (onCall gate)', () => {
  const call = (data: Data) => (metaCreate as unknown as (request: { data: Data }) => Promise<unknown>)({ data })
  it.each([
    ['executive', 'estimate', { email: 'e@x.com', role: 'executive' }],
    ['blank role', 'estimate', { email: 'z@x.com', role: '' }],
    ['executive', 'refresh', { email: 'e@x.com', role: 'executive' }],
    ['blank role', 'refresh', { email: 'z@x.com', role: '  ' }],
  ])('%s calling %s is permission-denied before any Meta call', async (_label, action, actor) => {
    settings({ permissions: { marketingRoles: ['marketing', '', '  '] } })
    caller.actor = actor
    await expect(call({ action, location: { lat: 17.4, lng: 78.4 }, buildId: 'b1' })).rejects.toMatchObject({ code: 'permission-denied' })
    expect(calls).toEqual([])
  })
  it('a marketing caller gets an estimate through the gate', async () => {
    caller.actor = marketing
    await expect(call({ action: 'estimate', location: { lat: 17.4, lng: 78.4 } })).resolves.toEqual({ dailyReachLow: null, dailyReachHigh: null, monthlyAudience: null })
  })
})

const pending = async () => {
  await built()
  await run({ action: 'publish', buildId: 'b1', confirm: true })
  calls.length = 0
  fake.audits.length = 0
}
const setChange = (patch: Data) => fake.docs.set('meta_changes/c2', { ...(fake.docs.get('meta_changes/c2') as Data), ...patch })

describe('refresh: access and status', () => {
  it('an admin can refresh another user’s build', async () => {
    await pending()
    setChange({ status: 'applied' })
    expect(await run({ action: 'refresh', buildId: 'b1' }, admin)).toEqual({ status: 'published' })
    expect(fake.audits[0]).toMatchObject({ by: 'a@x.com', action: 'publish:refresh', result: 'ok' })
  })
  it('another marketing user is denied and nothing changes, even for a rejected change', async () => {
    await pending()
    setChange({ status: 'rejected' })
    await expect(run({ action: 'refresh', buildId: 'b1' }, other)).rejects.toMatchObject({ code: 'permission-denied' })
    expect(calls).toEqual([])
    expect(buildDoc().status).toBe('pending-approval')
  })
  it.each([['built'], ['publishing'], ['failed'], ['published'], ['discarded']])('a %s build returns its status with no reads of Meta', async status => {
    await pending()
    setBuild({ status })
    expect(await run({ action: 'refresh', buildId: 'b1' })).toEqual({ status })
    expect(calls).toEqual([])
  })
  it('a build with no status returns an empty status', async () => {
    await pending()
    setBuild({ status: undefined })
    expect(await run({ action: 'refresh', buildId: 'b1' })).toEqual({ status: '' })
  })
  it.each([['../x'], [''], [7]])('a buildId of %j is invalid-argument', async buildId => {
    await expect(run({ action: 'refresh', buildId })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})

describe('refresh: change states', () => {
  it.each([['pending'], ['approved'], ['applying'], ['APPLIED'], ['applied ']])('a %j change is still in flight: no flip to published, no Meta call', async status => {
    await pending()
    setChange({ status })
    const expected = status.trim() === 'applied' ? 'published' : 'pending-approval'
    expect(await run({ action: 'refresh', buildId: 'b1' })).toEqual({ status: expected })
    expect(calls).toEqual([])
  })
  it('a missing change doc is treated like a rejected one: all three paused, build back to built, audited', async () => {
    await pending()
    fake.docs.delete('meta_changes/c2')
    expect(await run({ action: 'refresh', buildId: 'b1' })).toEqual({ status: 'built' })
    expect(statusCalls()).toEqual(['POST /C1 PAUSED', 'POST /S1 PAUSED', 'POST /A1 PAUSED'])
    expect(fake.audits.at(-1)).toMatchObject({ action: 'publish:refresh', after: 'built', error: 'Approval missing' })
  })
  it('a blank changeId on the build is treated like a missing change', async () => {
    await pending()
    setBuild({ changeId: '' })
    expect(await run({ action: 'refresh', buildId: 'b1' })).toEqual({ status: 'built' })
    expect(statusCalls()).toHaveLength(3)
  })
  it('a rejected change pauses campaign, ad set, then ad, audits each pause and the refresh', async () => {
    await pending()
    setChange({ status: 'rejected' })
    await run({ action: 'refresh', buildId: 'b1' })
    expect(statusCalls()).toEqual(['POST /C1 PAUSED', 'POST /S1 PAUSED', 'POST /A1 PAUSED'])
    expect(fake.audits.map(a => `${a.action} ${a.result}`)).toEqual(['publish:campaign:PAUSED ok', 'publish:adset:PAUSED ok', 'publish:ad:PAUSED ok', 'publish:refresh ok'])
    expect(fake.audits.at(-1)).toMatchObject({ before: 'pending-approval', after: 'built', error: 'Approval rejected', changeId: 'c2', approvalId: 'appr-1' })
    expect(buildDoc()).toMatchObject({ status: 'built', lockUntil: 'DELETE' })
  })
  it('a pause answered HTTP 200 without success:true is not a pause: the build stays pending with stillActive', async () => {
    await pending()
    setChange({ status: 'failed' })
    net.override = c => (c.path === '/S1' ? json(200, {}) : undefined)
    await expect(run({ action: 'refresh', buildId: 'b1' })).rejects.toMatchObject({ code: 'unavailable' })
    expect(statusCalls()).toEqual(['POST /C1 PAUSED', 'POST /S1 PAUSED', 'POST /A1 PAUSED'])
    expect(buildDoc()).toMatchObject({ status: 'pending-approval', stillActive: ['S1'] })
  })
  it('the ad set pause failing is recorded as stillActive; a retry pauses everything and finishes', async () => {
    await pending()
    setChange({ status: 'stale' })
    net.fail = c => c.path === '/S1'
    const error = await errorOf(run({ action: 'refresh', buildId: 'b1' }))
    expect(error.code).toBe('unavailable')
    expect(buildDoc()).toMatchObject({ status: 'pending-approval', stillActive: ['S1'] })
    expect(fake.audits.at(-1)).toMatchObject({ action: 'publish:refresh', result: 'error' })
    leakFree(error.message)
    net.fail = null
    expect(await run({ action: 'refresh', buildId: 'b1' })).toEqual({ status: 'built' })
    expect(buildDoc().stillActive).toBe('DELETE')
  })
  // BUG metaCreate.ts:379-380: a build with no adsetId/adId (corrupted or hand-edited) sends `POST /` with
  // {status:'PAUSED'} to the Graph root and, on Meta's 200, counts it as paused. Low reach: publish requires all ids.
  // Fix: skip or refuse a blank id in refresh (e.g. throw failed-precondition before any POST when text(id) is '').
  it('a build with no adsetId never POSTs to the Graph root', async () => {
    await pending()
    setChange({ status: 'rejected' })
    setBuild({ adsetId: null })
    await run({ action: 'refresh', buildId: 'b1' }).catch(() => undefined)
    expect(calls.map(c => c.path)).not.toContain('/')
  })
  // BUG metaCreate.ts:377-381: 'stale' means metaChangeApply found the campaign no longer PAUSED on Meta, and 'failed'
  // can be "Unknown result" after a POST that may have landed. Refresh pauses only the ad set and ad and sets the build
  // back to 'built', leaving the campaign ACTIVE and unrecorded. The next approval-path publish then sets the children
  // ACTIVE inside a live campaign: spend before approval. Fix: also setStatus(campaignId, 'PAUSED') in that branch, or
  // record stillActive: [campaignId] when that pause fails.
  it('a stale change (campaign ACTIVE on Meta) pauses the campaign too or records it as stillActive', async () => {
    await pending()
    setChange({ status: 'stale', error: 'Changed on Meta since the request (now ACTIVE)' })
    await run({ action: 'refresh', buildId: 'b1' })
    const stillActive = (buildDoc().stillActive as string[] | undefined) ?? []
    expect(statusCalls().includes('POST /C1 PAUSED') || stillActive.includes('C1')).toBe(true)
  })
})

describe('refresh: concurrency', () => {
  it('two concurrent refreshes on a rejected change: one pauses, the other is refused', async () => {
    await pending()
    setChange({ status: 'rejected' })
    const results = await Promise.allSettled([run({ action: 'refresh', buildId: 'b1' }), run({ action: 'refresh', buildId: 'b1' })])
    expect(results.map(r => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(statusCalls().filter(c => c === 'POST /S1 PAUSED')).toHaveLength(1)
    expect(fake.audits.filter(a => a.action === 'publish:refresh')).toHaveLength(1)
  })
  it('racing metaChangeApply: approved/applying reads stay pending; once applied the next refresh publishes', async () => {
    await pending()
    setChange({ status: 'approved' })
    expect(await run({ action: 'refresh', buildId: 'b1' })).toEqual({ status: 'pending-approval' })
    setChange({ status: 'applying' })
    expect(await run({ action: 'refresh', buildId: 'b1' })).toEqual({ status: 'pending-approval' })
    setChange({ status: 'applied' })
    expect(await run({ action: 'refresh', buildId: 'b1' })).toEqual({ status: 'published' })
    expect(calls).toEqual([])
  })
  // Behaviour: the change status is read once. If apply lands after that read, refresh reports the stale value; it
  // never writes on a non-terminal read, so the next call corrects it.
  it('apply landing right after refresh read "applying" leaves the build pending until the next refresh', async () => {
    await pending()
    setChange({ status: 'applying' })
    const original = fake.db.doc
    vi.spyOn(fake.db, 'doc').mockImplementation(((path: string) => {
      const ref = original(path)
      if (path !== 'meta_changes/c2') return ref
      return { ...ref, get: async () => { const snap = await ref.get(); const data = snap.data(); setChange({ status: 'applied' }); return { exists: snap.exists, data: () => data } } }
    }) as never)
    expect(await run({ action: 'refresh', buildId: 'b1' })).toEqual({ status: 'pending-approval' })
    vi.restoreAllMocks()
    expect(await run({ action: 'refresh', buildId: 'b1' })).toEqual({ status: 'published' })
  })
})

describe('claim: transitions and lock', () => {
  it('publish moves built -> publishing with lockUntil = now + 5 min before the first Meta write', async () => {
    await built(admin)
    let seen: Data | undefined
    net.override = () => { seen ??= structuredClone(buildDoc()); return undefined }
    await run({ action: 'publish', buildId: 'b1', confirm: true }, admin)
    expect(seen).toMatchObject({ status: 'publishing', lockUntil: NOW.getTime() + LOCK_MS })
  })
  it.each([['failed'], ['building'], ['resuming']])('resume moves %s -> resuming with lockUntil = now + 5 min', async status => {
    net.fail = c => c.path === '/act_1/adcreatives'
    await run({ action: 'build', ...good }).catch(() => undefined)
    net.fail = null
    setBuild({ status, lockUntil: status === 'resuming' ? NOW.getTime() - 1 : undefined })
    calls.length = 0
    let seen: Data | undefined
    net.override = () => { seen ??= structuredClone(buildDoc()); return undefined }
    await run({ action: 'resume', buildId: 'b1' })
    expect(seen).toMatchObject({ status: 'resuming', lockUntil: NOW.getTime() + LOCK_MS })
    expect(buildDoc()).toMatchObject({ status: 'built', lockUntil: 'DELETE' })
  })
  it('a lock one ms in the future is live', async () => {
    await built(admin)
    setBuild({ status: 'publishing', lockUntil: NOW.getTime() + 1 })
    await expect(run({ action: 'publish', buildId: 'b1', confirm: true }, admin)).rejects.toMatchObject({ code: 'failed-precondition', message: 'This build is already being processed.' })
    expect(calls).toEqual([])
  })
  // Behaviour: the comparison is strict (lockUntil > now), so a lock ending exactly now is stale and taken over.
  it('a lock ending exactly at now is stale and can be taken over', async () => {
    await built(admin)
    setBuild({ status: 'publishing', lockUntil: NOW.getTime() })
    expect(await run({ action: 'publish', buildId: 'b1', confirm: true }, admin)).toEqual({ result: 'published' })
  })
  it('a publishing build with no lockUntil can be taken over', async () => {
    await built(admin)
    setBuild({ status: 'publishing', lockUntil: undefined })
    expect(await run({ action: 'publish', buildId: 'b1', confirm: true }, admin)).toEqual({ result: 'published' })
  })
  it('a numeric-string lockUntil in the future is still honoured (Number() parses it)', async () => {
    await built(admin)
    setBuild({ status: 'publishing', lockUntil: String(NOW.getTime() + 60_000) })
    await expect(run({ action: 'publish', buildId: 'b1', confirm: true }, admin)).rejects.toMatchObject({ code: 'failed-precondition' })
  })
  // Latent (not a live bug: claim() is the only writer and stores epoch ms). Number(isoString) is NaN, so an ISO
  // lockUntil always reads as expired. If another writer ever stores ISO, the lock never holds.
  it('an ISO-string lockUntil in the future is honoured', async () => {
    await built(admin)
    setBuild({ status: 'publishing', lockUntil: new Date(NOW.getTime() + 60_000).toISOString() })
    await expect(run({ action: 'publish', buildId: 'b1', confirm: true }, admin)).rejects.toMatchObject({ code: 'failed-precondition' })
  })
  // Latent, same cause: a Firestore Timestamp's valueOf() is a padded "seconds.nanos" string, so Number() gives
  // seconds since year 1 (~6.4e10), always below Date.now() in ms (~1.8e12). A Timestamp lock never holds.
  // Fix if other writers appear: compare `typeof v === 'number' ? v : typeof v?.toMillis === 'function' ? v.toMillis() : Date.parse(v)`.
  it('a Firestore Timestamp lockUntil in the future is honoured', async () => {
    await built(admin)
    setBuild({ status: 'publishing' })
    const ms = NOW.getTime() + 60_000
    const seconds = Math.floor(ms / 1000)
    const timestamp = { seconds, nanoseconds: 0, toMillis: () => ms, valueOf: () => `${String(seconds + 62135596800).padStart(12, '0')}.000000000` }
    const original = fake.db.doc
    vi.spyOn(fake.db, 'doc').mockImplementation(((path: string) => {
      const ref = original(path)
      if (path !== 'meta_builds/b1') return ref
      return { ...ref, get: async () => { const snap = await ref.get(); const data = snap.data(); return { exists: snap.exists, data: () => (data ? { ...data, lockUntil: timestamp } : data) } } }
    }) as never)
    await expect(run({ action: 'publish', buildId: 'b1', confirm: true }, admin)).rejects.toMatchObject({ code: 'failed-precondition' })
  })
  it('a throwing transaction propagates, makes no Meta call and leaves the build built with no lock', async () => {
    await built(admin)
    vi.spyOn(fake.db, 'runTransaction').mockRejectedValueOnce(new Error('ABORTED: too much contention'))
    await expect(run({ action: 'publish', buildId: 'b1', confirm: true }, admin)).rejects.toThrow('ABORTED')
    expect(calls).toEqual([])
    expect(buildDoc().status).toBe('built')
    noLiveLock()
  })
  it('publish preview never claims, even over a live lock', async () => {
    await built()
    const spy = vi.spyOn(fake.db, 'runTransaction')
    expect(await run({ action: 'publish', buildId: 'b1' })).toMatchObject({ needsConfirm: true })
    expect(buildDoc()).toMatchObject({ status: 'built' })
    noLiveLock()
    setBuild({ status: 'publishing', lockUntil: NOW.getTime() + 60_000 })
    expect(await run({ action: 'publish', buildId: 'b1' })).toMatchObject({ needsConfirm: true })
    expect(buildDoc()).toMatchObject({ status: 'publishing', lockUntil: NOW.getTime() + 60_000 })
    expect(spy).not.toHaveBeenCalled()
    expect(calls).toEqual([])
  })
  it('an over-hard-max publish by a non-admin is refused before any claim', async () => {
    await built(marketing, { dailyBudget: 20000 })
    const spy = vi.spyOn(fake.db, 'runTransaction')
    await expect(run({ action: 'publish', buildId: 'b1', confirm: true })).rejects.toMatchObject({ code: 'permission-denied' })
    expect(spy).not.toHaveBeenCalled()
    noLiveLock()
  })
  it('a resuming build cannot be published, lock or not', async () => {
    await built(admin)
    setBuild({ status: 'resuming', lockUntil: NOW.getTime() - 1 })
    await expect(run({ action: 'publish', buildId: 'b1', confirm: true }, admin)).rejects.toMatchObject({ code: 'failed-precondition', message: 'Only a finished build can be published' })
    expect(calls).toEqual([])
  })
  it('resume of a publishing build is refused: live lock says busy, stale lock says not unfinished', async () => {
    await built()
    setBuild({ status: 'publishing', lockUntil: NOW.getTime() + 60_000 })
    await expect(run({ action: 'resume', buildId: 'b1' })).rejects.toMatchObject({ code: 'failed-precondition', message: 'This build is already being processed.' })
    setBuild({ status: 'publishing', lockUntil: NOW.getTime() - 1 })
    await expect(run({ action: 'resume', buildId: 'b1' })).rejects.toMatchObject({ code: 'failed-precondition', message: 'Only an unfinished build can be resumed' })
    expect(calls).toEqual([])
    expect(buildDoc().status).toBe('publishing')
  })
  // BUG metaCreate.ts:220-222: discard checks only published/pending-approval. A build that is 'publishing' or
  // 'resuming' under a live lock is deleted on Meta while the other call is still writing to those objects.
  // Fix: in discard, refuse `(status === 'publishing' || status === 'resuming') && Number(lockUntil) > now` (or claim it).
  it.each([['publishing'], ['resuming']])('discard of a %s build under a live lock is refused with no DELETE', async status => {
    await built()
    setBuild({ status, lockUntil: NOW.getTime() + 60_000 })
    await expect(run({ action: 'discard', buildId: 'b1' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(calls.filter(c => c.method === 'DELETE')).toEqual([])
  })
})

describe('claim: every exit releases the lock', () => {
  it('admin publish success', async () => {
    await built(admin)
    await run({ action: 'publish', buildId: 'b1', confirm: true }, admin)
    expect(buildDoc()).toMatchObject({ status: 'published', lockUntil: 'DELETE' })
  })
  it('approval path success', async () => {
    await built()
    await run({ action: 'publish', buildId: 'b1', confirm: true })
    expect(buildDoc()).toMatchObject({ status: 'pending-approval', lockUntil: 'DELETE' })
  })
  it('activation failure', async () => {
    await built(admin)
    net.fail = c => c.path === '/S1'
    await run({ action: 'publish', buildId: 'b1', confirm: true }, admin).catch(() => undefined)
    expect(buildDoc()).toMatchObject({ status: 'failed', lockUntil: 'DELETE' })
  })
  it('approval submit failure', async () => {
    await built()
    approve.mockRejectedValueOnce(new Error('boom'))
    await run({ action: 'publish', buildId: 'b1', confirm: true }).catch(() => undefined)
    expect(buildDoc()).toMatchObject({ status: 'built', lockUntil: 'DELETE' })
  })
  it('an unexpected throw inside publish puts the build back to built and removes lockUntil', async () => {
    await built()
    const original = fake.db.collection
    vi.spyOn(fake.db, 'collection').mockImplementation(((name: string) => (name === 'meta_changes'
      ? { doc: () => ({ id: 'cX', path: 'meta_changes/cX', set: async () => { throw new Error('firestore down') } }) }
      : original(name))) as never)
    await expect(run({ action: 'publish', buildId: 'b1', confirm: true })).rejects.toThrow('firestore down')
    expect(buildDoc()).toMatchObject({ status: 'built', lockUntil: 'DELETE' })
  })
  // BUG metaCreate.ts:319-323 (and 333): a Firestore failure writing the change doc (or the approvalId) after the ad
  // and ad set were set ACTIVE skips rollback(). publish() (line 282) only resets the build to 'built', so both
  // children stay ACTIVE with no stillActive record. Fix: wrap lines 319-334 in the same try that calls rollback()
  // and records stillActive, not just submitServerApproval.
  it('an unexpected throw after the children went ACTIVE pauses them again', async () => {
    await built()
    const original = fake.db.collection
    vi.spyOn(fake.db, 'collection').mockImplementation(((name: string) => (name === 'meta_changes'
      ? { doc: () => ({ id: 'cX', path: 'meta_changes/cX', set: async () => { throw new Error('firestore down') } }) }
      : original(name))) as never)
    await run({ action: 'publish', buildId: 'b1', confirm: true }).catch(() => undefined)
    expect(statusCalls()).toEqual(['POST /A1 ACTIVE', 'POST /S1 ACTIVE', 'POST /S1 PAUSED', 'POST /A1 PAUSED'])
  })
  it('resume: a Meta failure releases the lock and marks failed', async () => {
    net.fail = c => c.path === '/act_1/adcreatives'
    await run({ action: 'build', ...good }).catch(() => undefined)
    await run({ action: 'resume', buildId: 'b1' }).catch(() => undefined)
    expect(buildDoc()).toMatchObject({ status: 'failed', lockUntil: 'DELETE' })
  })
  it('resume: a corrupt stored input still releases the lock', async () => {
    net.fail = c => c.path === '/act_1/adcreatives'
    await run({ action: 'build', ...good }).catch(() => undefined)
    net.fail = null
    setBuild({ input: { ...(buildDoc().input as Data), startTime: 'not a date' }, adsetId: null })
    await expect(run({ action: 'resume', buildId: 'b1' })).rejects.toThrow()
    expect(buildDoc()).toMatchObject({ status: 'failed', lockUntil: 'DELETE' })
  })
})

describe('claim: publish guards', () => {
  it.each([['campaignId'], ['adsetId'], ['creativeId'], ['adId']])('a blank %s refuses publish with no claim and no Meta call', async key => {
    await built(admin)
    setBuild({ [key]: '   ' })
    const spy = vi.spyOn(fake.db, 'runTransaction')
    await expect(run({ action: 'publish', buildId: 'b1', confirm: true }, admin)).rejects.toMatchObject({ code: 'failed-precondition', message: 'This build is incomplete. Resume or discard it first.' })
    expect(spy).not.toHaveBeenCalled()
    expect(calls).toEqual([])
  })
  it('a numeric id is not accepted as an id', async () => {
    await built(admin)
    setBuild({ adId: 12345 })
    await expect(run({ action: 'publish', buildId: 'b1', confirm: true }, admin)).rejects.toMatchObject({ code: 'failed-precondition' })
  })
  it.each([[{}], [{ success: false }], [{ success: 'true' }], [{ success: 1 }]])('an ad activation answered %j is a failure: no approval, build failed', async body => {
    await built()
    net.override = c => (c.path === '/A1' && c.body?.status === 'ACTIVE' ? json(200, body) : undefined)
    await expect(run({ action: 'publish', buildId: 'b1', confirm: true })).rejects.toMatchObject({ code: 'unavailable' })
    expect(statusCalls()).toEqual(['POST /A1 ACTIVE'])
    expect(approve).not.toHaveBeenCalled()
    expect(buildDoc()).toMatchObject({ status: 'failed', lockUntil: 'DELETE' })
  })
  it('approval path: a failed rollback pause after a submit failure records stillActive', async () => {
    await built()
    approve.mockRejectedValueOnce(new Error('boom'))
    net.fail = c => c.path === '/A1' && c.body?.status === 'PAUSED'
    await expect(run({ action: 'publish', buildId: 'b1', confirm: true })).rejects.toThrow('boom')
    expect(statusCalls()).toEqual(['POST /A1 ACTIVE', 'POST /S1 ACTIVE', 'POST /S1 PAUSED', 'POST /A1 PAUSED'])
    expect(buildDoc()).toMatchObject({ status: 'built', stillActive: ['A1'], lockUntil: 'DELETE' })
    expect(fake.docs.get('meta_changes/c2')).toMatchObject({ status: 'failed' })
  })
  it('admin path: both rollback pauses failing records both as stillActive, newest first', async () => {
    await built(admin)
    net.fail = c => c.path === '/C1' || c.body?.status === 'PAUSED'
    await expect(run({ action: 'publish', buildId: 'b1', confirm: true }, admin)).rejects.toMatchObject({ code: 'unavailable' })
    expect(buildDoc()).toMatchObject({ status: 'failed', stillActive: ['S1', 'A1'] })
  })
})

describe('tokens: estimate, refresh and claim paths', () => {
  it('the fake token appears in no audit, doc, result or error', async () => {
    const seen: unknown[] = []
    net.fail = c => c.path === '/act_1/delivery_estimate'
    seen.push((await errorOf(estimate())).message)
    net.fail = null
    net.estimate = { data: [{ daily_outcomes_curve: [{ reach: 5 }] }] }
    seen.push(await estimate())
    await pending()
    setChange({ status: 'rejected' })
    net.fail = c => c.path === '/A1'
    seen.push((await errorOf(run({ action: 'refresh', buildId: 'b1' }))).message)
    net.fail = null
    seen.push(await run({ action: 'refresh', buildId: 'b1' }))
    await built(admin)
    net.fail = c => c.path === '/C1' || c.body?.status === 'PAUSED'
    seen.push((await errorOf(run({ action: 'publish', buildId: 'b3', confirm: true }, admin))).message)
    leakFree(...seen)
    expect(JSON.stringify(seen)).not.toContain(encodeURIComponent(TOKEN))
  })
})
