import { describe, expect, it, vi } from 'vitest'
import { HttpsError } from 'firebase-functions/v2/https'
import { buildSubmitPayload, runWaTemplates, uploadHeaderHandle } from './waTemplates'
import { makeDb } from './waFakeDb.testutil'

type Data = Record<string, unknown>
const BASE = 'https://graph.test/v23.0'
const TOKEN = 'tok_SECRET_123'
const base = { id: 'tpl1', name: 'visit', channel: 'whatsapp', body: 'Dear {{first_name}}, welcome to Regal Park', api: { name: 'visit', language: 'en', category: 'Utility' } }
const QR = (label: string) => ({ type: 'quick_reply', label, value: '' })
const URL_ = { type: 'url', label: 'Site', value: 'https://x.io' }
const PHONE = { type: 'phone', label: 'Call', value: '+919876543210' }
const code = (fn: () => unknown) => {
  try {
    fn()
  } catch (error) {
    return (error as HttpsError).message
  }
  return ''
}

describe('header components', () => {
  it('location submits as a LOCATION header with no example', () => {
    expect(buildSubmitPayload({ ...base, header: { type: 'location' } }).components[0]).toEqual({ type: 'HEADER', format: 'LOCATION' })
  })
  it('image and document use the handle as example.header_handle', () => {
    expect(buildSubmitPayload({ ...base, header: { type: 'image', mediaUrl: 'https://x.io/a.png' } }, 'H1').components[0]).toEqual({ type: 'HEADER', format: 'IMAGE', example: { header_handle: ['H1'] } })
    expect(buildSubmitPayload({ ...base, header: { type: 'document', mediaUrl: 'https://x.io/a.pdf' } }, 'H2').components[0]).toEqual({ type: 'HEADER', format: 'DOCUMENT', example: { header_handle: ['H2'] } })
  })
})

describe('button rule (§1)', () => {
  const ok = (buttons: unknown[]) => buildSubmitPayload({ ...base, buttons }).components.at(-1)
  it('allows quick replies mixed with url and phone buttons', () => {
    expect(ok([QR('a'), QR('b'), URL_, PHONE])).toMatchObject({ type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY' }, { type: 'QUICK_REPLY' }, { type: 'URL' }, { type: 'PHONE_NUMBER' }] })
    expect(ok([URL_, PHONE, QR('a')])).toMatchObject({ type: 'BUTTONS' })
    expect(ok([URL_, { ...URL_, label: 'Two' }, QR('a'), QR('b'), QR('c')])).toMatchObject({ type: 'BUTTONS' })
  })
  it.each([
    ['4 quick replies', [QR('a'), QR('b'), QR('c'), QR('d')]],
    ['3 url buttons', [URL_, { ...URL_, label: 'b' }, { ...URL_, label: 'c' }]],
    ['2 phone buttons', [PHONE, { ...PHONE, label: 'b' }]],
    ['split quick replies', [QR('a'), URL_, QR('b')]],
  ])('rejects %s', (_label, buttons) => {
    expect(code(() => buildSubmitPayload({ ...base, buttons }))).toMatch(/at most 3|next to each other/)
  })
})

describe('uploadHeaderHandle', () => {
  const PDF = new Uint8Array(1234).fill(1)
  const setup = (over: { size?: number; type?: string; status?: number; uploadStatus?: number; handle?: string | null } = {}) => {
    const calls: { url: string; init?: RequestInit }[] = []
    const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      calls.push({ url, init })
      if (url.startsWith(BASE)) return new Response(JSON.stringify(over.handle === null ? {} : { h: over.handle ?? 'HANDLE-1' }), { status: over.uploadStatus ?? 200 })
      return new Response(over.size ? new Uint8Array(over.size) : PDF, { status: over.status ?? 200, headers: { 'content-type': over.type ?? 'application/pdf' } })
    }) as unknown as typeof fetch
    return { calls, fetchImpl }
  }
  // graph() uses the global fetch for the session call
  const stubGraph = (sessionStatus = 200) => {
    const graphCalls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      graphCalls.push(String(input))
      return new Response(JSON.stringify(sessionStatus === 200 ? { id: 'upload:ABC' } : { error: { message: 'bad', code: 100 } }), { status: sessionStatus })
    }))
    return graphCalls
  }

  it('downloads, opens an upload session, sends the bytes with OAuth and file_offset 0, and returns the handle', async () => {
    const graphCalls = stubGraph()
    const { calls, fetchImpl } = setup()
    expect(await uploadHeaderHandle('document', 'https://cdn.x.io/files/Brochure.pdf?alt=media', '987654', TOKEN, BASE, fetchImpl)).toBe('HANDLE-1')
    const session = new URL(graphCalls[0])
    expect(session.pathname).toBe('/v23.0/987654/uploads')
    expect(session.searchParams.get('file_name')).toBe('Brochure.pdf')
    expect(session.searchParams.get('file_length')).toBe('1234')
    expect(session.searchParams.get('file_type')).toBe('application/pdf')
    const upload = calls[1]
    expect(upload.url).toBe(`${BASE}/upload:ABC`)
    expect(upload.init).toMatchObject({ method: 'POST', headers: { Authorization: `OAuth ${TOKEN}`, file_offset: '0' } })
    expect((upload.init?.body as Uint8Array).length).toBe(1234)
    vi.unstubAllGlobals()
  })
  it('uses the file extension when the server sends a generic content type', async () => {
    const graphCalls = stubGraph()
    const { fetchImpl } = setup({ type: 'application/octet-stream' })
    await uploadHeaderHandle('document', 'https://cdn.x.io/a.pdf', '1', TOKEN, BASE, fetchImpl)
    expect(new URL(graphCalls[0]).searchParams.get('file_type')).toBe('application/pdf')
    vi.unstubAllGlobals()
  })
  it.each([
    ['http link', 'http://x.io/a.pdf'],
    ['localhost', 'https://localhost/a.pdf'],
    ['ip literal', 'https://10.0.0.1/a.pdf'],
    ['ipv6 literal', 'https://[::1]/a.pdf'],
    ['not a url', 'nope'],
    ['file scheme', 'file:///etc/passwd'],
  ])('refuses a %s without fetching', async (_label, link) => {
    const { fetchImpl } = setup()
    await expect(uploadHeaderHandle('document', link, '1', TOKEN, BASE, fetchImpl)).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })
  it('enforces the size caps: 5 MB for an image, 100 MB for a document, and refuses wrong types', async () => {
    const { fetchImpl } = setup({ size: 5 * 1024 * 1024 + 1, type: 'image/png' })
    await expect(uploadHeaderHandle('image', 'https://x.io/a.png', '1', TOKEN, BASE, fetchImpl)).rejects.toThrow(/over 5 MB/)
    const big = vi.fn(async () => new Response('x', { headers: { 'content-type': 'application/pdf', 'content-length': String(100 * 1024 * 1024 + 1) } })) as unknown as typeof fetch
    await expect(uploadHeaderHandle('document', 'https://x.io/a.pdf', '1', TOKEN, BASE, big)).rejects.toThrow(/over 100 MB/)
    const gif = setup({ type: 'image/gif' })
    await expect(uploadHeaderHandle('image', 'https://x.io/a.gif', '1', TOKEN, BASE, gif.fetchImpl)).rejects.toThrow(/image\/jpeg or image\/png/)
    const pdfAsImage = setup({ type: 'application/pdf' })
    await expect(uploadHeaderHandle('image', 'https://x.io/a.pdf', '1', TOKEN, BASE, pdfAsImage.fetchImpl)).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('reports a failed download or a refused upload, and never leaks the token', async () => {
    const down = setup({ status: 404 })
    await expect(uploadHeaderHandle('document', 'https://x.io/a.pdf', '1', TOKEN, BASE, down.fetchImpl)).rejects.toThrow(/HTTP 404/)
    const throwing = vi.fn(async () => { throw new Error(`boom ${TOKEN}`) }) as unknown as typeof fetch
    const error = await uploadHeaderHandle('document', 'https://x.io/a.pdf', '1', TOKEN, BASE, throwing).catch(e => e as Error)
    expect(error.message).not.toContain(TOKEN)
    stubGraph()
    const refused = setup({ uploadStatus: 400 })
    const refusal = await uploadHeaderHandle('document', 'https://x.io/a.pdf', '1', TOKEN, BASE, refused.fetchImpl).catch(e => e as Error)
    expect(refusal.message).toMatch(/refused/)
    expect(refusal.message).not.toContain(TOKEN)
    const noHandle = setup({ handle: null })
    await expect(uploadHeaderHandle('document', 'https://x.io/a.pdf', '1', TOKEN, BASE, noHandle.fetchImpl)).rejects.toThrow(/did not return a handle/)
    vi.unstubAllGlobals()
  })
})

describe('submit through runWaTemplates', () => {
  const setup = (whatsapp: Data, header: Data) => {
    const docs = new Map<string, Data>()
    docs.set('shared_documents/crm_settings', { doc: { whatsapp } })
    docs.set('shared_documents/templates', { doc: { templates: [{ ...base, header, body: 'Dear {{first_name}}, here is the brochure for you' }] } })
    return { docs, db: makeDb(docs).db }
  }
  it('a missing App ID gives failed-precondition before any network call', async () => {
    const { db } = setup({ wabaId: '111' }, { type: 'document', mediaUrl: 'https://x.io/a.pdf' })
    const fetchImpl = vi.fn() as unknown as typeof fetch
    await expect(runWaTemplates(db, { action: 'submit', templateId: 'tpl1' }, TOKEN, BASE, { fetch: fetchImpl })).rejects.toMatchObject({ code: 'failed-precondition', message: expect.stringMatching(/App ID/) })
    expect(fetchImpl).not.toHaveBeenCalled()
  })
  it('a location header submits without any upload and needs no App ID', async () => {
    const bodies: unknown[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)))
      return new Response(JSON.stringify({ id: 'M1', status: 'PENDING' }))
    }))
    const { db } = setup({ wabaId: '111' }, { type: 'location' })
    expect(await runWaTemplates(db, { action: 'submit', templateId: 'tpl1' }, TOKEN, BASE)).toMatchObject({ status: 'PENDING' })
    expect((bodies[0] as { components: Data[] }).components[0]).toEqual({ type: 'HEADER', format: 'LOCATION' })
    vi.unstubAllGlobals()
  })
  it('an invalid template is refused before any upload', async () => {
    const docs = new Map<string, Data>([
      ['shared_documents/crm_settings', { doc: { whatsapp: { wabaId: '111', appId: '222' } } }],
      ['shared_documents/templates', { doc: { templates: [{ ...base, header: { type: 'document', mediaUrl: 'https://x.io/a.pdf' }, body: '{{first_name}} starts with a variable' }] } }],
    ])
    const fetchImpl = vi.fn() as unknown as typeof fetch
    await expect(runWaTemplates(makeDb(docs).db, { action: 'submit', templateId: 'tpl1' }, TOKEN, BASE, { fetch: fetchImpl as never })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })
  it('a media header without a file is invalid-argument', async () => {
    const { db } = setup({ wabaId: '111', appId: '222' }, { type: 'image' })
    await expect(runWaTemplates(db, { action: 'submit', templateId: 'tpl1' }, TOKEN, BASE)).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})
