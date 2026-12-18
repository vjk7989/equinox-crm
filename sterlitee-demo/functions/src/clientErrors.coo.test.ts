import { beforeEach, describe, expect, it, vi } from 'vitest'

// B8: logClientError rejects unauthenticated/unlisted callers and scrubs personal data.
type Request = { auth?: { token: Record<string, unknown> }; data?: unknown }
const mocks = vi.hoisted(() => ({ handler: null as unknown, listed: new Set<string>(), docPaths: [] as string[], error: vi.fn() }))

vi.mock('./options', () => ({}))
vi.mock('firebase-functions/v2', () => ({ logger: { error: mocks.error } }))
vi.mock('firebase-admin/firestore', () => ({
  getFirestore: () => ({ doc: (path: string) => { mocks.docPaths.push(path); return { get: async () => ({ exists: mocks.listed.has(path) }) } } }),
}))
vi.mock('firebase-functions/v2/https', () => ({
  HttpsError: class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } },
  onCall: (handler: unknown) => { mocks.handler = handler; return handler },
}))

const { MAX_STACK, parseReport, scrub } = await import('./clientErrors')
const call = (request: Request) => (mocks.handler as (request: Request) => Promise<unknown>)(request)
const verified = (email: string) => ({ auth: { token: { email, email_verified: true } } })

beforeEach(() => {
  vi.clearAllMocks()
  mocks.listed = new Set(['allowlist/ravi@sterlitee.com'])
  mocks.docPaths = []
})

describe('B8 logClientError access', () => {
  it.each([
    ['no auth', {}],
    ['token without email', { auth: { token: { email_verified: true } } }],
    ['blank email', { auth: { token: { email: '  ', email_verified: true } } }],
    ['unverified email', { auth: { token: { email: 'ravi@sterlitee.com', email_verified: false } } }],
    ['email_verified as string', { auth: { token: { email: 'ravi@sterlitee.com', email_verified: 'true' } } }],
  ])('%s -> permission-denied, nothing logged', async (_name, request) => {
    await expect(call({ ...request, data: { message: 'x' } })).rejects.toMatchObject({ code: 'permission-denied' })
    expect(mocks.error).not.toHaveBeenCalled()
  })

  it('verified but not on the allowlist -> permission-denied', async () => {
    await expect(call({ ...verified('stranger@x.com'), data: { message: 'x' } })).rejects.toMatchObject({ code: 'permission-denied' })
    expect(mocks.docPaths).toEqual(['allowlist/stranger@x.com'])
    expect(mocks.error).not.toHaveBeenCalled()
  })

  it('allowlist lookup uses the normalised (lower-case, trimmed) email', async () => {
    await expect(call({ ...verified(' Ravi@Sterlitee.COM '), data: { message: 'x' } })).resolves.toEqual({ ok: true })
    expect(mocks.docPaths).toEqual(['allowlist/ravi@sterlitee.com'])
  })

  it('owner is accepted without an allowlist read', async () => {
    await expect(call({ ...verified('INFO@sterlitee.com'), data: { message: 'x' } })).resolves.toEqual({ ok: true })
    expect(mocks.docPaths).toEqual([])
  })

  it('access is checked before the payload (unlisted caller with bad payload still gets permission-denied)', async () => {
    await expect(call({ ...verified('stranger@x.com'), data: null })).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it.each([undefined, null, {}, { message: '' }, { message: 42 }, 'boom'])('listed caller with payload %j -> invalid-argument', async data => {
    await expect(call({ ...verified('ravi@sterlitee.com'), data })).rejects.toMatchObject({ code: 'invalid-argument' })
  })

  it('a logged report carries no raw email/phone from the payload', async () => {
    await call({ ...verified('ravi@sterlitee.com'), data: { message: 'fail asha@x.com 9876543210', stack: 'at f (a@b.co)', page: '/leads/asha@x.com?t=1' } })
    const logged = JSON.stringify(mocks.error.mock.calls)
    expect(logged).not.toMatch(/asha@x\.com|a@b\.co|9876543210|t=1/)
  })
})

describe('B8 scrub', () => {
  it.each([
    ['A.B+tag@sub.example.co.in', '[email]'],
    ['9876543210', '[number]'],
    ['+91-98765-43210', '[number]'],
    ['+91 98765 43210', '[number]'],
    ['1734567890123', '[number]'],
    ['Bearer ya29.a0AfH6SMB', 'Bearer [token]'],
    ['bearer    xyz', 'Bearer [token]'],
    ['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc-DEF_123', '[token]'],
    ['a'.repeat(32), '[token]'],
  ])('%s -> %s', (input, expected) => {
    expect(scrub(input, 500)).toBe(expected)
  })

  it.each([
    ['123456789', '123456789'],
    ['a'.repeat(31), 'a'.repeat(31)],
    ['2026-12-18', '2026-12-18'],
    ['line 42:17', 'line 42:17'],
  ])('below the limits is kept: %s', (input, expected) => {
    expect(scrub(input, 500)).toBe(expected)
  })

  it('a 32+ char token that contains a 10+ digit run is fully removed (no leftover fragment)', () => {
    const token = 'AKIA1234567890ABCDEFGHIJKLMNOPQRST'
    const out = scrub(`key ${token}`, 500)
    expect(out).toBe('key [token]')
  })

  it('null / undefined -> empty string, never "undefined"', () => {
    expect(scrub(undefined, 10)).toBe('')
    expect(scrub(null, 10)).toBe('')
  })

  it('cap is applied after scrubbing so a cut never exposes part of an email', () => {
    const out = scrub(`${'x'.repeat(5)} ravi@sterlitee.com`, 12)
    expect(out).not.toContain('ravi')
    expect(out.length).toBeLessThanOrEqual(12)
  })
})

describe('B8 parseReport limits', () => {
  it('stack of exactly 4096 is kept; 4097 is cut to 4096', () => {
    expect(MAX_STACK).toBe(4096)
    expect(parseReport({ message: 'x', stack: 's'.repeat(4096).replace(/s{31}/g, m => m.slice(0, 30) + ' ') })?.stack.length).toBe(4096)
    expect(parseReport({ message: 'x', stack: 'ab '.repeat(2000) })?.stack.length).toBe(4096)
  })

  it('message of 500 kept, 501 cut to 500', () => {
    const five = 'ab '.repeat(200).slice(0, 500)
    expect(parseReport({ message: five })?.message).toBe(five)
    expect(parseReport({ message: five + 'z' })?.message.length).toBe(500)
  })

  it('non-string stack becomes empty', () => {
    expect(parseReport({ message: 'x', stack: { a: 1 } })?.stack).toBe('')
  })

  it.each([
    ['/leads?token=abc', '/leads'],
    ['/leads#/x?y', '/leads'],
    ['/leads', '/leads'],
    ['?only=query', ''],
    ['', ''],
  ])('page %j -> %j', (page, expected) => {
    expect(parseReport({ message: 'x', page })?.page).toBe(expected)
  })

  it('non-string page becomes empty', () => {
    expect(parseReport({ message: 'x', page: 5 })?.page).toBe('')
  })

  it('a full URL as page is reduced to its path only (no origin)', () => {
    expect(parseReport({ message: 'x', page: 'https://regal-park-crm.web.app/leads?x=1' })?.page).toBe('/leads')
  })
})
