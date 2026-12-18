import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// B8: client error reports are throttled to 20 per rolling hour.
const mocks = vi.hoisted(() => ({ callable: vi.fn() }))
vi.mock('firebase/performance', () => ({ getPerformance: vi.fn() }))
vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn(() => mocks.callable) }))
vi.mock('./firebase', () => ({ app: {}, functions: {} }))

const HOUR = 3_600_000
let reportClientError: (error: unknown, extra?: string) => void

beforeEach(async () => {
  vi.resetModules()
  vi.clearAllMocks()
  mocks.callable.mockResolvedValue({ data: { ok: true } })
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-18T10:00:00Z'))
  vi.stubGlobal('window', { location: { pathname: '/leads', search: '?token=x', href: 'https://h/leads?token=x' } })
  vi.stubGlobal('navigator', { userAgent: 'UA' })
  ;({ reportClientError } = await import('./monitoring'))
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('B8 reportClientError throttle', () => {
  it('sends 20 within an hour and drops the 21st', () => {
    for (let index = 0; index < 21; index++) reportClientError(new Error(`e${index}`))
    expect(mocks.callable).toHaveBeenCalledTimes(20)
  })

  it('exactly one hour after the first send the window is still full; just past it a slot frees', () => {
    for (let index = 0; index < 20; index++) reportClientError(new Error('e'))
    vi.setSystemTime(new Date(Date.now() + HOUR))
    reportClientError(new Error('at boundary'))
    expect(mocks.callable).toHaveBeenCalledTimes(20)
    vi.setSystemTime(new Date(Date.now() + 1))
    reportClientError(new Error('after'))
    expect(mocks.callable).toHaveBeenCalledTimes(21)
  })

  it('rolling window: sends spread over time free slots one at a time', () => {
    for (let index = 0; index < 20; index++) { reportClientError(new Error('e')); vi.setSystemTime(new Date(Date.now() + 60_000)) }
    // now = start + 20 min; oldest is 20 min old
    reportClientError(new Error('x'))
    expect(mocks.callable).toHaveBeenCalledTimes(20)
    vi.setSystemTime(new Date(Date.now() + 40 * 60_000 + 1))
    reportClientError(new Error('y'))
    reportClientError(new Error('z'))
    expect(mocks.callable).toHaveBeenCalledTimes(21)
  })

  it('dropped reports do not consume slots', () => {
    for (let index = 0; index < 100; index++) reportClientError(new Error('flood'))
    vi.setSystemTime(new Date(Date.now() + HOUR + 1))
    for (let index = 0; index < 20; index++) reportClientError(new Error('again'))
    expect(mocks.callable).toHaveBeenCalledTimes(40)
  })

  it('sends only the path as page, never the query string', () => {
    reportClientError(new Error('boom'))
    expect(mocks.callable.mock.calls[0][0]).toMatchObject({ page: '/leads', message: 'boom', ua: 'UA' })
    expect(JSON.stringify(mocks.callable.mock.calls[0][0])).not.toContain('token=x')
  })

  it('non-Error values are wrapped; an empty message falls back to the error name', () => {
    reportClientError('plain string')
    reportClientError(undefined)
    reportClientError(new TypeError(''))
    const messages = mocks.callable.mock.calls.map(call => (call[0] as { message: string }).message)
    expect(messages).toEqual(['plain string', 'undefined', 'TypeError'])
  })

  it('a failing callable never throws to the caller', async () => {
    mocks.callable.mockRejectedValue(new Error('offline'))
    expect(() => reportClientError(new Error('x'))).not.toThrow()
    await Promise.resolve()
  })
})
