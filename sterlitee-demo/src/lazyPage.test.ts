import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToPipeableStream, renderToString } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { Writable } from 'node:stream'
import { lazyPage, reloadOnStale, reloadOnce, retryIfOnline } from './lazyPage'

const browser = (onLine = true) => {
  const stored = new Map<string, string>()
  const reload = vi.fn()
  vi.stubGlobal('navigator', { onLine })
  vi.stubGlobal('location', { reload })
  vi.stubGlobal('sessionStorage', { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value) })
  return reload
}
afterEach(() => vi.unstubAllGlobals())

const settled = (node: ReturnType<typeof createElement>) => new Promise<string>((resolve, reject) => {
  let html = ''
  const sink = new Writable({ write(chunk, _encoding, done) { html += chunk; done() }, final(done) { resolve(html); done() } })
  const stream = renderToPipeableStream(node, { onAllReady: () => void stream.pipe(sink), onError: reject })
})

describe('reloadOnce', () => {
  it('reloads for the first failed chunk only', () => {
    const reload = browser()
    expect(reloadOnce()).toBe(true)
    expect(reloadOnce()).toBe(false)
    expect(reload).toHaveBeenCalledTimes(1)
  })
  it('does not reload while offline', () => {
    const reload = browser(false)
    expect(reloadOnce()).toBe(false)
    expect(reload).not.toHaveBeenCalled()
  })
  it('does not reload when the guard cannot be stored', () => {
    const reload = browser()
    vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => { throw new Error('blocked') } })
    expect(reloadOnce()).toBe(false)
    expect(reload).not.toHaveBeenCalled()
  })
})

describe('later deploys and offline Retry', () => {
  it('reloads again when the stored build is not the running one', () => {
    const reload = browser()
    sessionStorage.setItem('chunk-reloaded', 'an-older-build.js')
    expect(reloadOnce()).toBe(true)
    expect(reloadOnce()).toBe(false)
    expect(reload).toHaveBeenCalledTimes(1)
  })
  it('Retry does nothing offline and says so to its caller', () => {
    browser(false)
    const retry = vi.fn()
    expect(retryIfOnline(retry)).toBe(false)
    expect(retry).not.toHaveBeenCalled()
    vi.stubGlobal('navigator', { onLine: true })
    expect(retryIfOnline(retry)).toBe(true)
    expect(retry).toHaveBeenCalledTimes(1)
  })
})

describe('reloadOnStale', () => {
  it('reloads for the first stale chunk, then hands the error to the error boundary', () => {
    const reload = browser()
    const pending = reloadOnStale(new Error('404'))
    expect(pending).toBeInstanceOf(Promise)
    expect(() => reloadOnStale(new Error('404'))).toThrow('404')
    expect(reload).toHaveBeenCalledTimes(1)
  })
  it.each(['main.tsx', 'App.tsx'])('%s guards every lazy() import', file => {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8')
    const lazies = source.match(/= lazy\(.*$/gm) ?? []
    expect(lazies.length).toBeGreaterThan(0)
    for (const line of lazies) expect(line).toContain('reloadOnStale')
  })
})

describe('lazyPage', () => {
  it('shows the top bar and a skeleton while the chunk loads', () => {
    const Page = lazyPage(() => new Promise<() => null>(() => {}), 'Tasks')
    const html = renderToString(createElement(Page, {}))
    expect(html).toContain('<b>Tasks</b>')
    expect(html).toContain('aria-busy')
  })

  it('after the one reload, a chunk that still fails shows the error with Retry', async () => {
    const reload = browser()
    reloadOnce()
    const Page = lazyPage<object>(() => Promise.reject(new Error('404')), 'Tasks')
    const html = await settled(createElement(Page, {}))
    expect(html).toContain('This page could not load.')
    expect(html).toContain('Retry')
    expect(reload).toHaveBeenCalledTimes(1)
  })
})
