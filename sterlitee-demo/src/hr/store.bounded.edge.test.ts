import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const hooks = vi.hoisted(() => ({ slots: [] as unknown[], next: 0 }))
vi.mock('react', () => ({
  useState: (initial: unknown) => {
    const at = hooks.next++
    if (!(at in hooks.slots)) hooks.slots[at] = typeof initial === 'function' ? (initial as () => unknown)() : initial
    return [hooks.slots[at], (value: unknown) => { hooks.slots[at] = typeof value === 'function' ? (value as (current: unknown) => unknown)(hooks.slots[at]) : value }]
  },
  useEffect: (effect: () => void | (() => void), deps: unknown[]) => {
    const at = hooks.next++
    const last = hooks.slots[at] as { deps: unknown[]; stop: void | (() => void) } | undefined
    if (last && last.deps.every((value, index) => value === deps[index])) return
    if (last?.stop) last.stop()
    hooks.slots[at] = { deps, stop: effect() }
  },
  useMemo: (make: () => unknown) => make(),
}))

type Constraint = [string, string, unknown]
type Listener = { by: string; since: unknown; push: (rows: Record<string, unknown>[]) => void; fail: (code: string) => void; open: boolean }
const listeners: Listener[] = []
vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, name: string) => name,
  doc: vi.fn(),
  limit: vi.fn(),
  where: (...args: Constraint) => args,
  query: (_name: string, ...constraints: Constraint[]) => constraints,
  onSnapshot: (constraints: Constraint[], done: (snapshot: unknown) => void, failed: (error: unknown) => void) => {
    const listener: Listener = {
      by: constraints[0][0], since: constraints[0][2], open: true,
      push: rows => done({ docs: rows.map(({ id, ...data }) => ({ id, data: () => data })) }),
      fail: code => failed({ code }),
    }
    listeners.push(listener)
    return () => { listener.open = false }
  },
}))
vi.mock('../firebase', () => ({ db: {} }))

const { useAllRequests, useLeaveRequests } = await import('./store')
const run = <TData>(hook: () => TData) => { hooks.next = 0; hook(); hooks.next = 0; return hook() }
const all = () => run(() => useAllRequests(true))
const on = (by: string) => listeners.find(listener => listener.by === by && listener.open)!

beforeEach(() => { hooks.slots = []; listeners.length = 0 })
afterEach(() => { vi.useRealTimers() })

describe('useAllRequests while requests change', () => {
  it('a request moving from pending to approved stays once, with the new status, whichever query reports first', () => {
    for (const order of [['createdAt', 'status'], ['status', 'createdAt']]) {
      hooks.slots = []; listeners.length = 0
      all()
      on('status').push([{ id: 'r1', status: 'pending' }])
      on('createdAt').push([{ id: 'r1', status: 'pending' }])
      expect(all().rows).toHaveLength(1)
      for (const by of order) {
        on(by).push(by === 'status' ? [] : [{ id: 'r1', status: 'approved' }])
        expect(all().rows).toHaveLength(1)
      }
      expect(all().rows).toEqual([{ id: 'r1', status: 'approved' }])
    }
  })
  it('an open request older than a year is listed and leaves only when decided', () => {
    all()
    on('createdAt').push([])
    on('status').push([{ id: 'ancient', status: 'pending', createdAt: 1 }])
    expect(all().rows.map(row => row.id)).toEqual(['ancient'])
    on('status').push([])
    expect(all().rows).toEqual([])
  })
  it('is loading until both queries answered', () => {
    expect(all().loading).toBe(true)
    on('status').push([])
    expect(all().loading).toBe(true)
    on('createdAt').push([])
    expect(all().loading).toBe(false)
  })
  it('one failing query reports the error and keeps the rows of the other', () => {
    all()
    on('status').push([{ id: 'open' }])
    on('createdAt').fail('permission-denied')
    expect(all()).toMatchObject({ error: 'Not permitted', loading: false, rows: [{ id: 'open' }] })
  })
  it('keeps one pair of listeners as time passes, and closes both when disabled', () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-22T00:00:00Z') })
    all()
    vi.setSystemTime(Date.parse('2026-12-23T00:00:00Z'))
    all()
    expect(listeners).toHaveLength(2)
    run(() => useAllRequests(false))
    expect(listeners.map(listener => listener.open)).toEqual([false, false])
  })
  it('on 29 February the window still covers a full year', () => {
    vi.useFakeTimers({ now: Date.parse('2028-02-29T06:00:00Z') })
    all()
    expect(on('createdAt').since as number).toBeLessThanOrEqual(Date.parse('2027-03-01T06:00:00Z'))
  })
})

describe('useLeaveRequests', () => {
  it('keeps leave asked for more than a year ago', () => {
    run(() => useLeaveRequests())
    on('type').push([{ id: 'booked-early', type: 'leave', status: 'approved', createdAt: 1 }])
    expect(run(() => useLeaveRequests()).rows.map(row => row.id)).toEqual(['booked-early'])
    expect(listeners).toHaveLength(1)
  })
})
