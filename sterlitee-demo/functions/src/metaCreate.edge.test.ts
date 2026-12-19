import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Adversarial cases for runMetaCreate. `it.fails` marks a real defect: the test states the correct behaviour and fails today.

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

type Call = { method: string; path: string; body: Data | undefined }
const calls: Call[] = []
const net = {
  fail: null as null | ((call: Call) => boolean),
  code: 100,
  // Returns a response to use instead of the default one.
  override: null as null | ((call: Call) => Response | undefined),
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const NOW = new Date('2026-03-10T06:00:00Z')
const marketing = { email: 'm@x.com', role: 'marketing', isAdmin: false, isHr: false }
const other = { email: 'o@x.com', role: 'marketing', isAdmin: false, isHr: false }
const admin = { email: 'a@x.com', role: 'admin', isAdmin: true, isHr: true }
const run = (data: Data, who: Data = marketing) => runMetaCreate(fake.db as never, who as never, data, TOKEN, 'https://graph.test/v23.0', NOW)

const good = {
  campaignName: 'Camp', startTime: '2026-03-12T09:00', dailyBudget: 1000, lat: 17.4, lng: 78.4, formId: '123', imageHash: 'H1', primaryText: 'Buy', headline: 'Head', cta: 'SIGN_UP',
}
const MB5 = 5 * 1024 * 1024
const JPEG_HEAD = [0xff, 0xd8, 0xff]
const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const bytesOf = (head: number[], total: number) => { const out = Buffer.alloc(total); Buffer.from(head).copy(out); return out }
const b64 = (head: number[], total: number) => bytesOf(head, total).toString('base64')
let imageUrl = ''

const settings = (extra: Data = {}) => fake.docs.set('shared_documents/crm_settings', { doc: { meta: { adAccountId: 'act_1', pageId: '555' }, permissions: { marketingRoles: ['marketing'] }, ...extra } })

beforeEach(() => {
  fake.reset()
  approve.mockClear()
  calls.length = 0
  net.fail = null
  net.code = 100
  net.override = null
  imageUrl = `https://scontent.test/i.png?a=1&access_token=${encodeURIComponent(TOKEN)}`
  settings()
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    const path = url.pathname.replace('/v23.0', '')
    const method = init?.method ?? 'GET'
    const body = init?.body ? (JSON.parse(String(init.body)) as Data) : undefined
    const call = { method, path, body }
    calls.push(call)
    const echoed = url.searchParams.get('access_token') ?? ''
    if (net.fail?.(call)) {
      return json(400, { error: { message: `bad ${echoed} ${encodeURIComponent(echoed)} access_token=${echoed}`, code: net.code, error_user_msg: `token was ${echoed}` } })
    }
    const replaced = net.override?.(call)
    if (replaced) return replaced
    if (path === '/act_1/campaigns') return json(200, { id: 'C1' })
    if (path === '/act_1/adsets') return json(200, body?.execution_options ? { success: true } : { id: 'S1' })
    if (path === '/act_1/adcreatives') return json(200, { id: 'CR1' })
    if (path === '/act_1/ads') return json(200, { id: 'A1' })
    if (path === '/act_1/adimages') return json(200, { images: { x: { hash: 'HASH9', url: imageUrl } } })
    return json(200, { success: true })
  })
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

const posts = () => calls.filter(c => c.method === 'POST')
const statusCalls = () => calls.map(c => `${c.method} ${c.path} ${String(c.body?.status ?? '')}`.trim())
const buildDoc = (id = 'b1') => fake.docs.get(`meta_builds/${id}`) as Data
const built = async (who: Data = marketing, extra: Data = {}) => { await run({ action: 'build', ...good, ...extra }, who); calls.length = 0; fake.audits.length = 0 }
const leakFree = (...extra: unknown[]) => expect(JSON.stringify([fake.audits, [...fake.docs.values()], ...extra])).not.toContain(TOKEN_PREFIX)
const errorOf = (promise: Promise<unknown>) => promise.then(() => { throw new Error('expected a rejection') }, e => e as Error & { code: string })

describe('uploadImage: size', () => {
  it('accepts a JPEG of exactly 5 MB decoded', async () => {
    const result = await run({ action: 'uploadImage', base64: b64(JPEG_HEAD, MB5), name: 'big.jpg' })
    expect(result).toMatchObject({ hash: 'HASH9' })
    expect(Buffer.from(String(posts()[0].body?.bytes), 'base64').length).toBe(MB5)
  })
  it('rejects one byte over 5 MB without calling Meta', async () => {
    const error = await errorOf(run({ action: 'uploadImage', base64: b64(JPEG_HEAD, MB5 + 1), name: 'big.jpg' }))
    expect(error).toMatchObject({ code: 'invalid-argument', message: expect.stringContaining('5 MB') })
    expect(calls).toEqual([])
  })
  it('rejects an oversized string before decoding it', async () => {
    const from = vi.spyOn(Buffer, 'from')
    const huge = 'A'.repeat(Math.ceil((MB5 * 4) / 3) + 9)
    await expect(run({ action: 'uploadImage', base64: huge, name: 'x' })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(from.mock.calls.filter(args => (args as unknown[])[1] === 'base64')).toEqual([])
    expect(calls).toEqual([])
  })
  it('accepts the data-URL prefix and does not count it toward the size', async () => {
    const result = await run({ action: 'uploadImage', base64: `data:image/jpeg;base64,${b64(JPEG_HEAD, MB5)}`, name: 'a.jpg' })
    expect(result).toMatchObject({ hash: 'HASH9' })
  })
})

describe('uploadImage: content', () => {
  it.each([
    ['empty string', ''],
    ['undefined', undefined],
    ['null', null],
    ['a number', 12345],
    ['only a data-URL prefix', 'data:image/png;base64,'],
    ['invalid base64', '!!!!@@@@####'],
    ['whitespace', '   \n  '],
    ['GIF', b64([...Buffer.from('GIF89a')], 64)],
    ['WebP', Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 '), Buffer.alloc(32)]).toString('base64')],
    ['SVG', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64')],
    ['SVG data URL', `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64')}`],
    ['JPEG magic only (3 bytes)', b64(JPEG_HEAD, 3)],
    ['PNG magic only (8 bytes)', b64(PNG_HEAD, 8)],
    ['a truncated PNG magic', b64(PNG_HEAD.slice(0, 7), 32)],
  ])('rejects %s as invalid-argument without calling Meta', async (_label, base64) => {
    await expect(run({ action: 'uploadImage', base64, name: 'x' })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(calls).toEqual([])
    expect(fake.audits).toEqual([])
  })
  it('accepts the smallest JPEG and PNG past the magic bytes (4 and 9 bytes)', async () => {
    await expect(run({ action: 'uploadImage', base64: b64(JPEG_HEAD, 4), name: 'a' })).resolves.toMatchObject({ hash: 'HASH9' })
    await expect(run({ action: 'uploadImage', base64: b64(PNG_HEAD, 9), name: 'b' })).resolves.toMatchObject({ hash: 'HASH9' })
  })
  // Behaviour: only the magic bytes are checked; a corrupt body is left for Meta to refuse.
  it('a PNG header followed by junk passes the local check and is uploaded as sent', async () => {
    const junk = Buffer.concat([Buffer.from(PNG_HEAD), Buffer.from('<?php system($_GET[1]); ?> not really a png')])
    await run({ action: 'uploadImage', base64: junk.toString('base64'), name: 'x.png' })
    expect(posts()[0].body?.bytes).toBe(junk.toString('base64'))
  })
  // Behaviour: the data-URL mime is ignored; the bytes decide, and JPEG is allowed.
  it('an image/png data URL carrying JPEG bytes is accepted and the JPEG bytes are sent', async () => {
    const jpeg = b64(JPEG_HEAD, 40)
    await run({ action: 'uploadImage', base64: `data:image/png;base64,${jpeg}`, name: 'x.png' })
    expect(posts()[0].body?.bytes).toBe(jpeg)
  })
  it.each([
    ['a POSIX path', '../../etc/passwd.png'],
    ['a Windows path', 'C:\\Users\\vijay\\Desktop\\a b.png'],
    ['HTML', '<img src=x onerror=alert(1)>.png'],
    ['a quote and newline', 'a"\n\r.png'],
  ])('a name containing %s is reduced to a safe file name', async (_label, name) => {
    await run({ action: 'uploadImage', base64: b64(JPEG_HEAD, 16), name })
    const sent = String(posts()[0].body?.name)
    expect(sent).toMatch(/^[\w.-]+$/)
    expect(sent.length).toBeLessThanOrEqual(100)
    expect(fake.audits[0]).toMatchObject({ action: 'uploadImage', result: 'ok' })
    expect(String(fake.audits[0].objectName)).toMatch(/^[\w.-]+$/)
  })
  it('a missing or fully stripped name falls back to "image"', async () => {
    await run({ action: 'uploadImage', base64: b64(JPEG_HEAD, 16) })
    expect(posts()[0].body?.name).toBe('image')
  })
  it('a name over 100 characters is cut to 100', async () => {
    await run({ action: 'uploadImage', base64: b64(JPEG_HEAD, 16), name: `${'n'.repeat(150)}.png` })
    expect(String(posts()[0].body?.name)).toHaveLength(100)
  })
  it('Meta returning no hash is unavailable, but the write is still audited', async () => {
    net.override = c => (c.path === '/act_1/adimages' ? json(200, { images: {} }) : undefined)
    await expect(run({ action: 'uploadImage', base64: b64(JPEG_HEAD, 16), name: 'x' })).rejects.toMatchObject({ code: 'unavailable' })
    expect(fake.audits).toHaveLength(1)
  })
  it('a failed upload is audited as an error, not retried, and the token is scrubbed', async () => {
    net.fail = c => c.path === '/act_1/adimages'
    net.code = 4
    const error = await errorOf(run({ action: 'uploadImage', base64: b64(JPEG_HEAD, 16), name: 'x' }))
    expect(error.code).toBe('unavailable')
    expect(posts()).toHaveLength(1)
    expect(fake.audits).toEqual([expect.objectContaining({ action: 'uploadImage', result: 'error' })])
    leakFree(error.message)
  })
})

describe('uploadImage: token in the returned url', () => {
  it.each([
    ['URL-encoded access_token', (t: string) => `https://scontent.test/i.png?a=1&access_token=${encodeURIComponent(t)}`],
    ['raw access_token', (t: string) => `https://scontent.test/i.png?access_token=${t}&a=1`],
    ['token in the path', (t: string) => `https://scontent.test/${t}/i.png`],
    ['not a URL', (t: string) => `garbage access_token=${t} more`],
  ])('strips the %s', async (_label, make) => {
    imageUrl = make(TOKEN)
    const result = (await run({ action: 'uploadImage', base64: b64(JPEG_HEAD, 16), name: 'x' })) as { url: string }
    expect(result.url).not.toContain(TOKEN_PREFIX)
    expect(result.url).not.toContain('access_token=E')
    leakFree(result)
  })
  // BUG metaCreate.ts:68-70: URL re-serialises an unencoded token in another parameter ('/' and '=' become %2F/%3D,
  // '+' stays), which matches none of scrubToken's three forms. Fix: run scrubToken on `raw` before parsing it.
  it('strips the token when Meta echoes it unencoded in another query parameter', async () => {
    imageUrl = `https://scontent.test/i.png?sig=${TOKEN}&access_token=x`
    const result = (await run({ action: 'uploadImage', base64: b64(JPEG_HEAD, 16), name: 'x' })) as { url: string }
    expect(result.url).not.toContain(TOKEN_PREFIX)
  })
})

describe('build: input that must not reach Meta', () => {
  it('smuggled status, bid, objective and campaign fields reach no POST', async () => {
    await run({
      action: 'build', ...good, status: 'ACTIVE', effective_status: 'ACTIVE', bid_amount: 99999, bid_strategy: 'COST_CAP', objective: 'OUTCOME_SALES',
      special_ad_categories: [], campaign_id: '777', execution_options: [], daily_budget: '99999999', spend_cap: 1, buying_type: 'RESERVED', adset_id: '888',
    })
    const bodies = JSON.stringify(posts().map(c => c.body))
    for (const needle of ['ACTIVE', 'bid_amount', 'COST_CAP', 'OUTCOME_SALES', '777', '888', '99999999', 'spend_cap', 'RESERVED', 'effective_status']) expect(bodies).not.toContain(needle)
    for (const call of posts()) if ('status' in (call.body ?? {})) expect(call.body?.status).toBe('PAUSED')
    expect(posts()[0].body).toMatchObject({ objective: 'OUTCOME_LEADS', special_ad_categories: ['HOUSING'], buying_type: 'AUCTION' })
    expect(posts()[2].body).toMatchObject({ campaign_id: 'C1', daily_budget: '100000', bid_strategy: 'LOWEST_COST_WITHOUT_CAP' })
  })
  it('a string budget is not a number: no default is filled in', async () => {
    await expect(run({ action: 'build', ...good, dailyBudget: '50000' })).rejects.toMatchObject({ code: 'invalid-argument', message: 'Enter a budget.' })
    expect(posts()).toEqual([])
  })
  it('smuggled detailed targeting never reaches the ad set POST', async () => {
    await run({ action: 'build', ...good, detailedTargeting: { interests: [{ id: '6003' }] }, exclusions: { custom_audiences: [{ id: '1' }] } })
    const adset = JSON.stringify(posts()[2].body)
    expect(adset).not.toContain('6003')
    expect(adset).not.toContain('custom_audiences')
  })
  it.each([['12a'], ['1e3'], ['-1'], ['12.5'], ['0x1F'], ['１２３'], ['123; DROP'], ['']])('a formId of %j is invalid-argument and creates nothing', async formId => {
    await expect(run({ action: 'build', ...good, formId })).rejects.toMatchObject({ code: 'invalid-argument', message: expect.stringContaining('Pick a lead form.') })
    expect(calls).toEqual([])
    expect(fake.docs.has('meta_builds/b1')).toBe(false)
  })
  it('a formId with surrounding spaces is trimmed and accepted', async () => {
    await run({ action: 'build', ...good, formId: ' 123 ' })
    expect(JSON.stringify(posts()[3].body)).toContain('"lead_gen_form_id":"123"')
  })
  // BUG metaCreate.ts:113: text(data.formId, 40) silently truncates before validateBuild sees it, so a 41+ digit id is
  // attached to the ad as a different, 40-digit form. Fix: reject a formId longer than 40 instead of slicing it.
  it('a numeric formId over 40 digits is refused rather than truncated', async () => {
    await expect(run({ action: 'build', ...good, formId: '1'.repeat(41) })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('housing rules force age, gender, radius and targeting, return four warnings, and store them', async () => {
    const result = (await run({ action: 'build', ...good, ageMin: 30, ageMax: 50, genders: [2], radiusKm: 5, detailedTargeting: { a: 1 } })) as { warnings: string[] }
    expect(result.warnings).toHaveLength(4)
    const targeting = posts()[2].body?.targeting as Data
    expect(targeting).toMatchObject({ age_min: 18, age_max: 65 })
    expect(targeting).not.toHaveProperty('genders')
    expect(JSON.stringify(targeting)).toContain('"radius":25')
    expect(buildDoc().warnings).toEqual(result.warnings)
  })
  it('housing radius at the 25 km minimum is not changed and gives no warning', async () => {
    const result = (await run({ action: 'build', ...good, radiusKm: 25 })) as { warnings: string[] }
    expect(result.warnings).toEqual([])
  })
  // Housing raises any small or non-numeric radius to 25, so these are accepted.
  it.each([[0], [-5], [Number.NaN]])('radius %s is raised to 25 under housing', async radiusKm => {
    await expect(run({ action: 'build', ...good, radiusKm })).resolves.toMatchObject({ buildId: 'b1' })
    expect(JSON.stringify(posts()[2].body)).toContain('"radius":25')
  })
  it('radius 80 is accepted and 81 is invalid-argument', async () => {
    await expect(run({ action: 'build', ...good, radiusKm: 80 })).resolves.toMatchObject({ buildId: 'b1' })
    await expect(run({ action: 'build', ...good, radiusKm: 81 })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('missing coordinates with no default location are invalid-argument', async () => {
    const { lat: _lat, lng: _lng, ...rest } = good
    await expect(run({ action: 'build', ...rest })).rejects.toMatchObject({ code: 'invalid-argument', message: expect.stringContaining('Latitude') })
    expect(calls).toEqual([])
  })
})

describe('build: validate_only', () => {
  it('an HTTP error on validate_only stops before the real ad set POST', async () => {
    net.fail = c => c.path === '/act_1/adsets' && Array.isArray(c.body?.execution_options)
    await expect(run({ action: 'build', ...good })).rejects.toMatchObject({ code: 'unavailable' })
    expect(posts().map(c => c.path)).toEqual(['/act_1/campaigns', '/act_1/adsets'])
  })
  // BUG metaCreate.ts:137: the validate_only result is discarded, so {success:false} at HTTP 200 still creates the ad set.
  // Fix: `const check = await post(...validate_only...); if (check.success !== true) throw new HttpsError('unavailable', ...)`.
  it('validate_only answering {success:false} with HTTP 200 does not create the ad set', async () => {
    net.override = c => (c.path === '/act_1/adsets' && c.body?.execution_options ? json(200, { success: false }) : undefined)
    await run({ action: 'build', ...good }).catch(() => undefined)
    expect(posts().map(c => c.path)).toEqual(['/act_1/campaigns', '/act_1/adsets'])
    expect(buildDoc()).toMatchObject({ status: 'failed', failedStep: 'adset' })
  })
  // Same defect: graphClient only raises on !response.ok, and post() treats any 200 body as success.
  it('validate_only answering HTTP 200 with an error body does not create the ad set', async () => {
    net.override = c => (c.path === '/act_1/adsets' && c.body?.execution_options ? json(200, { error: { message: 'Invalid targeting', code: 100 } }) : undefined)
    await run({ action: 'build', ...good }).catch(() => undefined)
    expect(posts().map(c => c.path)).toEqual(['/act_1/campaigns', '/act_1/adsets'])
    expect(buildDoc()).toMatchObject({ status: 'failed', failedStep: 'adset' })
  })
  it('a create step answering HTTP 200 with an error body and no id fails the build', async () => {
    net.override = c => (c.path === '/act_1/campaigns' ? json(200, { error: { message: 'nope' } }) : undefined)
    await expect(run({ action: 'build', ...good })).rejects.toMatchObject({ code: 'unavailable', message: expect.stringContaining('id') })
    expect(buildDoc()).toMatchObject({ status: 'failed', failedStep: 'campaign' })
    expect(posts()).toHaveLength(1)
  })
})

describe('build: failure at each step', () => {
  const isValidate = (c: Call) => Array.isArray(c.body?.execution_options)
  it.each([
    ['campaign', (c: Call) => c.path === '/act_1/campaigns', 'campaign', {}, 1],
    ['adset validate_only', (c: Call) => c.path === '/act_1/adsets' && isValidate(c), 'adset', { campaignId: 'C1' }, 2],
    ['adset create', (c: Call) => c.path === '/act_1/adsets' && !isValidate(c), 'adset', { campaignId: 'C1' }, 3],
    ['creative', (c: Call) => c.path === '/act_1/adcreatives', 'creative', { campaignId: 'C1', adsetId: 'S1' }, 4],
    ['ad', (c: Call) => c.path === '/act_1/ads', 'ad', { campaignId: 'C1', adsetId: 'S1', creativeId: 'CR1' }, 5],
  ] as const)('fails at the %s: keeps earlier ids, status failed, nothing ACTIVE, error scrubbed, rethrown', async (_label, match, step, kept, postCount) => {
    net.fail = match
    const error = await errorOf(run({ action: 'build', ...good }))
    expect(error.code).toBe('unavailable')
    expect(posts()).toHaveLength(postCount)
    const doc = buildDoc()
    expect(doc).toMatchObject({ status: 'failed', failedStep: step, by: 'm@x.com', ...kept })
    for (const key of ['campaignId', 'adsetId', 'creativeId', 'adId']) if (!(key in kept)) expect(doc[key]).toBeUndefined()
    expect(JSON.stringify(posts().map(c => c.body))).not.toContain('ACTIVE')
    expect(String(doc.error)).toContain('bad')
    expect(String(doc.error).length).toBeLessThanOrEqual(500)
    expect(fake.audits).toHaveLength(postCount)
    expect(fake.audits.at(-1)).toMatchObject({ result: 'error' })
    leakFree(error.message)
  })
  it('the build doc exists, status building, before the first Meta POST', async () => {
    let seen: Data | undefined
    net.override = c => { if (c.path === '/act_1/campaigns') seen = structuredClone(buildDoc()); return undefined }
    await run({ action: 'build', ...good })
    expect(seen).toMatchObject({ status: 'building', step: 'start', by: 'm@x.com', formId: '123' })
  })
  it('success sets status built with every id and clears the error', async () => {
    await run({ action: 'build', ...good })
    expect(buildDoc()).toMatchObject({ status: 'built', step: 'done', error: 'DELETE', campaignId: 'C1', adsetId: 'S1', creativeId: 'CR1', adId: 'A1' })
  })
  // Behaviour: no dedupe on input, so two identical builds create two independent sets of PAUSED objects.
  it('two concurrent builds with the same input create two separate builds', async () => {
    const [first, second] = (await Promise.all([run({ action: 'build', ...good }), run({ action: 'build', ...good })])) as Data[]
    expect(first.buildId).not.toBe(second.buildId)
    expect(posts().filter(c => c.path === '/act_1/campaigns')).toHaveLength(2)
    expect(buildDoc('b1')).toMatchObject({ status: 'built' })
    expect(buildDoc('b2')).toMatchObject({ status: 'built' })
    expect(JSON.stringify(posts().map(c => c.body))).not.toContain('ACTIVE')
  })
})

describe('resume', () => {
  const failAtCreative = async () => {
    net.fail = c => c.path === '/act_1/adcreatives'
    await run({ action: 'build', ...good }).catch(() => undefined)
    net.fail = null
    calls.length = 0
  }
  it('a different marketing user is denied and nothing is created', async () => {
    await failAtCreative()
    await expect(run({ action: 'resume', buildId: 'b1' }, other)).rejects.toMatchObject({ code: 'permission-denied' })
    expect(calls).toEqual([])
  })
  it('an admin may resume someone else’s build and only the missing objects are created', async () => {
    await failAtCreative()
    await expect(run({ action: 'resume', buildId: 'b1' }, admin)).resolves.toMatchObject({ creativeId: 'CR1', adId: 'A1' })
    expect(posts().map(c => c.path)).toEqual(['/act_1/adcreatives', '/act_1/ads'])
    expect(posts()[1].body).toMatchObject({ adset_id: 'S1', creative: { creative_id: 'CR1' }, status: 'PAUSED' })
  })
  it('an admin whose role is spelled " Admin " is still treated as admin', async () => {
    await failAtCreative()
    await expect(run({ action: 'resume', buildId: 'b1' }, { ...admin, role: ' Admin ' })).resolves.toMatchObject({ adId: 'A1' })
  })
  it.each([['built'], ['discarded'], ['published'], ['pending-approval'], [undefined]])('a %s build cannot be resumed', async status => {
    await built()
    fake.docs.set('meta_builds/b1', { ...buildDoc(), status })
    await expect(run({ action: 'resume', buildId: 'b1' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(calls).toEqual([])
  })
  it('a building build (interrupted) can be resumed', async () => {
    await failAtCreative()
    fake.docs.set('meta_builds/b1', { ...buildDoc(), status: 'building' })
    await expect(run({ action: 'resume', buildId: 'b1' })).resolves.toMatchObject({ adId: 'A1' })
  })
  it.each([['../shared_documents/crm_settings'], ['b1/x'], [''], [42], ['a b']])('a buildId of %j is invalid-argument', async buildId => {
    await expect(run({ action: 'resume', buildId })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('an unknown buildId is not-found', async () => {
    await expect(run({ action: 'resume', buildId: 'nope' })).rejects.toMatchObject({ code: 'not-found' })
  })
  it('a second failure during resume keeps the ids from the first run', async () => {
    await failAtCreative()
    net.fail = c => c.path === '/act_1/ads'
    await expect(run({ action: 'resume', buildId: 'b1' })).rejects.toMatchObject({ code: 'unavailable' })
    expect(buildDoc()).toMatchObject({ status: 'failed', failedStep: 'ad', campaignId: 'C1', adsetId: 'S1', creativeId: 'CR1' })
  })
  // BUG metaCreate.ts:186-188: the status check and runSteps are not in a transaction or lease, so two concurrent resumes
  // both see 'failed' and each creates the missing creative and ad (duplicate, orphaned objects on Meta). Fix: claim the
  // build in a Firestore transaction (failed/building -> 'resuming' with a lease) before calling runSteps.
  it('two concurrent resumes create the missing objects once', async () => {
    await failAtCreative()
    await Promise.allSettled([run({ action: 'resume', buildId: 'b1' }), run({ action: 'resume', buildId: 'b1' })])
    expect(posts().filter(c => c.path === '/act_1/adcreatives')).toHaveLength(1)
  })
})

describe('discard', () => {
  it('another marketing user is denied; nothing is deleted', async () => {
    await built()
    await expect(run({ action: 'discard', buildId: 'b1' }, other)).rejects.toMatchObject({ code: 'permission-denied' })
    expect(calls).toEqual([])
  })
  it('an admin can discard someone else’s build, last-first, with one audit per DELETE', async () => {
    await built()
    await run({ action: 'discard', buildId: 'b1' }, admin)
    expect(statusCalls()).toEqual(['DELETE /A1', 'DELETE /CR1', 'DELETE /S1', 'DELETE /C1'])
    expect(fake.audits.map(a => a.action)).toEqual(['discard:ad', 'discard:creative', 'discard:adset', 'discard:campaign'])
    expect(buildDoc()).toMatchObject({ status: 'discarded', campaignId: null, adsetId: null, creativeId: null, adId: null })
  })
  it('partway failure then a second discard: nothing already deleted is deleted again', async () => {
    await built()
    net.fail = c => c.method === 'DELETE' && c.path === '/CR1'
    const error = await errorOf(run({ action: 'discard', buildId: 'b1' }))
    expect(error.code).toBe('unavailable')
    expect(buildDoc()).toMatchObject({ adId: null, creativeId: 'CR1', adsetId: 'S1', campaignId: 'C1', status: 'failed', error: expect.stringContaining('already deleted: A1') })
    expect(fake.audits.map(a => `${a.action} ${a.result}`)).toEqual(['discard:ad ok', 'discard:creative error'])
    leakFree(error.message)
    net.fail = null
    calls.length = 0
    await run({ action: 'discard', buildId: 'b1' })
    expect(statusCalls()).toEqual(['DELETE /CR1', 'DELETE /S1', 'DELETE /C1'])
    expect(buildDoc()).toMatchObject({ status: 'discarded' })
  })
  it('a DELETE is never retried', async () => {
    await built()
    net.fail = c => c.method === 'DELETE' && c.path === '/A1'
    net.code = 4
    await expect(run({ action: 'discard', buildId: 'b1' })).rejects.toMatchObject({ code: 'unavailable' })
    expect(statusCalls()).toEqual(['DELETE /A1'])
  })
  it.each([['published'], ['pending-approval']])('a %s build is refused with no DELETE', async status => {
    await built()
    fake.docs.set('meta_builds/b1', { ...buildDoc(), status })
    await expect(run({ action: 'discard', buildId: 'b1' }, admin)).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(calls).toEqual([])
  })
  it('discarding an already discarded build makes no Meta call', async () => {
    await built()
    await run({ action: 'discard', buildId: 'b1' })
    calls.length = 0
    await expect(run({ action: 'discard', buildId: 'b1' })).resolves.toEqual({ discarded: true })
    expect(calls).toEqual([])
  })
  // BUG metaCreate.ts:220-224 with :192-207: a partial discard leaves status 'built' with some ids cleared, and publish
  // never checks the ids, so it POSTs {status:ACTIVE} to the Graph root ('' id) and then activates the ad set and campaign.
  // Fix: in publish, refuse unless campaignId, adsetId, creativeId and adId are all set (and/or mark a partial discard 'failed').
  it('publish after a partial discard is refused instead of activating what is left', async () => {
    await built(admin)
    net.fail = c => c.method === 'DELETE' && c.path === '/CR1'
    await run({ action: 'discard', buildId: 'b1' }, admin).catch(() => undefined)
    net.fail = null
    calls.length = 0
    await expect(run({ action: 'publish', buildId: 'b1', confirm: true }, admin)).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(posts()).toEqual([])
  })
})

describe('publish: guards and money', () => {
  it('publish of a non-built build is refused', async () => {
    await built()
    for (const status of ['building', 'failed', 'discarded', 'published', 'pending-approval']) {
      fake.docs.set('meta_builds/b1', { ...buildDoc(), status })
      await expect(run({ action: 'publish', buildId: 'b1', confirm: true }, admin)).rejects.toMatchObject({ code: 'failed-precondition' })
    }
    expect(calls).toEqual([])
  })
  it('only confirm === true publishes; truthy look-alikes just preview', async () => {
    await built()
    for (const confirm of ['true', 1, {}, [true]]) {
      expect(await run({ action: 'publish', buildId: 'b1', confirm })).toMatchObject({ needsConfirm: true, verdict: 'approval', money: { currency: 'INR' } })
    }
    expect(calls).toEqual([])
    expect(approve).not.toHaveBeenCalled()
  })
  it('a marketing user publishing ₹1/day still goes to approval (publishAlwaysNeedsApproval on)', async () => {
    await built(marketing, { dailyBudget: 1 })
    expect(await run({ action: 'publish', buildId: 'b1', confirm: true })).toMatchObject({ result: 'pending-approval' })
    expect(statusCalls()).toEqual(['POST /A1 ACTIVE', 'POST /S1 ACTIVE'])
    expect(approve.mock.calls[0][1]).toMatchObject({ amount: 1 })
  })
  // Behaviour: a publish starts from ₹0, so the percentage rule always trips; marketing never publishes directly.
  it('with publishAlwaysNeedsApproval off a marketing user still needs approval', async () => {
    settings({ metaManage: { guardrails: { publishAlwaysNeedsApproval: false } } })
    await built(marketing, { dailyBudget: 1 })
    expect(await run({ action: 'publish', buildId: 'b1' })).toMatchObject({ verdict: 'approval' })
  })
  it('exactly the hard max (₹10,000) is approval; ₹10,001 is permission-denied with no write', async () => {
    await built(marketing, { dailyBudget: 10000 })
    expect(await run({ action: 'publish', buildId: 'b1' })).toMatchObject({ verdict: 'approval' })
    fake.reset()
    settings()
    await built(marketing, { dailyBudget: 10001 })
    expect(await run({ action: 'publish', buildId: 'b1' })).toMatchObject({ needsConfirm: true, verdict: 'admin-only' })
    const error = await errorOf(run({ action: 'publish', buildId: 'b1', confirm: true }))
    expect(error).toMatchObject({ code: 'permission-denied', message: expect.stringContaining('10,000') })
    expect(calls).toEqual([])
    expect(approve).not.toHaveBeenCalled()
    expect(fake.audits).toEqual([expect.objectContaining({ action: 'publish', result: 'error' })])
    expect(buildDoc()).toMatchObject({ status: 'built' })
  })
  it('an admin over the hard max publishes directly', async () => {
    await built(admin, { dailyBudget: 50000 })
    expect(await run({ action: 'publish', buildId: 'b1', confirm: true }, admin)).toEqual({ result: 'published' })
  })
  it('another marketing user cannot publish, preview included', async () => {
    await built()
    await expect(run({ action: 'publish', buildId: 'b1' }, other)).rejects.toMatchObject({ code: 'permission-denied' })
    expect(calls).toEqual([])
  })
})

describe('publish: admin path', () => {
  it('activates ad -> adset -> campaign and audits each write plus the publish', async () => {
    await built(admin)
    await run({ action: 'publish', buildId: 'b1', confirm: true }, admin)
    expect(statusCalls()).toEqual(['POST /A1 ACTIVE', 'POST /S1 ACTIVE', 'POST /C1 ACTIVE'])
    expect(fake.audits.map(a => `${a.action} ${a.result}`)).toEqual(['publish:ad:ACTIVE ok', 'publish:adset:ACTIVE ok', 'publish:campaign:ACTIVE ok', 'publish ok'])
  })
  it('campaign activation fails after ad and adset: both paused newest first, all audited, status failed', async () => {
    await built(admin)
    net.fail = c => c.path === '/C1'
    const error = await errorOf(run({ action: 'publish', buildId: 'b1', confirm: true }, admin))
    expect(error.code).toBe('unavailable')
    expect(statusCalls()).toEqual(['POST /A1 ACTIVE', 'POST /S1 ACTIVE', 'POST /C1 ACTIVE', 'POST /S1 PAUSED', 'POST /A1 PAUSED'])
    expect(fake.audits.map(a => `${a.action} ${a.result}`)).toEqual(['publish:ad:ACTIVE ok', 'publish:adset:ACTIVE ok', 'publish:campaign:ACTIVE error', 'publish:adset:PAUSED ok', 'publish:ad:PAUSED ok'])
    expect(buildDoc()).toMatchObject({ status: 'failed' })
    leakFree(error.message)
  })
  it('adset activation fails: only the ad is paused; the campaign is never touched', async () => {
    await built(admin)
    net.fail = c => c.path === '/S1' && c.body?.status === 'ACTIVE'
    await expect(run({ action: 'publish', buildId: 'b1', confirm: true }, admin)).rejects.toMatchObject({ code: 'unavailable' })
    expect(statusCalls()).toEqual(['POST /A1 ACTIVE', 'POST /S1 ACTIVE', 'POST /A1 PAUSED'])
  })
  // Behaviour: the rollback is best effort. A failed pause is audited and the next one still runs, but the build
  // only says 'failed' and does not record that S1 may still be ACTIVE.
  it('a failing rollback pause does not stop the remaining pauses', async () => {
    await built(admin)
    net.fail = c => c.path === '/C1' || (c.path === '/S1' && c.body?.status === 'PAUSED')
    await expect(run({ action: 'publish', buildId: 'b1', confirm: true }, admin)).rejects.toMatchObject({ code: 'unavailable' })
    expect(statusCalls().slice(3)).toEqual(['POST /S1 PAUSED', 'POST /A1 PAUSED'])
    expect(fake.audits.find(a => a.action === 'publish:adset:PAUSED')).toMatchObject({ result: 'error' })
  })
  // BUG metaCreate.ts:212-213/245: setStatus ignores the response body, so an HTTP 200 without success:true (or with an
  // error body) counts as activated and the build is marked published. Fix: in setStatus, throw unless result.success === true.
  it('a campaign activation answered with HTTP 200 and an error body is not reported as published', async () => {
    await built(admin)
    net.override = c => (c.path === '/C1' ? json(200, { error: { message: 'Ad account disabled', code: 2635 } }) : undefined)
    await run({ action: 'publish', buildId: 'b1', confirm: true }, admin).catch(() => undefined)
    expect(buildDoc().status).not.toBe('published')
  })
  // BUG metaCreate.ts:219-220: the 'built' check is a plain read, so two concurrent confirms both pass and both activate
  // (6 ACTIVE writes, two publish audits). Fix: claim the build in a transaction ('built' -> 'publishing') before any write.
  it('two concurrent admin confirms activate once', async () => {
    await built(admin)
    await Promise.allSettled([run({ action: 'publish', buildId: 'b1', confirm: true }, admin), run({ action: 'publish', buildId: 'b1', confirm: true }, admin)])
    expect(posts().filter(c => c.body?.status === 'ACTIVE')).toHaveLength(3)
  })
})

describe('publish: approval path', () => {
  it('children ACTIVE, campaign untouched, meta_changes pending then submitServerApproval, build pending-approval', async () => {
    let changeAtSubmit: Data | undefined
    approve.mockImplementationOnce(async (_db: unknown, ...rest: unknown[]) => {
      changeAtSubmit = structuredClone(fake.docs.get(`meta_changes/${String((rest[0] as Data).subjectId)}`))
      return { id: 'appr-9', status: 'pending' }
    })
    await built()
    const result = await run({ action: 'publish', buildId: 'b1', confirm: true })
    expect(result).toMatchObject({ result: 'pending-approval', approvalId: 'appr-9' })
    expect(statusCalls()).toEqual(['POST /A1 ACTIVE', 'POST /S1 ACTIVE'])
    expect(changeAtSubmit).toMatchObject({ kind: 'publish', status: 'pending', objectId: 'C1', after: 'ACTIVE' })
    expect(approve).toHaveBeenCalledTimes(1)
    expect(buildDoc()).toMatchObject({ status: 'pending-approval', approvalId: 'appr-9' })
  })
  it('setting the ad ACTIVE fails: nothing to pause, no change doc, no approval', async () => {
    await built()
    net.fail = c => c.path === '/A1'
    await expect(run({ action: 'publish', buildId: 'b1', confirm: true })).rejects.toMatchObject({ code: 'unavailable' })
    expect(statusCalls()).toEqual(['POST /A1 ACTIVE'])
    expect([...fake.docs.keys()].some(k => k.startsWith('meta_changes/'))).toBe(false)
    expect(approve).not.toHaveBeenCalled()
    expect(buildDoc()).toMatchObject({ status: 'failed' })
  })
  it('setting the adset ACTIVE fails: the ad is paused again, no change doc, no approval', async () => {
    await built()
    net.fail = c => c.path === '/S1' && c.body?.status === 'ACTIVE'
    await expect(run({ action: 'publish', buildId: 'b1', confirm: true })).rejects.toMatchObject({ code: 'unavailable' })
    expect(statusCalls()).toEqual(['POST /A1 ACTIVE', 'POST /S1 ACTIVE', 'POST /A1 PAUSED'])
    expect([...fake.docs.keys()].some(k => k.startsWith('meta_changes/'))).toBe(false)
    expect(approve).not.toHaveBeenCalled()
  })
  it('submit fails: children paused newest first, change marked failed, build stays built, error rethrown', async () => {
    await built()
    approve.mockRejectedValueOnce(new Error('approvals down'))
    await expect(run({ action: 'publish', buildId: 'b1', confirm: true })).rejects.toThrow('approvals down')
    expect(statusCalls()).toEqual(['POST /A1 ACTIVE', 'POST /S1 ACTIVE', 'POST /S1 PAUSED', 'POST /A1 PAUSED'])
    expect(fake.docs.get('meta_changes/c2')).toMatchObject({ status: 'failed' })
    expect(buildDoc()).toMatchObject({ status: 'built' })
  })
  // BUG metaCreate.ts:219-220 (same race as above, approval path): two concurrent confirms both pass the 'built' read,
  // so two meta_changes docs and two approval requests are created for one campaign. Fix: transactional claim.
  it('two concurrent marketing confirms create one approval request', async () => {
    await built()
    await Promise.allSettled([run({ action: 'publish', buildId: 'b1', confirm: true }), run({ action: 'publish', buildId: 'b1', confirm: true })])
    expect(approve).toHaveBeenCalledTimes(1)
    expect([...fake.docs.keys()].filter(k => k.startsWith('meta_changes/'))).toHaveLength(1)
  })
})

describe('tokens', () => {
  it('no form of the token appears in audits, docs, results or errors across build, resume, discard and publish', async () => {
    const seen: unknown[] = []
    net.fail = c => c.path === '/act_1/adcreatives'
    seen.push((await errorOf(run({ action: 'build', ...good }))).message)
    net.fail = null
    seen.push(await run({ action: 'resume', buildId: 'b1' }))
    seen.push(await run({ action: 'uploadImage', base64: b64(PNG_HEAD, 16), name: 'x' }))
    net.fail = c => c.path === '/C1'
    seen.push((await errorOf(run({ action: 'publish', buildId: 'b1', confirm: true }, admin))).message)
    net.fail = c => c.method === 'DELETE'
    seen.push((await errorOf(run({ action: 'discard', buildId: 'b1' }))).message)
    leakFree(...seen)
  })
  it('a network error carrying the token is scrubbed in the stored error', async () => {
    vi.stubGlobal('fetch', async (input: string | URL | Request) => { throw new Error(`connect failed ${String(input)}`) })
    const error = await errorOf(run({ action: 'build', ...good }))
    expect(buildDoc()).toMatchObject({ status: 'failed', failedStep: 'campaign' })
    leakFree(error.message)
  })
})

describe('callers (onCall gate)', () => {
  const call = (data: Data) => (metaCreate as unknown as (request: { data: Data }) => Promise<unknown>)({ data })
  it.each([
    ['executive', { email: 'e@x.com', role: 'executive' }],
    ['empty role', { email: 'z@x.com', role: '' }],
    ['whitespace role', { email: 'z@x.com', role: '   ' }],
  ])('%s is permission-denied before any Meta call', async (_label, actor) => {
    settings({ permissions: { marketingRoles: ['marketing', '', '   '] } })
    caller.actor = actor
    await expect(call({ action: 'build', ...good })).rejects.toMatchObject({ code: 'permission-denied' })
    expect(calls).toEqual([])
  })
  it('a listed marketing role gets through', async () => {
    caller.actor = marketing
    await expect(call({ action: 'uploadImage', base64: b64(JPEG_HEAD, 16), name: 'x' })).resolves.toMatchObject({ hash: 'HASH9' })
  })
  // Behaviour: runMetaCreate itself has no role check; only the onCall wrapper gates the caller.
  it('runMetaCreate called directly does not gate by role', async () => {
    await expect(run({ action: 'uploadImage', base64: b64(JPEG_HEAD, 16), name: 'x' }, { email: 'e@x.com', role: 'executive' })).resolves.toMatchObject({ hash: 'HASH9' })
  })
})
