import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Data = Record<string, unknown>

const fake = vi.hoisted(() => {
  const docs = new Map<string, Data>()
  const audits: Data[] = []
  const state = { auditFails: false, actor: { email: 'e@x.com', role: 'executive', isAdmin: false, isHr: false } }
  const db = {
    doc: (path: string) => ({
      path,
      get: async () => ({ exists: docs.has(path), data: () => docs.get(path) }),
      create: async (data: Data) => { if (docs.has(path)) throw Object.assign(new Error('6 ALREADY_EXISTS'), { code: 6 }); docs.set(path, data) },
    }),
    collection: (name: string) => ({
      add: async (data: Data) => {
        if (state.auditFails) throw new Error('firestore down')
        if (name === 'meta_audit') audits.push(data)
      },
    }),
  }
  return { docs, audits, db, state }
})

const TOKEN = 'EAABsbCS1iHgBAKZC+tok/en=ZDZD'
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => 'SERVER_TIME' } }))
vi.mock('firebase-functions/params', () => ({ defineSecret: () => ({ value: () => TOKEN }) }))
vi.mock('firebase-functions/v2/https', () => ({
  onCall: (_options: unknown, handler: unknown) => handler,
  HttpsError: class extends Error { constructor(readonly code: string, message: string) { super(message) } },
}))
vi.mock('./hr/auth', () => ({ requireActor: async () => fake.state.actor }))
vi.mock('./crmApprovals', () => ({ submitServerApproval: vi.fn() }))
vi.mock('./metaChangeApply', () => ({ applyMetaChange: vi.fn() }))

import { metaCampaigns, previewSrc, runMetaCampaigns } from './metaCampaigns'

type Call = { method: string; path: string; token: string; query: Record<string, string>; body: Data | undefined }
const calls: Call[] = []
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const reply = { preview: {} as Data, copies: { copied_campaign_id: '99' } as Data, copyStatus: 'PAUSED', failWith: null as null | { status: number; body: unknown }, delayMs: 0 }
const marketing = { email: 'm@x.com', role: 'marketing', isAdmin: false, isHr: false }
const run = (data: Data) => runMetaCampaigns(fake.db as never, marketing as never, data, TOKEN, 'https://graph.test/v23.0')
const iframe = (src: string) => `<iframe src="${src}" width="320" height="480" scrolling="yes"></iframe>`
const consoleLines: string[] = []
const leaks = (...values: unknown[]) => {
  const text = JSON.stringify(values, (_key, value: unknown) => (value instanceof Error ? `${value.message} ${value.stack ?? ''}` : value)) + consoleLines.join('\n')
  return [TOKEN, encodeURIComponent(TOKEN)].filter(form => text.includes(form))
}
const FB = 'https://www.facebook.com/ads/api/preview_iframe.php?d=abc'

beforeEach(() => {
  fake.audits.length = 0
  fake.state.auditFails = false
  fake.docs.clear()
  calls.length = 0
  consoleLines.length = 0
  Object.assign(reply, { preview: {}, copies: { copied_campaign_id: '99' }, copyStatus: 'PAUSED', failWith: null, delayMs: 0 })
  for (const level of ['log', 'warn', 'error', 'info'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { consoleLines.push(args.map(a => (a instanceof Error ? `${a.message} ${a.stack ?? ''}` : String(a))).join(' ')) })
  }
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    const method = init?.method ?? 'GET'
    const path = url.pathname.replace('/v23.0', '')
    calls.push({ method, path, token: url.searchParams.get('access_token') ?? '', query: Object.fromEntries(url.searchParams), body: init?.body ? (JSON.parse(String(init.body)) as Data) : undefined })
    if (reply.delayMs) await new Promise(resolve => setTimeout(resolve, reply.delayMs))
    if (reply.failWith) return json(reply.failWith.status, reply.failWith.body)
    if (path.endsWith('/previews')) return json(200, reply.preview)
    if (path.endsWith('/copies')) return json(200, reply.copies)
    if (method === 'GET') return json(200, { id: path.slice(1), status: reply.copyStatus, effective_status: reply.copyStatus })
    return json(200, { success: true })
  })
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('previewSrc host and scheme checks (AC: https, facebook.com / fb.com or subdomain)', () => {
  it.each([
    ['evilfacebook.com', 'https://evilfacebook.com/x'],
    ['evilfb.com', 'https://evilfb.com/x'],
    ['facebook.com.evil.com', 'https://facebook.com.evil.com/x'],
    ['fb.com.evil.com', 'https://fb.com.evil.com/x'],
    ['userinfo trick', 'https://www.facebook.com@evil.com/'],
    ['userinfo with port', 'https://www.facebook.com:443@evil.com/'],
    ['backslash trick', 'https://evil.com\\@www.facebook.com/'],
    ['fragment trick', 'https://evil.com#.facebook.com'],
    ['percent-encoded dot', 'https://www.facebook.com%2Eevil.com/'],
    ['http', 'http://www.facebook.com/x'],
    ['ftp', 'ftp://www.facebook.com/x'],
    ['javascript', 'javascript:alert(1)'],
    ['javascript mixed case', 'JaVaScRiPt:alert(document.domain)//https://www.facebook.com'],
    ['data', 'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg=='],
    ['protocol-relative', '//www.facebook.com/ads/api/preview_iframe.php'],
    ['relative path', '/ads/api/preview_iframe.php'],
    ['trailing-dot host', 'https://www.facebook.com./x'],
    ['bare word', 'facebook.com'],
    ['IP address', 'https://157.240.1.35/x'],
  ])('%s gives null', (_label, src) => {
    expect(previewSrc(iframe(src))).toBeNull()
  })

  it.each([
    ['facebook.com apex', 'https://facebook.com/x', 'https://facebook.com/x'],
    ['fb.com apex', 'https://fb.com/x', 'https://fb.com/x'],
    ['deep subdomain', 'https://a.b.facebook.com/x', 'https://a.b.facebook.com/x'],
    ['uppercase host and scheme are normalised', 'HTTPS://WWW.FACEBOOK.COM/X?d=1', 'https://www.facebook.com/X?d=1'],
    ['an explicit port is kept (still a Facebook host)', 'https://www.facebook.com:8443/x', 'https://www.facebook.com:8443/x'],
    ['default port 443 is dropped', 'https://www.facebook.com:443/x', 'https://www.facebook.com/x'],
  ])('%s', (_label, src, expected) => {
    expect(previewSrc(iframe(src))).toBe(expected)
  })

  it.each([[undefined], [null], [42], [{ body: iframe(FB) }], [''], ['<iframe></iframe>'], ['<iframe src=""></iframe>'], ['<div src="https://www.facebook.com/x"></div>']])('non-iframe input %j gives null', html => {
    expect(previewSrc(html)).toBeNull()
  })
})

describe('previewSrc parsing of the HTML', () => {
  it('decodes &amp; and drops access_token', () => {
    expect(previewSrc(iframe(`${FB}&amp;t=1&amp;access_token=${encodeURIComponent(TOKEN)}&amp;z=2`))).toBe(`${FB}&t=1&z=2`)
  })
  it('drops access_token when it appears twice', () => {
    expect(previewSrc(iframe(`${FB}&amp;access_token=A&amp;x=1&amp;access_token=${encodeURIComponent(TOKEN)}`))).toBe(`${FB}&x=1`)
  })
  it('drops a percent-encoded access_token key too', () => {
    expect(previewSrc(iframe(`${FB}&amp;access%5Ftoken=SECRET`))).toBe(FB)
  })
  it('BUG: access_token in the fragment is not stripped', () => {
    const src = previewSrc(iframe(`${FB}#access_token=${encodeURIComponent(TOKEN)}`))
    expect(src ?? '').not.toContain('access_token')
  })
  it('BUG: a numeric entity &#38; before access_token turns it into a fragment that survives', () => {
    const src = previewSrc(iframe(`${FB}&#38;access_token=${encodeURIComponent(TOKEN)}`))
    expect(src ?? '').not.toContain('access_token')
  })
  it('two iframes, the first evil: null (the second is never used)', () => {
    expect(previewSrc(`${iframe('https://evil.com/x')}${iframe(FB)}`)).toBeNull()
  })
  it('two iframes, the first good: the first is returned', () => {
    expect(previewSrc(`${iframe(FB)}${iframe('https://evil.com/x')}`)).toBe(FB)
  })
  it('single-quoted src gives null (only double quotes are parsed)', () => {
    expect(previewSrc(`<iframe src='${FB}'></iframe>`)).toBeNull()
  })
  it('unquoted src gives null', () => {
    expect(previewSrc(`<iframe src=${FB} width=1></iframe>`)).toBeNull()
  })
  it('data-src is not mistaken for src', () => {
    expect(previewSrc(`<iframe data-src="${FB}" src="https://evil.com/"></iframe>`)).toBeNull()
    expect(previewSrc(`<iframe data-src="https://evil.com/" src="${FB}"></iframe>`)).toBe(FB)
  })
  it('uppercase tag, newline before src and extra attributes still parse', () => {
    expect(previewSrc(`<IFRAME\nSRC="${FB}" WIDTH="1"></IFRAME>`)).toBe(FB)
  })
  it('the value returned is always the value that passed the check (never another attribute)', () => {
    const tricky = `<iframe src="https://evil.com/" title=' src="${FB}"'></iframe>`
    const src = previewSrc(tricky)
    expect(src === null || new URL(src).hostname.endsWith('facebook.com')).toBe(true)
  })
  it('a src with an entity-encoded javascript scheme gives null', () => {
    expect(previewSrc(iframe('&#106;avascript:alert(1)'))).toBeNull()
  })
})

describe('preview action (AC: format list, GET previews, only {src})', () => {
  it.each([['MOBILE_FEED_STANDARD'], ['DESKTOP_FEED_STANDARD'], ['INSTAGRAM_STANDARD']])('format %s goes to GET {adId}/previews?ad_format=', async format => {
    reply.preview = { data: [{ body: iframe(FB) }] }
    expect(await run({ action: 'preview', adId: '44', format })).toEqual({ src: FB })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ method: 'GET', path: '/44/previews', query: { ad_format: format } })
  })
  it.each([['mobile_feed_standard'], ['RIGHT_COLUMN_STANDARD'], ['MOBILE_FEED_STANDARD,INSTAGRAM_STANDARD'], [''], [null], [['MOBILE_FEED_STANDARD']], ['MOBILE_FEED_STANDARD&access_token=x']])('format %j is rejected without calling Meta', async format => {
    await expect(run({ action: 'preview', adId: '44', format })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(calls).toEqual([])
  })
  it.each([
    ['letters', 'abc'], ['negative', '-44'], ['path traversal', '44/../55'], ['query', '44?fields=x'], ['decimal', '4.4'], ['31 digits', '1'.repeat(31)], ['41 digits', '1'.repeat(41)],
    ['number type', 44], ['empty', ''], ['missing', undefined],
  ])('adId %s is rejected without calling Meta', async (_label, adId) => {
    await expect(run({ action: 'preview', adId, format: 'MOBILE_FEED_STANDARD' })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(calls).toEqual([])
  })
  it('adId at the 30-digit boundary is accepted', async () => {
    const id = '7'.repeat(30)
    await run({ action: 'preview', adId: id, format: 'MOBILE_FEED_STANDARD' })
    expect(calls[0].path).toBe(`/${id}/previews`)
  })
  it('returns only {src}: the body HTML and other fields are never passed on', async () => {
    reply.preview = { data: [{ body: `${iframe(FB)}<script>x</script>`, extra: 1 }, { body: iframe('https://m.facebook.com/2') }], paging: {} }
    const result = await run({ action: 'preview', adId: '44', format: 'DESKTOP_FEED_STANDARD' })
    expect(result).toEqual({ src: FB })
    expect(Object.keys(result as Data)).toEqual(['src'])
  })
  it.each([[{}], [{ data: [] }], [{ data: [{}] }], [{ data: [{ body: 5 }] }], [{ data: 'x' }]])('an empty or odd reply %j gives {src: null}', async preview => {
    reply.preview = preview
    expect(await run({ action: 'preview', adId: '44', format: 'MOBILE_FEED_STANDARD' })).toEqual({ src: null })
  })
  it('the token in the iframe src does not reach the caller', async () => {
    reply.preview = { data: [{ body: iframe(`${FB}&amp;access_token=${encodeURIComponent(TOKEN)}`) }] }
    const result = await run({ action: 'preview', adId: '44', format: 'MOBILE_FEED_STANDARD' })
    expect(leaks(result)).toEqual([])
  })
  it('a Graph error is mapped and scrubbed; preview is a read so nothing is audited', async () => {
    reply.failWith = { status: 400, body: { error: { message: `bad ${TOKEN} ${encodeURIComponent(TOKEN)}`, code: 100 } } }
    const error = await run({ action: 'preview', adId: '44', format: 'MOBILE_FEED_STANDARD' }).catch(e => e as Error)
    expect(error).toMatchObject({ code: 'unavailable' })
    expect(leaks(error)).toEqual([])
    expect(fake.audits).toEqual([])
  })
  it('a #200 permission error becomes permission-denied', async () => {
    reply.failWith = { status: 403, body: { error: { message: '(#200) no', code: 200 } } }
    await expect(run({ action: 'preview', adId: '44', format: 'MOBILE_FEED_STANDARD' })).rejects.toMatchObject({ code: 'permission-denied' })
  })
})

describe('duplicate confirm (AC: needsConfirm with the exact text)', () => {
  it.each([['true'], [1], ['yes'], [{}], [[true]], [null], [false]])('confirm %j only explains: no call, no audit', async confirm => {
    expect(await run({ action: 'duplicate', campaignId: '11', confirm })).toEqual({ needsConfirm: true, money: 'Creates a paused copy. No spend until published.' })
    expect(calls).toEqual([])
    expect(fake.audits).toEqual([])
  })
  it.each([
    ['letters', 'abc'], ['path', '11/copies'], ['traversal', '11/../act_1'], ['act_ prefix', 'act_11'], ['31 digits', '1'.repeat(31)], ['41 digits', '1'.repeat(41)], ['number type', 11], ['missing', undefined],
  ])('campaignId %s is rejected even with confirm, and before the confirm prompt', async (_label, campaignId) => {
    await expect(run({ action: 'duplicate', campaignId, confirm: true })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(run({ action: 'duplicate', campaignId })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(calls).toEqual([])
    expect(fake.audits).toEqual([])
  })
  it('campaignId at the 30-digit boundary is accepted', async () => {
    const id = '3'.repeat(30)
    await run({ action: 'duplicate', campaignId: id, confirm: true })
    expect(calls[0]).toMatchObject({ method: 'POST', path: `/${id}/copies` })
  })
})

describe('duplicate write (AC: POST copies deep and PAUSED, audit, no retry, new id)', () => {
  it('the body is exactly deep_copy true and status_option PAUSED; extra request fields are not forwarded', async () => {
    await run({ action: 'duplicate', campaignId: '11', confirm: true, status_option: 'ACTIVE', deep_copy: false, rename_options: { x: 1 } })
    expect(calls.filter(c => c.method === 'POST')).toHaveLength(1)
    expect(calls[0].body).toEqual({ deep_copy: true, status_option: 'PAUSED' })
  })
  it('a retryable 500 is still not retried, and is audited', async () => {
    reply.failWith = { status: 500, body: { error: { message: 'Service temporarily unavailable', code: 2 } } }
    await expect(run({ action: 'duplicate', campaignId: '11', confirm: true })).rejects.toMatchObject({ code: 'unavailable' })
    expect(calls).toHaveLength(1)
    expect(fake.audits).toEqual([expect.objectContaining({ action: 'duplicate', level: 'campaign', objectId: '11', result: 'error' })])
  })
  it('copied_campaign_id wins over ad_object_ids', async () => {
    reply.copies = { copied_campaign_id: '99', ad_object_ids: [{ ad_object_type: 'campaign', copied_id: '77' }] }
    expect(await run({ action: 'duplicate', campaignId: '11', confirm: true })).toEqual({ campaignId: '99' })
  })
  it('ad_object_ids: only the campaign entry is used, not an adset or ad', async () => {
    reply.copies = { ad_object_ids: [{ ad_object_type: 'ad', copied_id: '1' }, { ad_object_type: 'adset', copied_id: '2' }, { ad_object_type: 'campaign', copied_id: '3' }] }
    expect(await run({ action: 'duplicate', campaignId: '11', confirm: true })).toEqual({ campaignId: '3' })
  })
  it('BUG: a copies reply with neither copied_campaign_id nor ad_object_ids is audited "ok" with an empty id', async () => {
    reply.copies = { success: true }
    const result = await run({ action: 'duplicate', campaignId: '11', confirm: true }).catch(e => e as Error)
    expect(fake.audits[0]?.result).not.toBe('ok')
    expect(result).not.toEqual({ campaignId: '' })
  })
  it('BUG: a copy that comes back ACTIVE is neither flagged nor paused', async () => {
    reply.copies = { copied_campaign_id: '99' }
    reply.copyStatus = 'ACTIVE'
    const result = (await run({ action: 'duplicate', campaignId: '11', confirm: true })) as Data
    const checkedOrPaused = calls.some(c => c.path === '/99')
    const flagged = Object.keys(result).some(key => key !== 'campaignId')
    expect(checkedOrPaused || flagged).toBe(true)
  })
  it('an ACTIVE copy is read back, paused, and flagged', async () => {
    reply.copyStatus = 'ACTIVE'
    expect(await run({ action: 'duplicate', campaignId: '11', confirm: true })).toEqual({ campaignId: '99', warning: 'The copy came back active and was paused.' })
    expect(calls.map(c => `${c.method} ${c.path}`)).toEqual(['POST /11/copies', 'GET /99', 'POST /99'])
    expect(calls[2].body).toEqual({ status: 'PAUSED' })
  })
  it('two concurrent confirms make one copy; the second is refused', async () => {
    reply.delayMs = 20
    const results = await Promise.allSettled([run({ action: 'duplicate', campaignId: '11', confirm: true }), run({ action: 'duplicate', campaignId: '11', confirm: true })])
    expect(results.map(r => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(calls.filter(c => c.method === 'POST' && c.path === '/11/copies')).toHaveLength(1)
  })
  it('if the success audit cannot be written, the copy is still reported', async () => {
    fake.state.auditFails = true
    expect(await run({ action: 'duplicate', campaignId: '11', confirm: true })).toEqual({ campaignId: '99' })
    expect(consoleLines.join(' ')).toContain('audit write failed')
    expect(leaks(consoleLines)).toEqual([])
  })
  it('Meta echoing the token is scrubbed from the error, the audit and console', async () => {
    reply.failWith = { status: 400, body: { error: { message: `bad ${TOKEN} ${encodeURIComponent(TOKEN)} access_token=${encodeURIComponent(TOKEN)}`, code: 100, error_user_msg: TOKEN } } }
    const error = await run({ action: 'duplicate', campaignId: '11', confirm: true }).catch(e => e as Error)
    expect(error).toMatchObject({ code: 'unavailable' })
    expect(leaks(error, fake.audits)).toEqual([])
  })
  it('a success reply carrying the token does not leak it into the result or audit', async () => {
    reply.copies = { copied_campaign_id: '99', access_token: TOKEN }
    const result = await run({ action: 'duplicate', campaignId: '11', confirm: true })
    expect(leaks(result, fake.audits)).toEqual([])
  })
})

describe('metaCampaigns callers', () => {
  const call = (role: string, data: Data, permissions?: unknown) => {
    fake.state.actor = { email: 'u@x.com', role, isAdmin: false, isHr: false }
    if (permissions !== undefined) fake.docs.set('shared_documents/crm_settings', { doc: { permissions } })
    return (metaCampaigns as unknown as (request: Data) => Promise<unknown>)({ data, auth: {} })
  }
  const actions: Data[] = [
    { action: 'preview', adId: '44', format: 'MOBILE_FEED_STANDARD' },
    { action: 'duplicate', campaignId: '11', confirm: true },
    { action: 'duplicate', campaignId: '11' },
  ]
  it.each([
    ['executive', { marketingRoles: ['marketing'] }],
    ['executive', undefined],
    ['', { marketingRoles: [''] }],
    ['', undefined],
    ['  ', { marketingRoles: ['  '] }],
  ])('role %j is denied for preview and duplicate before any Meta call', async (role, permissions) => {
    for (const data of actions) await expect(call(role, data, permissions)).rejects.toMatchObject({ code: 'permission-denied' })
    expect(calls).toEqual([])
    expect(fake.audits).toEqual([])
  })
  it('marketing on the list is allowed', async () => {
    expect(await call('marketing', { action: 'duplicate', campaignId: '11', confirm: true }, { marketingRoles: ['marketing'] })).toEqual({ campaignId: '99' })
  })
})
