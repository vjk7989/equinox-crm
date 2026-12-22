import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement, type ComponentType } from 'react'
import { renderToPipeableStream } from 'react-dom/server'
import { Writable } from 'node:stream'
import { lazyPage, reloadOnStale, reloadOnce } from './lazyPage'

const tab = (options: { onLine?: boolean; storage?: object } = {}) => {
  const stored = new Map<string, string>()
  const reload = vi.fn()
  vi.stubGlobal('navigator', { onLine: options.onLine ?? true })
  vi.stubGlobal('location', { reload })
  vi.stubGlobal('sessionStorage', options.storage ?? { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value), removeItem: (key: string) => void stored.delete(key) })
  return reload
}
afterEach(() => vi.unstubAllGlobals())

const settled = (node: ReturnType<typeof createElement>) => new Promise<string>((resolve, reject) => {
  let html = ''
  const sink = new Writable({ write(chunk, _encoding, done) { html += chunk; done() }, final(done) { resolve(html); done() } })
  const stream = renderToPipeableStream(node, { onAllReady: () => void stream.pipe(sink), onError: reject })
})
const broken = (title: string) => lazyPage<object>(() => Promise.reject(new Error('404')), title)
const loadsOnce = async (Page: ComponentType<object>) => { void settled(createElement(Page, {})).catch(() => undefined); await new Promise(resolve => setImmediate(resolve)) }

describe('R1.1 reload guard', () => {
  it('two different failing chunks cause one reload in total', async () => {
    const reload = tab()
    await loadsOnce(broken('Tasks'))
    const html = await settled(createElement(broken('Bookings'), {}))
    expect(reload).toHaveBeenCalledTimes(1)
    expect(html).toContain('<b>Bookings</b>')
    expect(html).toContain('This page could not load.')
  })
  it('a page and a shell chunk share the one reload', async () => {
    const reload = tab()
    await loadsOnce(broken('Tasks'))
    expect(() => reloadOnStale(new Error('404'))).toThrow('404')
    expect(reload).toHaveBeenCalledTimes(1)
  })
  it('missing or throwing sessionStorage shows the error, never a reload', async () => {
    const reload = tab({ storage: { getItem: () => { throw new Error('blocked') } } })
    expect(await settled(createElement(broken('Tasks'), {}))).toContain('Retry')
    vi.stubGlobal('sessionStorage', undefined)
    expect(reloadOnce()).toBe(false)
    expect(reload).not.toHaveBeenCalled()
  })
  it('offline does not use up the reload, so it is still there once back online', () => {
    const reload = tab({ onLine: false })
    expect(reloadOnce()).toBe(false)
    vi.stubGlobal('navigator', { onLine: true })
    expect(reloadOnce()).toBe(true)
    expect(reload).toHaveBeenCalledTimes(1)
  })
  it('a chunk that loads renders with its props and never reloads', async () => {
    const reload = tab()
    const Page = lazyPage<{ name: string }>(() => Promise.resolve(({ name }) => createElement('p', null, name)), 'Tasks')
    expect(await settled(createElement(Page, { name: 'Asha' }))).toContain('Asha')
    expect(reload).not.toHaveBeenCalled()
  })
})
