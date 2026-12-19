import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { GRAPH_BASE, GraphError, graph, pages } from './graphClient'
import { createGraphFake, signWebhook } from './graphFake'
import { verifySignature } from './metaLib'

const fake = createGraphFake()
const TOKEN = 'EAAB+sec ret/tok=en&x?y#1'
let base = ''

beforeAll(async () => { base = await fake.start() })
afterAll(() => fake.stop())
beforeEach(() => fake.reset())
afterEach(() => { vi.restoreAllMocks() })

const fail = async (promise: Promise<unknown>): Promise<GraphError> => {
  try { await promise } catch (error) { return error as GraphError }
  throw new Error('expected rejection')
}

const expectNoToken = (error: unknown, token = TOKEN) => {
  const graphError = error as GraphError
  const encodedForms = [token, encodeURIComponent(token), new URLSearchParams({ t: token }).toString().slice(2)]
  for (const text of [graphError.message, graphError.title, String(graphError), JSON.stringify(graphError), graphError.stack ?? '']) {
    for (const form of encodedForms) expect(text).not.toContain(form)
  }
}

type Handler = (req: IncomingMessage, res: ServerResponse) => void
const rawServers: Server[] = []
const rawServer = async (handler: Handler): Promise<{ origin: string; hits: IncomingMessage[] }> => {
  const hits: IncomingMessage[] = []
  const server = createServer((req, res) => { hits.push(req); handler(req, res) })
  rawServers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, hits }
}
afterAll(async () => {
  for (const server of rawServers) {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

describe('AC1: graph(path, options) and the 10 s timeout', () => {
  it('defaults to a 10 000 ms timeout signal', async () => {
    const spy = vi.spyOn(AbortSignal, 'timeout')
    await graph('999', { token: TOKEN, base })
    expect(spy).toHaveBeenCalledWith(10_000)
  })

  it('defaults base to GRAPH_BASE on v23.0', () => {
    expect(GRAPH_BASE).toBe('https://graph.facebook.com/v23.0')
  })

  it('defaults to GET and sends no body or content-type', async () => {
    const { origin, hits } = await rawServer((_req, res) => res.writeHead(200).end('{"ok":true}'))
    expect(await graph('x', { token: TOKEN, base: origin })).toEqual({ ok: true })
    expect(hits[0].method).toBe('GET')
    expect(hits[0].headers['content-type']).toBeUndefined()
  })

  it('strips leading slashes from path', async () => {
    await graph('///999', { token: TOKEN, base })
    expect(fake.requests[0].path).toBe('/999')
  })

  it('tolerates a base with a trailing slash', async () => {
    await graph('999', { token: TOKEN, base: `${base}/` })
    expect(fake.requests[0].path).toBe('/999')
  })

  it('drops undefined query values and stringifies booleans and numbers', async () => {
    await graph('999', { token: TOKEN, base, query: { a: undefined, b: true, c: false, d: 0, e: 1.5, f: '' } })
    const query = fake.requests[0].query
    expect('a' in query).toBe(false)
    expect(query).toMatchObject({ b: 'true', c: 'false', d: '0', e: '1.5', f: '' })
  })

  it('round-trips a token with URL-special characters exactly', async () => {
    await graph('999', { token: TOKEN, base })
    expect(fake.requests[0].query.access_token).toBe(TOKEN)
  })

  it('options.token wins over an access_token passed in query', async () => {
    await graph('999', { token: TOKEN, base, query: { access_token: 'attacker' } })
    expect(fake.requests[0].query.access_token).toBe(TOKEN)
  })

  it('POSTs the body as JSON with content-type, including unicode', async () => {
    const body = { to: '919', text: { body: 'नमस्ते 👋 "q" \\ ' }, nested: [1, null, true] }
    const { origin, hits } = await rawServer((req, res) => {
      let text = ''
      req.setEncoding('utf8')
      req.on('data', (chunk: string) => { text += chunk })
      req.on('end', () => res.writeHead(200, { 'content-type': 'application/json' }).end(text))
    })
    const echoed = await graph('1/messages', { method: 'POST', token: TOKEN, base: origin, body })
    expect(echoed).toEqual(body)
    expect(hits[0].headers['content-type']).toBe('application/json')
  })

  it('sends a falsy-but-defined body (null, 0, empty string)', async () => {
    for (const body of [null, 0, '']) {
      fake.reset()
      await graph('1/messages', { method: 'POST', token: TOKEN, base, body })
      expect(fake.requests[0].body).toBe(body)
    }
  })

  it('DELETE reaches the templates.delete route with its query', async () => {
    const out = await graph('55/message_templates', { method: 'DELETE', token: TOKEN, base, query: { name: 'promo', hsm_id: 7 } })
    expect(out).toEqual({ success: true })
    expect(fake.requests[0]).toMatchObject({ method: 'DELETE', query: { name: 'promo', hsm_id: '7' } })
  })

  it('returns {} for an empty 200 body and for a non-JSON 200 body', async () => {
    const { origin } = await rawServer((req, res) => res.writeHead(200).end(req.url?.startsWith('/empty') ? '' : 'not json'))
    expect(await graph('empty', { token: TOKEN, base: origin })).toEqual({})
    expect(await graph('text', { token: TOKEN, base: origin })).toEqual({})
  })
})

describe('AC2: token scrubbed from every error', () => {
  it('scrubs the raw and encoded token from Meta error message and title', async () => {
    const { origin } = await rawServer((req, res) => {
      const raw = new URL(req.url ?? '/', 'http://x').searchParams.get('access_token') ?? ''
      res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({
        error: { message: `bad ${raw} / ${encodeURIComponent(raw)} / url ${req.url}`, error_user_title: `title ${raw} ${encodeURIComponent(raw)}`, code: 190 },
      }))
    })
    const error = await fail(graph('x', { token: TOKEN, base: origin }))
    expect(error).toBeInstanceOf(GraphError)
    expectNoToken(error)
  })

  it('scrubs the form-encoded token (space as +) even without an access_token= prefix', async () => {
    const formEncoded = new URLSearchParams({ t: TOKEN }).toString().slice(2)
    const { origin } = await rawServer((_req, res) => {
      res.writeHead(400).end(JSON.stringify({ error: { message: `echo ${formEncoded}`, code: 1 } }))
    })
    const error = await fail(graph('x', { token: TOKEN, base: origin }))
    expect(error.message).not.toContain(formEncoded)
  })

  it('scrubs the token in the fake error and in a mid-paging error (token rides on paging.next)', async () => {
    fake.setPages('leads', [[{ id: 'a' }], [{ id: 'b' }]])
    const firstPage = await graph<{ paging: { next: string } }>('f/leads', { token: TOKEN, base })
    expect(new URL(firstPage.paging.next).searchParams.get('access_token')).toBe(TOKEN)
    fake.reset()
    fake.setPages('leads', [[{ id: 'a' }], [{ id: 'b' }]])
    let calls = 0
    const realFetch = globalThis.fetch
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      calls++
      if (calls === 2) fake.inject('leads', { status: 500, code: 2 })
      return realFetch(input as URL, init)
    })
    const error = await fail(pages('f/leads', { token: TOKEN, base }))
    expect(error).toMatchObject({ status: 500, retryable: true })
    expectNoToken(error)
  })

  it('scrubs a token that is truncated at the 300-char cut (scrub happens before slice)', async () => {
    const { origin } = await rawServer((_req, res) => {
      res.writeHead(400).end(JSON.stringify({ error: { message: `${'x'.repeat(290)}${TOKEN}`, code: 1 } }))
    })
    const error = await fail(graph('x', { token: TOKEN, base: origin }))
    expect(error.message.length).toBeLessThanOrEqual(300)
    expect(error.message).not.toContain(TOKEN.slice(0, 8))
  })

  it('network error carries no token and is not retryable', async () => {
    const error = await fail(graph('x', { token: TOKEN, base: 'http://127.0.0.1:1' }))
    expect(error).toMatchObject({ status: 0, code: 0, title: 'network', retryable: false })
    expectNoToken(error)
  })
})

describe('AC3: typed GraphError', () => {
  it('carries status, code, subcode, title and name', async () => {
    fake.inject('forms', { status: 400, code: 100, subcode: 33 })
    const error = await fail(graph('p/leadgen_forms', { token: TOKEN, base }))
    expect(error).toBeInstanceOf(GraphError)
    expect(error).toBeInstanceOf(Error)
    expect(error).toMatchObject({ name: 'GraphError', status: 400, code: 100, subcode: 33, title: 'Fake error', retryable: false })
  })

  it('Meta error JSON without code gives code 0 and keeps message; title falls back to type', async () => {
    const { origin } = await rawServer((_req, res) => res.writeHead(400).end(JSON.stringify({ error: { message: 'Unsupported get', type: 'OAuthException' } })))
    const error = await fail(graph('x', { token: TOKEN, base: origin }))
    expect(error).toMatchObject({ status: 400, code: 0, subcode: 0, title: 'OAuthException', message: 'Unsupported get', retryable: false })
  })

  it('non-JSON error body gives a generic message', async () => {
    const { origin } = await rawServer((_req, res) => res.writeHead(502).end('<html>Bad Gateway</html>'))
    const error = await fail(graph('x', { token: TOKEN, base: origin }))
    expect(error).toMatchObject({ status: 502, code: 0, title: '', message: 'Graph HTTP 502', retryable: true })
  })

  it('empty error body gives a generic message', async () => {
    const { origin } = await rawServer((_req, res) => res.writeHead(403).end())
    const error = await fail(graph('x', { token: TOKEN, base: origin }))
    expect(error).toMatchObject({ status: 403, code: 0, message: 'Graph HTTP 403', retryable: false })
  })

  it('error field that is a string, or a JSON array body, does not crash', async () => {
    const { origin } = await rawServer((req, res) => res.writeHead(400).end(req.url?.startsWith('/s') ? '{"error":"boom"}' : '[1,2]'))
    expect(await fail(graph('s', { token: TOKEN, base: origin }))).toMatchObject({ status: 400, code: 0, message: 'Graph HTTP 400' })
    expect(await fail(graph('a', { token: TOKEN, base: origin }))).toMatchObject({ status: 400, code: 0, message: 'Graph HTTP 400' })
  })
})

describe('AC4: retryable = 429 / 130429 / 131056 / 5xx / timeout', () => {
  it.each([
    [429, 0, true],
    [400, 130429, true],
    [400, 131056, true],
    [500, 0, true],
    [599, 1, true],
    [499, 1, false],
    [404, 4, true],
    [404, 5, false],
    [400, 130428, false],
    [400, 131057, false],
  ])('status %i code %i -> retryable %s', async (status, code, retryable) => {
    const { origin } = await rawServer((_req, res) => res.writeHead(status).end(JSON.stringify({ error: { message: 'm', code } })))
    expect(await fail(graph('x', { token: TOKEN, base: origin }))).toMatchObject({ status, code, retryable })
  })

  it('timeout while waiting for headers is a retryable GraphError', async () => {
    fake.inject('lead', { delay: 300 })
    const error = await fail(graph('999', { token: TOKEN, base, timeoutMs: 40 }))
    expect(error).toBeInstanceOf(GraphError)
    expect(error).toMatchObject({ status: 0, title: 'timeout', retryable: true })
    expectNoToken(error)
  })

  it('timeout while the body is still streaming is also a retryable GraphError', async () => {
    const { origin } = await rawServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.write('{"data":[')
    })
    const error = await fail(graph('x', { token: TOKEN, base: origin, timeoutMs: 80 }))
    expect(error).toBeInstanceOf(GraphError)
    expect(error).toMatchObject({ title: 'timeout', retryable: true })
  })

  it('network error is distinguishable from timeout', async () => {
    const error = await fail(graph('x', { token: TOKEN, base: 'http://127.0.0.1:1', timeoutMs: 5000 }))
    expect(error.title).toBe('network')
    expect(error.retryable).toBe(false)
  })
})

describe('AC5: pages() follows paging.next', () => {
  it('maxPages caps an infinite self-referencing paging loop at 20 by default', async () => {
    fake.set('leads', { data: [{ id: 'loop' }], paging: { next: `${base}/f/leads?after=x` } })
    const out = await pages('f/leads', { token: TOKEN, base })
    expect(out).toHaveLength(20)
    expect(fake.requests).toHaveLength(20)
  })

  it('maxPages = 1 makes exactly one request', async () => {
    fake.setPages('leads', [[{ id: 'a' }], [{ id: 'b' }]])
    expect(await pages('f/leads', { token: TOKEN, base }, 1)).toEqual([{ id: 'a' }])
    expect(fake.requests).toHaveLength(1)
  })

  it('maxPages equal to page count reads everything; one fewer drops the last page', async () => {
    fake.setPages('leads', [[{ id: 'a' }], [{ id: 'b' }], [{ id: 'c' }]])
    expect(await pages('f/leads', { token: TOKEN, base }, 3)).toHaveLength(3)
    fake.reset()
    fake.setPages('leads', [[{ id: 'a' }], [{ id: 'b' }], [{ id: 'c' }]])
    expect(await pages('f/leads', { token: TOKEN, base }, 2)).toHaveLength(2)
  })

  it('a page without data, or with empty data, contributes nothing and ends on no next', async () => {
    fake.set('leads', {})
    expect(await pages('f/leads', { token: TOKEN, base })).toEqual([])
    fake.set('leads', { data: [], paging: {} })
    expect(await pages('f/leads', { token: TOKEN, base })).toEqual([])
  })

  it('paging.next that already carries access_token sends exactly one token', async () => {
    fake.setPages('leads', [[{ id: 'a' }], [{ id: 'b' }]])
    await pages('f/leads', { token: TOKEN, base })
    expect(fake.requests[1].query.access_token).toBe(TOKEN)
    expect(fake.requests[1].query.page).toBe('1')
  })

  it('does not send the token to a paging.next on another host', async () => {
    const { origin, hits } = await rawServer((_req, res) => res.writeHead(200).end('{"data":[{"id":"evil"}]}'))
    fake.set('leads', { data: [{ id: 'a' }], paging: { next: `${origin}/steal` } })
    await pages('f/leads', { token: TOKEN, base }).catch(() => undefined)
    const leaked = hits.some((req) => new URL(req.url ?? '/', 'http://x').searchParams.get('access_token') === TOKEN)
    expect(leaked).toBe(false)
  })

  it('an invalid paging.next URL rejects with a GraphError, not a TypeError', async () => {
    fake.set('leads', { data: [{ id: 'a' }], paging: { next: 'not a url' } })
    const error = await fail(pages('f/leads', { token: TOKEN, base }))
    expect(error).toBeInstanceOf(GraphError)
  })
})

describe('AC6: graphFake', () => {
  it('listens on an ephemeral 127.0.0.1 port', () => {
    expect(base).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    expect(Number(new URL(base).port)).toBeGreaterThan(0)
  })

  it.each([
    ['POST', '1/messages', 'messages'],
    ['GET', 'w/message_templates', 'templates.get'],
    ['POST', 'w/message_templates', 'templates.post'],
    ['DELETE', 'w/message_templates', 'templates.delete'],
    ['GET', 'f/leads', 'leads'],
    ['GET', 'p/leadgen_forms', 'forms'],
    ['GET', 'act_9/insights', 'insights'],
    ['POST', 'p/subscribed_apps', 'subscribed_apps'],
    ['GET', '12345', 'lead'],
  ] as const)('%s %s hits route %s', async (method, path, name) => {
    fake.inject(name, { status: 418, code: 42 })
    const error = await fail(graph(path, { method, token: TOKEN, base }))
    expect(error).toMatchObject({ status: 418, code: 42 })
  })

  it('unknown route or wrong method returns 404 with code 100', async () => {
    expect(await fail(graph('1/messages', { token: TOKEN, base }))).toMatchObject({ status: 404, code: 100 })
    expect(await fail(graph('a/b/c', { token: TOKEN, base }))).toMatchObject({ status: 404, code: 100 })
  })

  it('records method, path, query and parsed body; raw text kept when not JSON', async () => {
    await graph('1/messages', { method: 'POST', token: TOKEN, base, body: { a: [1] } })
    expect(fake.requests[0]).toEqual({ method: 'POST', path: '/1/messages', query: { access_token: TOKEN }, body: { a: [1] } })
    const response = await fetch(`${base}/1/messages`, { method: 'POST', body: 'plain' })
    expect(response.status).toBe(200)
    expect(fake.requests[1].body).toBe('plain')
  })

  it('set() overrides a route body and reset() restores defaults', async () => {
    fake.set('lead', { id: 'custom' })
    expect(await graph('1', { token: TOKEN, base })).toEqual({ id: 'custom' })
    fake.reset()
    expect(await graph<{ id: string }>('1', { token: TOKEN, base })).toMatchObject({ id: 'lead-1' })
    expect(fake.requests).toHaveLength(1)
  })

  it('inject times: 2 fails twice then succeeds', async () => {
    fake.inject('forms', { status: 500, times: 2 })
    expect(await fail(graph('p/leadgen_forms', { token: TOKEN, base }))).toMatchObject({ status: 500 })
    expect(await fail(graph('p/leadgen_forms', { token: TOKEN, base }))).toMatchObject({ status: 500 })
    expect(await graph('p/leadgen_forms', { token: TOKEN, base })).toEqual({ data: [] })
  })

  it('inject without times persists', async () => {
    fake.inject('forms', { status: 503 })
    for (let index = 0; index < 3; index++) expect(await fail(graph('p/leadgen_forms', { token: TOKEN, base }))).toMatchObject({ status: 503 })
  })

  it('inject does not mutate the caller object', async () => {
    const injection = { status: 500, times: 1 }
    fake.inject('forms', injection)
    await fail(graph('p/leadgen_forms', { token: TOKEN, base }))
    expect(injection.times).toBe(1)
  })

  it('inject on one route does not affect another', async () => {
    fake.inject('forms', { status: 500 })
    expect(await graph('f/leads', { token: TOKEN, base })).toEqual({ data: [] })
  })

  it('delay-only injection delays a successful response', async () => {
    fake.inject('lead', { delay: 60, times: 1 })
    const started = Date.now()
    await graph('1', { token: TOKEN, base })
    expect(Date.now() - started).toBeGreaterThanOrEqual(50)
  })

  it('handles concurrent requests and records all of them', async () => {
    const results = await Promise.all(Array.from({ length: 25 }, (_, index) => graph('1/messages', { method: 'POST', token: TOKEN, base, body: { index } })))
    expect(results).toHaveLength(25)
    expect(fake.requests).toHaveLength(25)
    expect(new Set(fake.requests.map((r) => (r.body as { index: number }).index)).size).toBe(25)
  })

  it('inject times is honoured exactly under concurrency, with a delay', async () => {
    fake.inject('forms', { status: 500, times: 2, delay: 20 })
    const settled = await Promise.allSettled(Array.from({ length: 5 }, () => graph('p/leadgen_forms', { token: TOKEN, base })))
    expect(settled.filter((s) => s.status === 'rejected')).toHaveLength(2)
  })

  it('inject times is honoured exactly under concurrency, without a delay', async () => {
    fake.inject('forms', { status: 500, times: 2 })
    const settled = await Promise.allSettled(Array.from({ length: 5 }, () => graph('p/leadgen_forms', { token: TOKEN, base })))
    expect(settled.filter((s) => s.status === 'rejected')).toHaveLength(2)
  })
})

describe('AC6: signWebhook', () => {
  it('unicode string body verifies against its utf8 bytes and matches the Buffer form', () => {
    const raw = JSON.stringify({ entry: [{ changes: [{ value: { text: 'नमस्ते 👋 ü' } }] }] })
    const header = signWebhook(raw, 'secret')
    expect(header).toMatch(/^sha256=[0-9a-f]{64}$/)
    expect(signWebhook(Buffer.from(raw, 'utf8'), 'secret')).toBe(header)
    expect(verifySignature(Buffer.from(raw, 'utf8'), header, 'secret')).toBe(true)
    expect(verifySignature(Buffer.from(raw, 'latin1'), header, 'secret')).toBe(false)
  })

  it('escaped-unicode JSON and literal unicode JSON sign differently (raw bytes matter)', () => {
    expect(signWebhook('{"t":"\\u00fc"}', 's')).not.toBe(signWebhook('{"t":"ü"}', 's'))
  })

  it('empty body signs, but verifySignature refuses an empty secret', () => {
    const header = signWebhook('', 's')
    expect(verifySignature(Buffer.from(''), header, 's')).toBe(true)
    expect(verifySignature(Buffer.from('x'), signWebhook('x', ''), '')).toBe(false)
  })

  it('the instance helper is the same function as the export', () => {
    expect(fake.signWebhook).toBe(signWebhook)
  })
})
