import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const stubPage = (release = 'r1') => {
  const handlers = new Map<string, () => void>()
  const on = (name: string, run: () => void) => { handlers.set(name, run) }
  const off = (name: string) => { handlers.delete(name) }
  const page = { visibilityState: 'visible', querySelector: () => (release ? { content: release } : null), addEventListener: on, removeEventListener: off }
  vi.stubGlobal('document', page)
  vi.stubGlobal('window', { addEventListener: on, removeEventListener: off })
  const network = { onLine: true }
  vi.stubGlobal('navigator', network)
  return { page, network, fire: (name: string) => handlers.get(name)?.(), handlers }
}
const serve = (release: string) => {
  const fetch = vi.fn(async () => new Response(JSON.stringify({ release })))
  vi.stubGlobal('fetch', fetch)
  return fetch
}
const load = () => import('./release')

beforeEach(() => { vi.resetModules() })
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

describe('isOutdated', () => {
  it('is false while version.json names the running release, and true for good once it differs', async () => {
    stubPage()
    const { isOutdated } = await load()
    serve('r1')
    expect(await isOutdated()).toBe(false)
    const changed = serve('r2')
    expect(await isOutdated()).toBe(true)
    expect(await isOutdated()).toBe(true)
    expect(changed).toHaveBeenCalledTimes(1)
  })
  it('ignores a failed read, a page served in its place and an empty id', async () => {
    stubPage()
    const { isOutdated } = await load()
    for (const answer of [() => Promise.reject(new Error('offline')), async () => new Response('<!doctype html>'), async () => new Response('{}')]) {
      vi.stubGlobal('fetch', vi.fn(answer))
      expect(await isOutdated()).toBe(false)
    }
  })
  it('reads nothing without a release id (dev server)', async () => {
    stubPage('')
    const fetch = serve('r2')
    const { isOutdated, watchRelease } = await load()
    watchRelease()
    expect(await isOutdated()).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
  })
  it('callers that ask together share one read', async () => {
    stubPage()
    const fetch = serve('r2')
    const { isOutdated } = await load()
    expect(await Promise.all([isOutdated(), isOutdated()])).toEqual([true, true])
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})

describe('watchRelease', () => {
  it('reads on return to view and every ten minutes while visible, never hidden or offline', async () => {
    vi.useFakeTimers()
    const { page, network, fire, handlers } = stubPage()
    const fetch = serve('r1')
    const { watchRelease } = await load()
    const stop = watchRelease()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fetch).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(9 * 60_000)
    expect(fetch).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fetch).toHaveBeenCalledTimes(2)
    page.visibilityState = 'hidden'
    fire('visibilitychange')
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    expect(fetch).toHaveBeenCalledTimes(2)
    page.visibilityState = 'visible'
    network.onLine = false
    fire('visibilitychange')
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    expect(fetch).toHaveBeenCalledTimes(2)
    network.onLine = true
    fire('visibilitychange')
    await vi.advanceTimersByTimeAsync(0)
    expect(fetch).toHaveBeenCalledTimes(3)
    fire('vite:preloadError')
    await vi.advanceTimersByTimeAsync(0)
    expect(fetch).toHaveBeenCalledTimes(4)
    stop()
    expect(handlers.size).toBe(0)
  })
})

describe('failure screens', () => {
  it('keep their own message until the tab is outdated, then offer Reload', async () => {
    stubPage()
    serve('r2')
    const { isOutdated } = await load()
    const { UnlessUpdated } = await import('./UpdateBar')
    const html = () => renderToStaticMarkup(createElement(UnlessUpdated, null, 'Something went wrong'))
    expect(html()).toBe('Something went wrong')
    await isOutdated()
    // The static renderer reads the server snapshot, which is the same flag.
    expect(html()).toContain('The CRM was updated. Reload to continue with the new version.')
    expect(html()).toContain('>Reload</button>')
    expect(html()).not.toContain('Something went wrong')
  })
})
