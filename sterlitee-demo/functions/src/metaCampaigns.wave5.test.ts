import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Data = Record<string, unknown>

const fake = vi.hoisted(() => {
  const docs = new Map<string, Data>()
  const audits: Data[] = []
  const db = {
    doc: (path: string) => ({
      path,
      get: async () => ({ exists: docs.has(path), data: () => docs.get(path) }),
      create: async (data: Data) => { if (docs.has(path)) throw Object.assign(new Error('6 ALREADY_EXISTS'), { code: 6 }); docs.set(path, data) },
    }),
    collection: (name: string) => ({ add: async (data: Data) => { if (name === 'meta_audit') audits.push(data) } }),
  }
  return { docs, audits, db }
})

const TOKEN = 'sys-token-SECRET-123'
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => 'SERVER_TIME' } }))
vi.mock('firebase-functions/params', () => ({ defineSecret: () => ({ value: () => TOKEN }) }))
vi.mock('firebase-functions/v2/https', () => ({
  onCall: (_options: unknown, handler: unknown) => handler,
  HttpsError: class extends Error { constructor(readonly code: string, message: string) { super(message) } },
}))
vi.mock('./hr/auth', () => ({ requireActor: async () => ({}) }))
vi.mock('./crmApprovals', () => ({ submitServerApproval: vi.fn() }))
vi.mock('./metaChangeApply', () => ({ applyMetaChange: vi.fn() }))

import { previewSrc, runMetaCampaigns } from './metaCampaigns'

const calls: Array<{ method: string; path: string; query: Record<string, string>; body: Data | undefined }> = []
const reply = { preview: {} as Data, copies: {} as Data, fail: false }
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const marketing = { email: 'm@x.com', role: 'marketing', isAdmin: false, isHr: false }
const run = (data: Data) => runMetaCampaigns(fake.db as never, marketing as never, data, TOKEN, 'https://graph.test/v23.0')
const html = (src: string) => `<iframe src="${src}" width="320" height="480"></iframe>`

beforeEach(() => {
  fake.audits.length = 0
  fake.docs.clear()
  calls.length = 0
  reply.fail = false
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    calls.push({ method: init?.method ?? 'GET', path: url.pathname.replace('/v23.0', ''), query: Object.fromEntries(url.searchParams), body: init?.body ? (JSON.parse(String(init.body)) as Data) : undefined })
    if (reply.fail) return json(400, { error: { message: `bad ${TOKEN}`, code: 100 } })
    if ((init?.method ?? 'GET') === 'GET' && !url.pathname.endsWith('/previews')) return json(200, { status: 'PAUSED' })
    return url.pathname.endsWith('/previews') ? json(200, reply.preview) : json(200, reply.copies)
  })
})
afterEach(() => { vi.unstubAllGlobals() })

describe('preview', () => {
  it('returns only the iframe src, without the access token', async () => {
    reply.preview = { data: [{ body: html('https://www.facebook.com/ads/api/preview_iframe.php?d=abc&amp;t=1&amp;access_token=SECRET') }] }
    expect(await run({ action: 'preview', adId: '44', format: 'MOBILE_FEED_STANDARD' })).toEqual({ src: 'https://www.facebook.com/ads/api/preview_iframe.php?d=abc&t=1' })
    expect(calls[0]).toMatchObject({ method: 'GET', path: '/44/previews', query: { ad_format: 'MOBILE_FEED_STANDARD' } })
  })
  it.each([
    ['http://www.facebook.com/x'],
    ['https://evil.com/?u=facebook.com'],
    ['https://facebook.com.evil.com/x'],
    ['https://notfacebook.com/x'],
    ['javascript:alert(1)'],
  ])('refuses %s', async src => {
    reply.preview = { data: [{ body: html(src) }] }
    expect(await run({ action: 'preview', adId: '44', format: 'INSTAGRAM_STANDARD' })).toEqual({ src: null })
  })
  it('accepts fb.com subdomains and handles a missing body', () => {
    expect(previewSrc(html('https://m.fb.com/p'))).toBe('https://m.fb.com/p')
    expect(previewSrc(undefined)).toBeNull()
    expect(previewSrc('<div>no frame</div>')).toBeNull()
  })
  it.each([[{ adId: 'x', format: 'MOBILE_FEED_STANDARD' }], [{ adId: '44', format: 'TV' }], [{ adId: '44' }]])('rejects %j without calling Meta', async data => {
    await expect(run({ action: 'preview', ...data })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(calls).toEqual([])
  })
})

describe('duplicate', () => {
  it('without confirm it only explains', async () => {
    expect(await run({ action: 'duplicate', campaignId: '11' })).toEqual({ needsConfirm: true, money: 'Creates a paused copy. No spend until published.' })
    expect(calls).toEqual([])
    expect(fake.audits).toEqual([])
  })
  it('copies deep and paused, audits, returns the new id', async () => {
    reply.copies = { copied_campaign_id: '99' }
    expect(await run({ action: 'duplicate', campaignId: '11', confirm: true })).toEqual({ campaignId: '99' })
    expect(calls).toHaveLength(2)
    expect(calls[0]).toMatchObject({ method: 'POST', path: '/11/copies', body: { deep_copy: true, status_option: 'PAUSED' } })
    expect(fake.audits[0]).toMatchObject({ action: 'duplicate', objectId: '11', after: '99', result: 'ok' })
  })
  it('reads the id from ad_object_ids too', async () => {
    reply.copies = { ad_object_ids: [{ ad_object_type: 'campaign', copied_id: '77' }] }
    expect(await run({ action: 'duplicate', campaignId: '11', confirm: true })).toEqual({ campaignId: '77' })
  })
  it('a failure is audited, not retried, and does not leak the token', async () => {
    reply.fail = true
    const error = await run({ action: 'duplicate', campaignId: '11', confirm: true }).catch(e => e as Error)
    expect(error).toMatchObject({ code: 'unavailable' })
    expect(calls).toHaveLength(1)
    expect(fake.audits[0]).toMatchObject({ result: 'error' })
    expect(JSON.stringify([fake.audits, (error as Error).message])).not.toContain(TOKEN)
  })
  it('a second confirm in the same minute is refused', async () => {
    reply.copies = { copied_campaign_id: '99' }
    await run({ action: 'duplicate', campaignId: '11', confirm: true })
    await expect(run({ action: 'duplicate', campaignId: '11', confirm: true })).rejects.toMatchObject({ code: 'failed-precondition', message: 'A copy is already being made.' })
  })
  it('needs a numeric campaign id', async () => {
    await expect(run({ action: 'duplicate', campaignId: 'abc', confirm: true })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})
