import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('firebase-admin/app', () => ({ applicationDefault: () => ({ getAccessToken: async () => ({ access_token: 'adc-token', expires_in: 3600 }) }) }))

import { accessTokenFor, CalendarError, clearTokenCache, deleteEvent, listChanged, upsertEvent } from './calendarApi'

const SA = 'crm-functions@regal-park-crm.iam.gserviceaccount.com'
const SIGN_URL = `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${SA}:signJwt`
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const EVENTS_URL = 'https://www.googleapis.com/calendar/v3/calendars/primary/events'
const RAVI = 'ravi@example.com'
const PRIYA = 'priya@example.com'
const NOW = Date.parse('2026-12-17T06:30:00.000Z')

type Call = { url: string; init: RequestInit }
type Handler = (call: Call) => Response | Promise<Response>
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const googleError = (status: number, reason: string, message = 'denied') => json({ error: { code: status, message, errors: [{ reason }] } }, status)

let calls: Call[] = []
let tokenCount = 0
let tokenResponse: () => Response = () => json({ access_token: `token-${++tokenCount}`, expires_in: 3600 })
let eventsHandler: Handler = () => json({})

beforeEach(() => {
  clearTokenCache()
  calls = []
  tokenCount = 0
  tokenResponse = () => json({ access_token: `token-${++tokenCount}`, expires_in: 3600 })
  eventsHandler = () => json({})
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const call = { url: String(url), init }
    calls.push(call)
    if (call.url === SIGN_URL) return json({ signedJwt: 'signed.jwt.value' })
    if (call.url === TOKEN_URL) return tokenResponse()
    return eventsHandler(call)
  }))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const signCalls = () => calls.filter(call => call.url === SIGN_URL)
const tokenCalls = () => calls.filter(call => call.url === TOKEN_URL)
const eventCalls = () => calls.filter(call => call.url.startsWith(EVENTS_URL))
const caught = async (promise: Promise<unknown>): Promise<CalendarError> => {
  try {
    await promise
  } catch (error) {
    return error as CalendarError
  }
  throw new Error('expected a rejection')
}

describe('accessTokenFor', () => {
  it('signs a delegation JWT via IAM signJwt with the right claims', async () => {
    await accessTokenFor(RAVI)
    const [sign] = signCalls()
    expect(sign.init.method).toBe('POST')
    expect((sign.init.headers as Record<string, string>).Authorization).toBe('Bearer adc-token')
    const claims = JSON.parse(JSON.parse(String(sign.init.body)).payload)
    expect(claims).toMatchObject({ iss: SA, sub: RAVI, scope: 'https://www.googleapis.com/auth/calendar.events', aud: TOKEN_URL })
    expect(claims.iat).toBe(Math.floor(NOW / 1000))
    expect(claims.exp - claims.iat).toBeGreaterThan(0)
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(3600)
  })

  it('exchanges the signed JWT with the jwt-bearer grant and returns the token', async () => {
    expect(await accessTokenFor(RAVI)).toBe('token-1')
    const [exchange] = tokenCalls()
    expect(exchange.init.method).toBe('POST')
    const form = new URLSearchParams(String(exchange.init.body))
    expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer')
    expect(form.get('assertion')).toBe('signed.jwt.value')
  })

  it('caches per email: second call does not fetch, a different email gets its own token', async () => {
    expect(await accessTokenFor(RAVI)).toBe('token-1')
    expect(await accessTokenFor(RAVI)).toBe('token-1')
    expect(calls).toHaveLength(2)
    expect(await accessTokenFor(PRIYA)).toBe('token-2')
    expect(JSON.parse(JSON.parse(String(signCalls()[1].init.body)).payload).sub).toBe(PRIYA)
  })

  it('cache lasts at most 50 minutes, then refreshes', async () => {
    await accessTokenFor(RAVI)
    vi.setSystemTime(NOW + 50 * 60_000 - 1)
    expect(await accessTokenFor(RAVI)).toBe('token-1')
    vi.setSystemTime(NOW + 50 * 60_000)
    expect(await accessTokenFor(RAVI)).toBe('token-2')
  })

  it('short-lived tokens expire 60 s before Google says', async () => {
    tokenResponse = () => json({ access_token: `token-${++tokenCount}`, expires_in: 600 })
    await accessTokenFor(RAVI)
    vi.setSystemTime(NOW + 539_000)
    expect(await accessTokenFor(RAVI)).toBe('token-1')
    vi.setSystemTime(NOW + 540_000)
    expect(await accessTokenFor(RAVI)).toBe('token-2')
  })

  it('clearTokenCache forces a new token', async () => {
    await accessTokenFor(RAVI)
    clearTokenCache()
    expect(await accessTokenFor(RAVI)).toBe('token-2')
  })

  it.each(['invalid_grant', 'unauthorized_client'])('%s on exchange → permanent, names the user', async reason => {
    tokenResponse = () => json({ error: reason, error_description: 'Not delegated' }, 400)
    const error = await caught(accessTokenFor(RAVI))
    expect(error).toBeInstanceOf(CalendarError)
    expect(error.permanent).toBe(true)
    expect(error.message).toContain(RAVI)
    expect(error.status).toBe(400)
  })

  it('other 4xx on exchange → permanent; 5xx → transient', async () => {
    tokenResponse = () => json({ error: 'invalid_request' }, 400)
    expect((await caught(accessTokenFor(RAVI))).permanent).toBe(true)
    tokenResponse = () => json({ error: 'backend' }, 503)
    expect((await caught(accessTokenFor(RAVI))).permanent).toBe(false)
  })

  it('a failed exchange is not cached', async () => {
    tokenResponse = () => json({ error: 'backend' }, 500)
    await caught(accessTokenFor(RAVI))
    tokenResponse = () => json({ access_token: 'fresh', expires_in: 3600 })
    expect(await accessTokenFor(RAVI)).toBe('fresh')
  })

  it('network failure → transient CalendarError', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed') }))
    const error = await caught(accessTokenFor(RAVI))
    expect(error).toBeInstanceOf(CalendarError)
    expect(error.permanent).toBe(false)
    expect(error.message).toContain('network error')
  })
})

describe('upsertEvent', () => {
  const body = { summary: 'Call: Test Lead' }

  it('POSTs with sendUpdates=none, the id and status confirmed, returns the saved event (etag)', async () => {
    eventsHandler = () => json({ id: 'crmabc', etag: '"etag-1"' })
    expect(await upsertEvent(RAVI, 'crmabc', body)).toEqual({ id: 'crmabc', etag: '"etag-1"' })
    const [post] = eventCalls()
    expect(post.url).toBe(`${EVENTS_URL}?sendUpdates=none`)
    expect(post.init.method).toBe('POST')
    expect((post.init.headers as Record<string, string>).Authorization).toBe('Bearer token-1')
    expect(JSON.parse(String(post.init.body))).toEqual({ status: 'confirmed', summary: 'Call: Test Lead', id: 'crmabc' })
  })

  it('409 (id exists, maybe cancelled) → PUT the full event with sendUpdates=none', async () => {
    eventsHandler = call => (call.init.method === 'POST' ? googleError(409, 'duplicate') : json({ id: 'crmabc', etag: '"etag-2"' }))
    expect((await upsertEvent(RAVI, 'crmabc', body)).etag).toBe('"etag-2"')
    const put = eventCalls()[1]
    expect(put.init.method).toBe('PUT')
    expect(put.url).toBe(`${EVENTS_URL}/crmabc?sendUpdates=none`)
    expect(JSON.parse(String(put.init.body))).toMatchObject({ status: 'confirmed', id: 'crmabc' })
  })

  it('PUT failure after 409 is reported', async () => {
    eventsHandler = call => (call.init.method === 'POST' ? googleError(409, 'duplicate') : googleError(500, 'backendError'))
    const error = await caught(upsertEvent(RAVI, 'crmabc', body))
    expect(error.permanent).toBe(false)
    expect(error.message).toMatch(/^Updating the event/)
  })

  it.each([
    [429, 'rateLimitExceeded', false],
    [500, 'backendError', false],
    [503, '', false],
    [403, 'rateLimitExceeded', false],
    [403, 'userRateLimitExceeded', false],
    [403, 'quotaExceeded', false],
    [403, 'forbidden', true],
    [400, 'invalid', true],
    [404, 'notFound', true],
    [401, 'authError', true],
  ])('HTTP %d %s → permanent=%s', async (status, reason, permanent) => {
    eventsHandler = () => googleError(status, reason)
    const error = await caught(upsertEvent(RAVI, 'crmabc', body))
    expect(error).toBeInstanceOf(CalendarError)
    expect(error.permanent).toBe(permanent)
    expect(error.status).toBe(status)
  })

  it('error body that is not JSON still produces a CalendarError with the HTTP status', async () => {
    eventsHandler = () => new Response('<html>oops</html>', { status: 502 })
    const error = await caught(upsertEvent(RAVI, 'crmabc', body))
    expect(error.message).toContain('HTTP 502')
    expect(error.permanent).toBe(false)
  })

  it('network failure on the event call → transient', async () => {
    eventsHandler = () => { throw new TypeError('socket hang up') }
    const error = await caught(upsertEvent(RAVI, 'crmabc', body))
    expect(error.permanent).toBe(false)
  })
})

describe('deleteEvent', () => {
  it.each([200, 204, 404, 410])('HTTP %d → success', async status => {
    eventsHandler = () => new Response(null, { status })
    await expect(deleteEvent(RAVI, 'crmabc')).resolves.toBeUndefined()
    const [call] = eventCalls()
    expect(call.init.method).toBe('DELETE')
    expect(call.url).toBe(`${EVENTS_URL}/crmabc?sendUpdates=none`)
  })

  it('ids are URL-encoded', async () => {
    eventsHandler = () => new Response(null, { status: 204 })
    await deleteEvent(RAVI, 'a/b c')
    expect(eventCalls()[0].url).toBe(`${EVENTS_URL}/a%2Fb%20c?sendUpdates=none`)
  })

  it('500 → transient, 403 forbidden → permanent', async () => {
    eventsHandler = () => googleError(500, 'backendError')
    expect((await caught(deleteEvent(RAVI, 'crmabc'))).permanent).toBe(false)
    eventsHandler = () => googleError(403, 'forbidden')
    expect((await caught(deleteEvent(RAVI, 'crmabc'))).permanent).toBe(true)
  })
})

describe('listChanged', () => {
  const since = '2026-12-17T06:28:00.000Z'

  it('passes showDeleted, crmApp filter and updatedMin; returns items', async () => {
    eventsHandler = () => json({ items: [{ id: 'e1' }, { id: 'e2' }] })
    expect(await listChanged(RAVI, since)).toEqual([{ id: 'e1' }, { id: 'e2' }])
    const url = new URL(eventCalls()[0].url)
    expect(url.origin + url.pathname).toBe(EVENTS_URL)
    expect(url.searchParams.get('showDeleted')).toBe('true')
    expect(url.searchParams.get('privateExtendedProperty')).toBe('crmApp=sterlitee')
    expect(url.searchParams.get('updatedMin')).toBe(since)
    expect(url.searchParams.has('pageToken')).toBe(false)
  })

  it('follows nextPageToken and concatenates pages', async () => {
    eventsHandler = call => {
      const token = new URL(call.url).searchParams.get('pageToken')
      return token ? json({ items: [{ id: 'e2' }] }) : json({ items: [{ id: 'e1' }], nextPageToken: 'p2' })
    }
    expect(await listChanged(RAVI, since)).toEqual([{ id: 'e1' }, { id: 'e2' }])
    expect(new URL(eventCalls()[1].url).searchParams.get('pageToken')).toBe('p2')
  })

  it('stops after 20 pages and flags truncated when the 20th page still has a nextPageToken', async () => {
    let page = 0
    eventsHandler = () => json({ items: [{ id: `e${++page}` }], nextPageToken: `p${page}` })
    const events = await listChanged(RAVI, since)
    expect(events).toHaveLength(20)
    expect(Array.isArray(events)).toBe(true)
    expect(events.truncated).toBe(true)
    expect(eventCalls()).toHaveLength(20)
  })

  it('exactly 20 pages ending without nextPageToken → plain array, not truncated', async () => {
    let page = 0
    eventsHandler = () => { page++; return json({ items: [{ id: `e${page}` }], ...(page < 20 ? { nextPageToken: `p${page}` } : {}) }) }
    const events = await listChanged(RAVI, since)
    expect(events).toHaveLength(20)
    expect(events).not.toHaveProperty('truncated')
  })

  it('19 pages → not truncated', async () => {
    let page = 0
    eventsHandler = () => { page++; return json({ items: [], ...(page < 19 ? { nextPageToken: `p${page}` } : {}) }) }
    expect(await listChanged(RAVI, since)).not.toHaveProperty('truncated')
    expect(eventCalls()).toHaveLength(19)
  })

  it('normal single-page result is a plain array without truncated', async () => {
    eventsHandler = () => json({ items: [{ id: 'e1' }] })
    const events = await listChanged(RAVI, since)
    expect(Object.keys(events)).toEqual(['0'])
    expect(events.truncated).toBeUndefined()
  })

  it('a page without items is fine', async () => {
    eventsHandler = () => json({})
    expect(await listChanged(RAVI, since)).toEqual([])
  })

  it('error on a later page rejects (no partial result)', async () => {
    eventsHandler = call => (new URL(call.url).searchParams.get('pageToken') ? googleError(503, 'backendError') : json({ items: [{ id: 'e1' }], nextPageToken: 'p2' }))
    const error = await caught(listChanged(RAVI, since))
    expect(error.permanent).toBe(false)
  })

  it('reuses one token for all pages', async () => {
    eventsHandler = call => (new URL(call.url).searchParams.get('pageToken') ? json({ items: [] }) : json({ items: [], nextPageToken: 'p2' }))
    await listChanged(RAVI, since)
    expect(tokenCalls()).toHaveLength(1)
  })
})

describe('401 retry (callApi)', () => {
  const authHeader = (call: Call) => (call.init.headers as Record<string, string>).Authorization

  it('first 401 then 200 succeeds with a fresh token (2 exchanges)', async () => {
    let attempt = 0
    eventsHandler = () => (++attempt === 1 ? googleError(401, 'authError', 'Invalid Credentials') : json({ id: 'crmabc', etag: '"etag-1"' }))
    expect((await upsertEvent(RAVI, 'crmabc', { summary: 'x' })).etag).toBe('"etag-1"')
    expect(tokenCalls()).toHaveLength(2)
    expect(eventCalls().map(authHeader)).toEqual(['Bearer token-1', 'Bearer token-2'])
    expect(eventCalls().map(call => call.init.method)).toEqual(['POST', 'POST'])
    expect(await accessTokenFor(RAVI)).toBe('token-2')
  })

  it('401 twice → permanent CalendarError with status 401, only one retry', async () => {
    eventsHandler = () => googleError(401, 'authError')
    const error = await caught(deleteEvent(RAVI, 'crmabc'))
    expect(error).toBeInstanceOf(CalendarError)
    expect(error.permanent).toBe(true)
    expect(error.status).toBe(401)
    expect(eventCalls()).toHaveLength(2)
    expect(tokenCalls()).toHaveLength(2)
  })

  it('retry applies to listChanged pages too', async () => {
    let attempt = 0
    eventsHandler = () => (++attempt === 1 ? googleError(401, 'authError') : json({ items: [{ id: 'e1' }] }))
    expect(await listChanged(RAVI, '2026-12-17T06:28:00.000Z')).toEqual([{ id: 'e1' }])
    expect(tokenCalls()).toHaveLength(2)
  })

  it('only the failing email loses its cached token', async () => {
    eventsHandler = () => json({ items: [] })
    await accessTokenFor(PRIYA)
    let attempt = 0
    eventsHandler = () => (++attempt === 1 ? googleError(401, 'authError') : json({ items: [] }))
    await listChanged(RAVI, '2026-12-17T06:28:00.000Z')
    const exchanges = tokenCalls().length
    expect(await accessTokenFor(PRIYA)).toBe('token-1')
    expect(tokenCalls()).toHaveLength(exchanges)
  })

  it('a 401 on the token exchange itself is not retried', async () => {
    tokenResponse = () => json({ error: 'invalid_client' }, 401)
    const error = await caught(upsertEvent(RAVI, 'crmabc', { summary: 'x' }))
    expect(error.permanent).toBe(true)
    expect(tokenCalls()).toHaveLength(1)
    expect(eventCalls()).toHaveLength(0)
  })

  it('a 401 on IAM signJwt is not retried', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({ url: String(url), init })
      return url === SIGN_URL ? googleError(401, 'authError') : json({})
    }))
    expect((await caught(deleteEvent(RAVI, 'crmabc'))).permanent).toBe(true)
    expect(signCalls()).toHaveLength(1)
  })

  it('non-401 errors are not retried', async () => {
    eventsHandler = () => googleError(403, 'forbidden')
    await caught(upsertEvent(RAVI, 'crmabc', { summary: 'x' }))
    expect(eventCalls()).toHaveLength(1)
    expect(tokenCalls()).toHaveLength(1)
  })
})
