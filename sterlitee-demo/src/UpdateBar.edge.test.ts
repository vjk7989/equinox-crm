import type { ReactElement, ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// A small stand-in for React's hooks, so the bar runs with its effects and timers.
type Slot = { value?: unknown; deps?: unknown[]; cleanup?: (() => void) | void }
const host = vi.hoisted(() => ({ slots: [] as Slot[], index: 0, effects: [] as (() => void)[], dirty: false }))
const slot = (): Slot => (host.slots[host.index++] ??= {})
vi.mock('react', async original => ({
  ...(await original<object>()),
  useState: (initial: unknown) => {
    const own = slot()
    if (!('value' in own)) own.value = initial
    return [own.value, (next: unknown) => { own.value = next; host.dirty = true }]
  },
  useEffect: (run: () => (() => void) | void, deps?: unknown[]) => {
    const own = slot()
    if (own.deps && deps && deps.every((item, index) => Object.is(item, own.deps![index]))) return
    own.deps = deps
    host.effects.push(() => { own.cleanup?.(); own.cleanup = run() })
  },
  useSyncExternalStore: (subscribe: (run: () => void) => () => void, get: () => unknown) => {
    const own = slot()
    own.cleanup ??= subscribe(() => { host.dirty = true })
    return get()
  },
}))

const MINUTE = 60_000
let release = 'r1'
let live = 'r1'
let handlers: Map<string, Set<() => void>>
const reload = vi.fn()
const reads = vi.fn()

const mount = async () => {
  const { UpdateBar } = await import('./UpdateBar')
  let shown: ReactNode = null
  const render = () => {
    do {
      host.dirty = false
      host.index = 0
      shown = UpdateBar()
      host.effects.splice(0).forEach(run => run())
    } while (host.dirty)
    return shown as ReactElement<{ children: ReactElement }> | null
  }
  render()
  // UpdateBar > UpdateNotice > Banner
  const banner = () => {
    const notice = render()?.props.children as ReactElement<{ onLater: () => void }> | undefined
    return notice && (notice.type as (props: object) => ReactElement<{ action: { label: string; onClick: () => void }; second: { label: string; onClick: () => void }; children: string }>)(notice.props).props
  }
  return { banner, close: () => host.slots.forEach(own => own.cleanup?.()) }
}
const minutes = async (count: number) => { await vi.advanceTimersByTimeAsync(count * MINUTE) }

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  Object.assign(host, { slots: [], index: 0, effects: [], dirty: false })
  release = 'r1'
  live = 'r1'
  reload.mockReset()
  reads.mockReset()
  handlers = new Map()
  const target = {
    addEventListener: (name: string, run: () => void) => { handlers.set(name, (handlers.get(name) ?? new Set()).add(run)) },
    removeEventListener: (name: string, run: () => void) => { handlers.get(name)?.delete(run) },
  }
  vi.stubGlobal('document', { ...target, visibilityState: 'visible', querySelector: () => (release ? { content: release } : null) })
  vi.stubGlobal('window', target)
  vi.stubGlobal('navigator', { onLine: true })
  vi.stubGlobal('location', { reload })
  vi.stubGlobal('fetch', async () => { reads(); return new Response(JSON.stringify({ release: live })) })
})
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

describe('the update bar', () => {
  it('stays away while the tab is current, then offers Reload and Later', async () => {
    const bar = await mount()
    await minutes(60)
    expect(bar.banner()).toBeUndefined()
    live = 'r2'
    await minutes(11)
    expect([bar.banner()?.action.label, bar.banner()?.second.label]).toEqual(['Reload', 'Later'])
    bar.close()
  })
  it('Later hides it for 30 minutes, not 29, each time, and reads nothing meanwhile', async () => {
    live = 'r2'
    const bar = await mount()
    await minutes(1)
    const before = reads.mock.calls.length
    for (let turn = 0; turn < 3; turn += 1) {
      bar.banner()!.second.onClick()
      expect(bar.banner()).toBeUndefined()
      await vi.advanceTimersByTimeAsync(30 * MINUTE - 1)
      expect(bar.banner()).toBeUndefined()
      await vi.advanceTimersByTimeAsync(1)
      expect(bar.banner()).toBeDefined()
    }
    expect(reads).toHaveBeenCalledTimes(before)
    bar.close()
  })
  it('a third release while hidden does not bring it back early', async () => {
    live = 'r2'
    const bar = await mount()
    await minutes(1)
    bar.banner()!.second.onClick()
    bar.banner()
    live = 'r3'
    handlers.get('visibilitychange')?.forEach(run => run())
    await minutes(20)
    expect(bar.banner()).toBeUndefined()
    bar.close()
  })
  it('never reloads by itself, and a reloaded tab on the new release shows no bar', async () => {
    live = 'r2'
    const bar = await mount()
    await minutes(8 * 60)
    expect(reload).not.toHaveBeenCalled()
    bar.banner()!.action.onClick()
    expect(reload).toHaveBeenCalledTimes(1)
    bar.close()

    vi.resetModules()
    Object.assign(host, { slots: [], index: 0, effects: [], dirty: false })
    release = 'r2'
    const again = await mount()
    await minutes(60)
    expect(again.banner()).toBeUndefined()
    expect(reload).toHaveBeenCalledTimes(1)
    again.close()
  })
  it('leaves no listener or timer behind after sign-out', async () => {
    live = 'r2'
    const bar = await mount()
    await minutes(1)
    bar.banner()!.second.onClick()
    bar.banner()
    bar.close()
    expect([...handlers.values()].reduce((sum, set) => sum + set.size, 0)).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })
})
