import { afterEach, describe, expect, it, vi } from 'vitest'
import { HttpsError } from 'firebase-functions/v2/https'
import { buildSubmitPayload, runWaTemplates, uploadHeaderHandle } from './waTemplates'
import { makeDb } from './waFakeDb.testutil'

// Edge cases for B2 (media/location headers, resumable upload, §1 button rule), written from the plan's AC only.
type Data = Record<string, unknown>
const BASE = 'https://graph.test/v23.0'
const TOKEN = 'tok_SECRET_123'
const MB = 1024 * 1024
const base = { id: 'tpl1', name: 'visit', channel: 'whatsapp', body: 'Dear {{first_name}}, welcome to Regal Park', api: { name: 'visit', language: 'en', category: 'Utility' } }
const QR = (label: string) => ({ type: 'quick_reply', label, value: '' })
const URL_ = (label = 'Site') => ({ type: 'url', label, value: 'https://x.io' })
const PHONE = (label = 'Call') => ({ type: 'phone', label, value: '+919876543210' })
const message = (fn: () => unknown) => {
  try {
    fn()
  } catch (error) {
    return (error as HttpsError).message
  }
  return ''
}
const buttonsOf = (buttons: unknown[]) => buildSubmitPayload({ ...base, buttons }).components.at(-1) as { type: string; buttons: Data[] }

afterEach(() => vi.unstubAllGlobals())

describe('button rule boundaries (≤3 QR, ≤2 URL, ≤1 phone, ≤10 total, QR contiguous)', () => {
  it.each([
    ['exactly 3 quick replies', [QR('a'), QR('b'), QR('c')]],
    ['exactly 2 url', [URL_('a'), URL_('b')]],
    ['exactly 1 phone', [PHONE()]],
    ['all maxima together: QR block first', [QR('a'), QR('b'), QR('c'), URL_('u1'), URL_('u2'), PHONE()]],
    ['all maxima together: QR block last', [URL_('u1'), PHONE(), URL_('u2'), QR('a'), QR('b'), QR('c')]],
    ['a single quick reply in the middle is contiguous', [URL_(), QR('a'), PHONE()]],
    ['QR block between other buttons', [URL_('u1'), QR('a'), QR('b'), URL_('u2')]],
  ])('allows %s', (_label, buttons) => {
    expect(buttonsOf(buttons)).toMatchObject({ type: 'BUTTONS' })
    expect(buttonsOf(buttons).buttons).toHaveLength(buttons.length)
  })
  it.each([
    ['4 quick replies', [QR('a'), QR('b'), QR('c'), QR('d')]],
    ['3 url', [URL_('a'), URL_('b'), URL_('c')]],
    ['2 phone', [PHONE('a'), PHONE('b')]],
    ['4 QR plus others', [QR('a'), QR('b'), QR('c'), QR('d'), URL_()]],
  ])('rejects %s (one over a limit)', (_label, buttons) => {
    expect(message(() => buttonsOf(buttons))).toMatch(/at most 3 quick replies, 2 URL buttons and 1 phone button/)
  })
  it.each([
    ['QR, URL, QR', [QR('a'), URL_(), QR('b')]],
    ['QR, QR, phone, QR', [QR('a'), QR('b'), PHONE(), QR('c')]],
    ['QR, URL, URL, QR', [QR('a'), URL_('u1'), URL_('u2'), QR('b')]],
  ])('rejects non-contiguous quick replies: %s', (_label, buttons) => {
    expect(message(() => buttonsOf(buttons))).toMatch(/next to each other/)
  })
  it('an unknown button type counts as a quick reply (so it is bound by the QR limits)', () => {
    expect(message(() => buttonsOf([QR('a'), QR('b'), QR('c'), { type: 'copy_code', label: 'x', value: '' }]))).toMatch(/at most 3/)
  })
  it('empty and non-array buttons add no BUTTONS component', () => {
    expect(buildSubmitPayload({ ...base, buttons: [] }).components.some(component => component.type === 'BUTTONS')).toBe(false)
    expect(buildSubmitPayload({ ...base, buttons: 'x' }).components.some(component => component.type === 'BUTTONS')).toBe(false)
  })
  it.each([['25 characters', 'x'.repeat(25), true], ['26 characters', 'x'.repeat(26), false], ['empty', '', false]])('label of %s', (_label, label, ok) => {
    expect(message(() => buttonsOf([QR(label)])) === '').toBe(ok)
  })
})

describe('header serialisation', () => {
  it('a media header without a handle is rejected, never sent without example', () => {
    expect(message(() => buildSubmitPayload({ ...base, header: { type: 'image', mediaUrl: 'https://x.io/a.png' } }))).toMatch(/need a media file/)
    expect(message(() => buildSubmitPayload({ ...base, header: { type: 'document', mediaUrl: 'https://x.io/a.pdf' } }))).toMatch(/need a media file/)
  })
  it('the old "upload in WhatsApp Manager" message is gone (video header)', () => {
    const text = message(() => buildSubmitPayload({ ...base, header: { type: 'video', mediaUrl: 'https://x.io/a.mp4' } }))
    expect(text).toMatch(/not supported/)
    expect(text).not.toMatch(/WhatsApp Manager/)
  })
  it('a location header ignores a stray handle and mediaUrl', () => {
    expect(buildSubmitPayload({ ...base, header: { type: 'location', mediaUrl: 'https://x.io/a.png' } }, 'H').components[0]).toEqual({ type: 'HEADER', format: 'LOCATION' })
  })
})

// Content fetch is injected; graph() (the upload session) uses the global fetch.
const stubGraph = (sessionId: unknown = 'upload:ABC') => {
  const graphCalls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
    graphCalls.push(String(input))
    return new Response(JSON.stringify({ id: sessionId }))
  }))
  return graphCalls
}
type Over = { body?: ConstructorParameters<typeof Response>[0]; headers?: Record<string, string>; status?: number; throwOnDownload?: unknown }
const content = (over: Over = {}) => {
  const calls: { url: string; init?: RequestInit }[] = []
  const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, init })
    if (url.startsWith(BASE)) return new Response(JSON.stringify({ h: 'HANDLE-1' }))
    if (over.throwOnDownload) throw over.throwOnDownload
    return new Response(over.body === undefined ? new Uint8Array(10).fill(1) : over.body, { status: over.status ?? 200, headers: over.headers ?? { 'content-type': 'application/pdf' } })
  }) as unknown as typeof fetch
  return { calls, fetchImpl }
}
const upload = (kind: 'image' | 'document', link: string, fetchImpl: typeof fetch, appId = '987') => uploadHeaderHandle(kind, link, appId, TOKEN, BASE, fetchImpl)

describe('uploadHeaderHandle: SSRF guards (refused before any fetch)', () => {
  it.each([
    ['http', 'http://cdn.x.io/a.pdf'],
    ['localhost', 'https://localhost/a.pdf'],
    ['LOCALHOST upper case', 'https://LOCALHOST/a.pdf'],
    ['ipv4 loopback', 'https://127.0.0.1/a.pdf'],
    ['metadata ip', 'https://169.254.169.254/a.pdf'],
    ['0.0.0.0', 'https://0.0.0.0/a.pdf'],
    ['decimal ip', 'https://2130706433/a.pdf'],
    ['hex ip', 'https://0x7f000001/a.pdf'],
    ['short-form ip', 'https://127.1/a.pdf'],
    ['ipv6 loopback', 'https://[::1]/a.pdf'],
    ['ipv4-mapped ipv6', 'https://[::ffff:127.0.0.1]/a.pdf'],
    ['userinfo then localhost', 'https://cdn.x.io@localhost/a.pdf'],
    ['userinfo then ip', 'https://user:pass@10.0.0.1/a.pdf'],
    ['ftp', 'ftp://cdn.x.io/a.pdf'],
    ['data url', 'data:application/pdf;base64,AAAA'],
    ['javascript', 'javascript:alert(1)'],
    ['empty', ''],
  ])('%s', async (_label, link) => {
    const { fetchImpl } = content()
    await expect(upload('document', link, fetchImpl)).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })
  it('a userinfo that only looks like the host goes to the real host (cdn.x.io), so it is allowed', async () => {
    stubGraph()
    const { calls, fetchImpl } = content()
    await upload('document', 'https://localhost@cdn.x.io/a.pdf', fetchImpl)
    expect(new URL(calls[0].url).hostname).toBe('cdn.x.io')
  })
  // BUG: functions/src/waTemplates.ts:161 compares hostname === 'localhost' exactly. 'localhost.' (trailing-dot FQDN) and any
  // '*.localhost' name resolve to loopback on most resolvers and pass the guard. Fix: normalise and test
  // `const host = url.hostname.replace(/\.$/, ''); host === 'localhost' || host.endsWith('.localhost')`.
  it.each([
    ['trailing-dot localhost', 'https://localhost./a.pdf'],
    ['subdomain of localhost', 'https://api.localhost/a.pdf'],
  ])('refuses %s', async (_label, link) => {
    stubGraph()
    const { fetchImpl } = content()
    await expect(upload('document', link, fetchImpl)).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })
  it('the download refuses redirects', async () => {
    stubGraph()
    const { calls, fetchImpl } = content()
    await upload('document', 'https://cdn.x.io/a.pdf', fetchImpl)
    expect(calls[0].init).toMatchObject({ redirect: 'error' })
  })
  it('a redirect (fetch throws TypeError under redirect:error) is a failed-precondition download error', async () => {
    const { fetchImpl } = content({ throwOnDownload: new TypeError('fetch failed: unexpected redirect') })
    await expect(upload('document', 'https://cdn.x.io/a.pdf', fetchImpl)).rejects.toMatchObject({ code: 'failed-precondition', message: expect.stringMatching(/Could not download/) })
  })
  it('a 3xx returned as a response (manual handling by a custom fetch) is refused as not ok', async () => {
    const { fetchImpl } = content({ status: 302, headers: { location: 'https://127.0.0.1/' }, body: null })
    await expect(upload('document', 'https://cdn.x.io/a.pdf', fetchImpl)).rejects.toThrow(/HTTP 302/)
  })
})

describe('uploadHeaderHandle: size, length and type', () => {
  it.each([
    ['image exactly 5 MB', 'image', 5 * MB, 'image/png', true],
    ['image 5 MB + 1', 'image', 5 * MB + 1, 'image/png', false],
    ['image 1 byte', 'image', 1, 'image/jpeg', true],
  ] as const)('%s', async (_label, kind, size, type, ok) => {
    stubGraph()
    const { fetchImpl } = content({ body: new Uint8Array(size), headers: { 'content-type': type } })
    const result = upload(kind, 'https://cdn.x.io/a.png', fetchImpl)
    if (ok) await expect(result).resolves.toBe('HANDLE-1')
    else await expect(result).rejects.toThrow(/over 5 MB/)
  })
  it.each([
    ['exactly 100 MB is allowed by the header check', String(100 * MB), true],
    ['100 MB + 1 is refused before the body is read', String(100 * MB + 1), false],
  ])('document content-length %s', async (_label, length, ok) => {
    stubGraph()
    const arrayBuffer = vi.fn(async () => new Uint8Array(10).fill(1).buffer)
    const fetchImpl = vi.fn(async (input: string | URL | Request) => (String(input).startsWith(BASE)
      ? new Response(JSON.stringify({ h: 'H' }))
      : { ok: true, status: 200, headers: new Headers({ 'content-type': 'application/pdf', 'content-length': length }), arrayBuffer })) as unknown as typeof fetch
    const result = upload('document', 'https://cdn.x.io/a.pdf', fetchImpl)
    if (ok) {
      await expect(result).resolves.toBe('H')
    } else {
      await expect(result).rejects.toThrow(/over 100 MB/)
      expect(arrayBuffer).not.toHaveBeenCalled()
    }
  })
  it('a missing content-length with an oversize body is still refused by the byte count', async () => {
    const { fetchImpl } = content({ body: new Uint8Array(5 * MB + 1), headers: { 'content-type': 'image/png' } })
    await expect(upload('image', 'https://cdn.x.io/a.png', fetchImpl)).rejects.toThrow(/over 5 MB/)
  })
  it('a lying (small) content-length with an oversize body is refused by the byte count', async () => {
    const { fetchImpl } = content({ body: new Uint8Array(5 * MB + 1), headers: { 'content-type': 'image/png', 'content-length': '10' } })
    await expect(upload('image', 'https://cdn.x.io/a.png', fetchImpl)).rejects.toThrow(/over 5 MB/)
  })
  it('a garbage content-length does not block a small file, and file_length is the real byte count', async () => {
    const graphCalls = stubGraph()
    const { fetchImpl } = content({ body: new Uint8Array(7).fill(1), headers: { 'content-type': 'application/pdf', 'content-length': 'abc' } })
    await expect(upload('document', 'https://cdn.x.io/a.pdf', fetchImpl)).resolves.toBe('HANDLE-1')
    expect(new URL(graphCalls[0]).searchParams.get('file_length')).toBe('7')
  })
  it('an empty body is refused', async () => {
    const { fetchImpl } = content({ body: new Uint8Array(0) })
    await expect(upload('document', 'https://cdn.x.io/a.pdf', fetchImpl)).rejects.toThrow(/empty/)
  })
  it.each([
    ['content-type with charset and upper case', { 'content-type': 'Application/PDF; charset=binary' }, 'https://cdn.x.io/file', 'application/pdf'],
    ['no content-type falls back to the extension', {}, 'https://cdn.x.io/a.PDF', 'application/pdf'],
    ['octet-stream with .jpeg', { 'content-type': 'application/octet-stream' }, 'https://cdn.x.io/a.jpeg', 'image/jpeg'],
  ])('%s', async (_label, headers, link, fileType) => {
    const graphCalls = stubGraph()
    const kind = fileType === 'application/pdf' ? 'document' : 'image'
    const { fetchImpl } = content({ headers })
    await upload(kind, link, fetchImpl)
    expect(new URL(graphCalls[0]).searchParams.get('file_type')).toBe(fileType)
  })
  it.each([
    ['image with a .pdf extension and no type', 'image', {}, 'https://cdn.x.io/a.pdf'],
    ['document with a .png extension and no type', 'document', {}, 'https://cdn.x.io/a.png'],
    ['document with no type and no extension', 'document', {}, 'https://cdn.x.io/file'],
  ] as const)('refuses %s', async (_label, kind, headers, link) => {
    const { fetchImpl } = content({ headers: headers as Record<string, string> })
    await expect(upload(kind, link, fetchImpl)).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  // BUG: functions/src/waTemplates.ts:171 falls back to the URL extension for ANY content-type outside the allowed list, so a server
  // that explicitly says image/png or text/html (a 200 login/error page) is relabelled from the extension and uploaded to Meta under a
  // false file_type. Fix: only use the extension when the type is missing or generic:
  // `if (!type || type === 'application/octet-stream' || type === 'binary/octet-stream') type = TYPE_BY_EXTENSION[...] ?? type`.
  it.each([
    ['document served as image/png with a .pdf name', 'document', 'image/png', 'https://cdn.x.io/a.pdf'],
    ['document served as text/html with a .pdf name', 'document', 'text/html; charset=utf-8', 'https://cdn.x.io/a.pdf'],
    ['image served as text/html with a .png name', 'image', 'text/html', 'https://cdn.x.io/a.png'],
  ] as const)('refuses %s (declared type beats the extension)', async (_label, kind, type, link) => {
    stubGraph()
    const { fetchImpl } = content({ headers: { 'content-type': type } })
    await expect(upload(kind, link, fetchImpl)).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('the extension in the query string is not used', async () => {
    const { fetchImpl } = content({ headers: {} })
    await expect(upload('document', 'https://cdn.x.io/file?name=a.pdf', fetchImpl)).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})

describe('uploadHeaderHandle: file_name and session', () => {
  it('file_name is the decoded last path segment, capped at 100 characters', async () => {
    const graphCalls = stubGraph()
    const long = `${'a'.repeat(150)}.pdf`
    await upload('document', `https://cdn.x.io/x/${long}`, content().fetchImpl)
    expect(new URL(graphCalls[0]).searchParams.get('file_name')).toBe(long.slice(0, 100))
    await upload('document', 'https://cdn.x.io/x/My%20Brochure.pdf', content().fetchImpl)
    expect(new URL(graphCalls[1]).searchParams.get('file_name')).toBe('My Brochure.pdf')
  })
  it('a URL ending in / uses the kind as file_name', async () => {
    const graphCalls = stubGraph()
    await upload('document', 'https://cdn.x.io/files/', content().fetchImpl)
    expect(new URL(graphCalls[0]).searchParams.get('file_name')).toBe('document')
  })
  // BUG: functions/src/waTemplates.ts:179 decodes the pathname outside any try. A literal '%' that is not an escape
  // (e.g. ".../50%-off.pdf") throws a plain URIError, which onCall reports as 'internal' instead of a clear error.
  // Fix: `let fileName; try { fileName = decodeURIComponent(seg) } catch { fileName = seg }`.
  it('a malformed percent escape in the file name gives an HttpsError, not a URIError', async () => {
    stubGraph()
    const error = await upload('document', 'https://cdn.x.io/50%-off.pdf', content().fetchImpl).then(() => null, e => e)
    expect(error === null || error instanceof HttpsError).toBe(true)
  })
  it.each([['empty id', ''], ['non-string id', 42]])('a session with %s is failed-precondition', async (_label, id) => {
    stubGraph(id)
    await expect(upload('document', 'https://cdn.x.io/a.pdf', content().fetchImpl)).rejects.toThrow(/did not start/)
  })
  it('the upload POST goes to base/uploadId and the token is only in the Authorization header', async () => {
    stubGraph('upload:XYZ?sig=1')
    const { calls, fetchImpl } = content()
    await upload('document', 'https://cdn.x.io/a.pdf', fetchImpl)
    expect(calls[0].url).not.toContain(TOKEN)
    expect(JSON.stringify(calls[0].init ?? {})).not.toContain(TOKEN)
    expect(calls[1].url).toBe(`${BASE}/upload:XYZ?sig=1`)
    expect(calls[1].url).not.toContain(TOKEN)
  })
  it('the content download never carries the token', async () => {
    stubGraph()
    const { calls, fetchImpl } = content()
    await upload('document', 'https://cdn.x.io/a.pdf', fetchImpl)
    expect(JSON.stringify(calls[0])).not.toContain(TOKEN)
  })
})

describe('uploadHeaderHandle: the token never appears in errors', () => {
  const noToken = async (promise: Promise<unknown>) => {
    const error = (await promise.then(() => null, e => e)) as Error | null
    expect(error).not.toBeNull()
    expect(`${error?.message} ${JSON.stringify(error)} ${String((error as { details?: unknown })?.details ?? '')}`).not.toContain(TOKEN)
  }
  it('download throws an error that contains the token', async () => {
    await noToken(upload('document', 'https://cdn.x.io/a.pdf', content({ throwOnDownload: new Error(`fail ${TOKEN}`) }).fetchImpl))
  })
  it('the upload POST throws an error that contains the token', async () => {
    stubGraph()
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      if (String(input).startsWith(BASE)) throw new Error(`socket OAuth ${TOKEN}`)
      return new Response(new Uint8Array(4).fill(1), { headers: { 'content-type': 'application/pdf' } })
    }) as unknown as typeof fetch
    const error = await upload('document', 'https://cdn.x.io/a.pdf', fetchImpl).then(() => null, e => e as HttpsError)
    expect(error).toMatchObject({ code: 'unavailable' })
    expect(error?.message).not.toContain(TOKEN)
  })
  it('the upload POST answers an error body that echoes the token', async () => {
    stubGraph()
    const fetchImpl = vi.fn(async (input: string | URL | Request) => (String(input).startsWith(BASE)
      ? new Response(JSON.stringify({ error: { message: `bad token ${TOKEN}` } }), { status: 401 })
      : new Response(new Uint8Array(4).fill(1), { headers: { 'content-type': 'application/pdf' } }))) as unknown as typeof fetch
    await noToken(upload('document', 'https://cdn.x.io/a.pdf', fetchImpl))
  })
  it('the session call (graph) fails with a message that echoes the token', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { message: `Invalid OAuth access token ${TOKEN}`, code: 190 } }), { status: 401 })))
    await noToken(upload('document', 'https://cdn.x.io/a.pdf', content().fetchImpl))
  })
})

describe('runWaTemplates submit with media', () => {
  const setup = (whatsapp: Data, header: Data, extra: Data = {}) => {
    const docs = new Map<string, Data>()
    docs.set('shared_documents/crm_settings', { doc: { whatsapp } })
    docs.set('shared_documents/templates', { doc: { templates: [{ ...base, header, body: 'Dear {{first_name}}, here is the brochure for you', ...extra }] } })
    return { docs, db: makeDb(docs).db }
  }
  it.each([['empty string', ''], ['letters only (sanitised to empty)', 'abc'], ['missing', undefined]])('App ID %s gives failed-precondition and never fetches', async (_label, appId) => {
    const { db } = setup({ wabaId: '111', ...(appId === undefined ? {} : { appId }) }, { type: 'image', mediaUrl: 'https://cdn.x.io/a.png' })
    const fetchImpl = vi.fn() as unknown as typeof fetch
    vi.stubGlobal('fetch', vi.fn())
    await expect(runWaTemplates(db, { action: 'submit', templateId: 'tpl1' }, TOKEN, BASE, { fetch: fetchImpl })).rejects.toMatchObject({ code: 'failed-precondition', message: expect.stringMatching(/App ID/) })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })
  it('a whitespace-only media link is invalid-argument before any fetch', async () => {
    const { db } = setup({ wabaId: '111', appId: '222' }, { type: 'document', mediaUrl: '   ' })
    const fetchImpl = vi.fn() as unknown as typeof fetch
    await expect(runWaTemplates(db, { action: 'submit', templateId: 'tpl1' }, TOKEN, BASE, { fetch: fetchImpl })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })
  it('the App ID is sanitised to digits and used in the session path; the handle reaches example.header_handle', async () => {
    const graphCalls: string[] = []
    const bodies: Data[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      graphCalls.push(String(input))
      if (String(input).includes('/uploads')) return new Response(JSON.stringify({ id: 'upload:1' }))
      bodies.push(JSON.parse(String(init?.body)))
      return new Response(JSON.stringify({ id: 'M1', status: 'PENDING' }))
    }))
    const { db } = setup({ wabaId: '111', appId: ' 12-34 ' }, { type: 'document', mediaUrl: 'https://cdn.x.io/a.pdf' })
    await runWaTemplates(db, { action: 'submit', templateId: 'tpl1' }, TOKEN, BASE, { fetch: content().fetchImpl })
    expect(new URL(graphCalls[0]).pathname).toBe('/v23.0/1234/uploads')
    expect((bodies[0].components as Data[])[0]).toEqual({ type: 'HEADER', format: 'DOCUMENT', example: { header_handle: ['HANDLE-1'] } })
  })
  it('a template with QR after URL buttons submits with the BUTTONS component intact', async () => {
    const bodies: Data[] = []
    vi.stubGlobal('fetch', vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)))
      return new Response(JSON.stringify({ id: 'M1', status: 'PENDING' }))
    }))
    const { db } = setup({ wabaId: '111' }, { type: 'location' }, { buttons: [URL_('u1'), URL_('u2'), QR('a'), QR('b'), QR('c')] })
    await runWaTemplates(db, { action: 'submit', templateId: 'tpl1' }, TOKEN, BASE)
    const types = ((bodies[0].components as Data[]).at(-1)?.buttons as Data[]).map(button => button.type)
    expect(types).toEqual(['URL', 'URL', 'QUICK_REPLY', 'QUICK_REPLY', 'QUICK_REPLY'])
  })
})
