import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const MINUTE = 60_000
type Answer = (signal: AbortSignal) => Promise<Response>
const text = (body: string, init?: ResponseInit): Answer => async () => new Response(body, init)
const json = (body: unknown): Answer => text(JSON.stringify(body))
const after = (ms: number, answer: Answer): Answer => signal => new Promise((resolve, reject) => {
  signal.addEventListener('abort', () => reject(signal.reason))
  setTimeout(() => resolve(answer(signal)), ms)
})

let handlers: Map<string, Set<() => void>>
let page: { visibilityState: string }
let network: { onLine: boolean }
let answer: Answer
const fetched = vi.fn()
const fire = (name: string) => handlers.get(name)?.forEach(run => run())
const flush = () => vi.advanceTimersByTimeAsync(0)
const load = () => import('./release')

const open = (release: string | null) => {
  handlers = new Map()
  const on = (name: string, run: () => void) => { handlers.set(name, (handlers.get(name) ?? new Set()).add(run)) }
  const off = (name: string, run: () => void) => { handlers.get(name)?.delete(run) }
  const target = { addEventListener: on, removeEventListener: off }
  page = { visibilityState: 'visible' }
  network = { onLine: true }
  vi.stubGlobal('document', Object.assign(page, target, { querySelector: () => (release === null ? null : { content: release }) }))
  vi.stubGlobal('window', target)
  vi.stubGlobal('navigator', network)
}

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  fetched.mockReset()
  answer = json({ release: 'r1' })
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => { fetched(url, init); return answer(init.signal!) })
  // The real AbortSignal.timeout does not follow the fake clock.
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
    const control = new AbortController()
    setTimeout(() => control.abort(new Error('timed out')), ms)
    return control.signal
  })
  open('r1')
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers() })

describe('what version.json may answer', () => {
  it('a different id marks the tab outdated for good, even when the old id comes back', async () => {
    const { isOutdated } = await load()
    answer = json({ release: 'r2' })
    expect(await isOutdated()).toBe(true)
    answer = json({ release: 'r1' })
    expect(await isOutdated()).toBe(true)
    expect(fetched).toHaveBeenCalledTimes(1)
  })
  it.each<[string, Answer]>([
    ['the same id', json({ release: 'r1' })],
    ['the same id with other keys', json({ release: 'r1', built: 'later' })],
    ['index.html in its place', text('<!doctype html><meta name="release" content="r2">', { headers: { 'content-type': 'text/html' } })],
    ['an empty body', text('')],
    ['half a file', text('{"release":"r2')],
    ['an empty id', json({ release: '' })],
    ['a null id', json({ release: null })],
    ['a numeric id', json({ release: 2 })],
    ['a list', json(['r2'])],
    ['null', json(null)],
    ['a bare string', json('r2')],
    ['no connection', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['a server error page', text('Service unavailable', { status: 503 })],
  ])('%s is not a new release, and the next good answer still is', async (_name, given) => {
    const { isOutdated } = await load()
    answer = given
    expect(await isOutdated()).toBe(false)
    answer = json({ release: 'r2' })
    expect(await isOutdated()).toBe(true)
  })
  it('gives up after 2 seconds, not before, and says nothing about the release', async () => {
    const { isOutdated } = await load()
    answer = after(2001, json({ release: 'r2' }))
    const done = vi.fn()
    void isOutdated().then(done)
    await vi.advanceTimersByTimeAsync(1999)
    expect(done).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(done).toHaveBeenCalledWith(false)
    await vi.advanceTimersByTimeAsync(10_000)
    answer = after(1999, json({ release: 'r2' }))
    const second = isOutdated()
    await vi.advanceTimersByTimeAsync(1999)
    expect(await second).toBe(true)
  })
  it('is never answered from the browser cache', async () => {
    const { isOutdated } = await load()
    await isOutdated()
    expect(fetched).toHaveBeenCalledWith('./version.json', expect.objectContaining({ cache: 'no-store' }))
  })
  it.each([['no tag', null], ['an empty tag', '']])('a build with %s never asks and is never outdated', async (_name, release) => {
    open(release)
    answer = json({ release: 'r2' })
    const { isOutdated, releaseKnown, watchRelease } = await load()
    const stop = watchRelease()
    expect(releaseKnown()).toBe(false)
    fire('visibilitychange')
    await vi.advanceTimersByTimeAsync(60 * MINUTE)
    expect(await isOutdated()).toBe(false)
    expect(fetched).not.toHaveBeenCalled()
    stop()
  })
})

describe('an answer that may be reused', () => {
  it('for as long as the caller allows, and never without being asked to', async () => {
    const { isOutdated } = await load()
    await isOutdated()
    answer = json({ release: 'r2' })
    await vi.advanceTimersByTimeAsync(4999)
    expect(await isOutdated(5000)).toBe(false)
    expect(fetched).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(await isOutdated(5000)).toBe(true)
  })
  it('counts from the answer, not from the question, and waits for a read under way', async () => {
    const { isOutdated } = await load()
    answer = after(1500, json({ release: 'r1' }))
    void isOutdated()
    await vi.advanceTimersByTimeAsync(100)
    const joined = vi.fn()
    void isOutdated(5000).then(joined)
    await vi.advanceTimersByTimeAsync(1399)
    expect(joined).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(4901)
    expect(await isOutdated(5000)).toBe(false)
    expect(joined).toHaveBeenCalledWith(false)
    expect(fetched).toHaveBeenCalledTimes(1)
  })
})

describe('order of the callers', () => {
  it('callers that ask during and after a slow read carry on in the order they asked', async () => {
    const { isOutdated } = await load()
    const order: number[] = []
    answer = after(1500, json({ release: 'r1' }))
    void isOutdated().then(() => order.push(1))
    await vi.advanceTimersByTimeAsync(1499)
    void isOutdated().then(() => order.push(2))
    await vi.advanceTimersByTimeAsync(1)
    answer = json({ release: 'r1' })
    void isOutdated().then(() => order.push(3))
    await flush()
    expect(order).toEqual([1, 2, 3])
  })
})

describe('how often it reads', () => {
  it('a visible tab reads at most once in any ten minutes over a working day', async () => {
    const { watchRelease } = await load()
    const times: number[] = []
    fetched.mockImplementation(() => times.push(Date.now()))
    const stop = watchRelease()
    await vi.advanceTimersByTimeAsync(8 * 60 * MINUTE)
    expect(times.length).toBeGreaterThan(40)
    expect(Math.min(...times.slice(1).map((time, index) => time - times[index]))).toBeGreaterThanOrEqual(10 * MINUTE)
    stop()
  })
  it('switching back to the tab again and again reads at most once a minute', async () => {
    const { watchRelease } = await load()
    const times: number[] = []
    fetched.mockImplementation(() => times.push(Date.now()))
    const stop = watchRelease()
    for (let turn = 0; turn < 60; turn += 1) {
      page.visibilityState = 'hidden'
      fire('visibilitychange')
      await vi.advanceTimersByTimeAsync(4000)
      page.visibilityState = 'visible'
      fire('visibilitychange')
      await vi.advanceTimersByTimeAsync(3000)
    }
    stop()
    expect(times.length).toBeGreaterThan(3)
    expect(Math.min(...times.slice(1).map((time, index) => time - times[index]))).toBeGreaterThanOrEqual(MINUTE)
  })
  it('a return 59 seconds after the last read does not read, one after 61 seconds does', async () => {
    const { watchRelease } = await load()
    const stop = watchRelease()
    fire('visibilitychange')
    await vi.advanceTimersByTimeAsync(59_000)
    fire('visibilitychange')
    expect(fetched).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(2000)
    fire('visibilitychange')
    expect(fetched).toHaveBeenCalledTimes(2)
    stop()
  })
  it('a hidden tab reads nothing, and an outdated one never reads again', async () => {
    const { watchRelease } = await load()
    const stop = watchRelease()
    page.visibilityState = 'hidden'
    fire('visibilitychange')
    fire('vite:preloadError')
    await vi.advanceTimersByTimeAsync(5 * 60 * MINUTE)
    expect(fetched).not.toHaveBeenCalled()
    page.visibilityState = 'visible'
    answer = json({ release: 'r2' })
    fire('visibilitychange')
    await flush()
    expect(fetched).toHaveBeenCalledTimes(1)
    fire('visibilitychange')
    fire('vite:preloadError')
    await vi.advanceTimersByTimeAsync(5 * 60 * MINUTE)
    expect(fetched).toHaveBeenCalledTimes(1)
    stop()
  })
})
