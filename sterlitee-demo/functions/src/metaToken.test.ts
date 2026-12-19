import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createGraphFake } from './graphFake'
import { clearPageTokenCache, pageToken, withPageToken } from './metaToken'

const SYS = 'SYSTEM-token-SECRET-1'
const graph = createGraphFake()
const logs = () => [console.log, console.warn, console.error, console.info].flatMap(fn => (fn as unknown as { mock: { calls: unknown[][] } }).mock.calls).flat().map(String).join('\n')

beforeAll(() => graph.start())
afterAll(() => graph.stop())
beforeEach(() => {
  graph.reset()
  clearPageTokenCache()
  for (const method of ['log', 'warn', 'error', 'info'] as const) vi.spyOn(console, method).mockImplementation(() => undefined)
})
afterEach(() => vi.restoreAllMocks())

describe('pageToken', () => {
  it('exchanges the system token for the page token via ?fields=access_token', async () => {
    expect(await pageToken(SYS, '555', graph.base)).toBe('PAGE-TOKEN-FAKE')
    expect(graph.requests).toHaveLength(1)
    expect(graph.requests[0]).toMatchObject({ method: 'GET', path: '/555', query: { fields: 'access_token', access_token: SYS } })
  })

  it('caches per page for 50 minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      await pageToken(SYS, '555', graph.base)
      await pageToken(SYS, '555', graph.base)
      expect(graph.requests).toHaveLength(1)
      await pageToken(SYS, '777', graph.base)
      expect(graph.requests).toHaveLength(2)
      vi.setSystemTime(Date.now() + 51 * 60_000)
      await pageToken(SYS, '555', graph.base)
      expect(graph.requests).toHaveLength(3)
    } finally { vi.useRealTimers() }
  })

  it('falls back to the given token when no access_token comes back, on a Graph error, or for a bad page id', async () => {
    graph.set('pageToken', { id: '555' })
    expect(await pageToken(SYS, '555', graph.base)).toBe(SYS)
    graph.inject('pageToken', { status: 400 })
    expect(await pageToken(SYS, '556', graph.base)).toBe(SYS)
    const before = graph.requests.length
    expect(await pageToken(SYS, '../me', graph.base)).toBe(SYS)
    expect(await pageToken(SYS, '', graph.base)).toBe(SYS)
    expect(graph.requests).toHaveLength(before)
  })

  it('never logs either token', async () => {
    graph.inject('pageToken', { status: 400 })
    await pageToken(SYS, '555', graph.base)
    await pageToken(SYS, '556', graph.base)
    expect(logs()).not.toContain(SYS)
    expect(logs()).not.toContain('PAGE-TOKEN-FAKE')
  })
})

describe('withPageToken', () => {
  const needsPage = () => new Error('(#190) This method must be called with a Page Access Token')

  it('uses the given token first and exchanges once only when Meta asks for a Page token', async () => {
    const run = vi.fn(async (token: string) => { if (token === SYS) throw needsPage(); return token })
    expect(await withPageToken(SYS, '555', graph.base, run)).toBe('PAGE-TOKEN-FAKE')
    expect(run.mock.calls.map(call => call[0])).toEqual([SYS, 'PAGE-TOKEN-FAKE'])
    // Later calls start from the cached Page token.
    const again = vi.fn(async (token: string) => token)
    expect(await withPageToken(SYS, '555', graph.base, again)).toBe('PAGE-TOKEN-FAKE')
    expect(graph.requests).toHaveLength(1)
  })

  it('does not exchange for other errors, and rethrows the original when no Page token is available', async () => {
    await expect(withPageToken(SYS, '555', graph.base, async () => { throw new Error('boom') })).rejects.toThrow('boom')
    expect(graph.requests).toHaveLength(0)
    graph.set('pageToken', {})
    await expect(withPageToken(SYS, '555', graph.base, async () => { throw needsPage() })).rejects.toThrow('Page Access Token')
  })
})
