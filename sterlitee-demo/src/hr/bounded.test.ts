import { beforeEach, describe, expect, it, vi } from 'vitest'

// A minimal hook runtime, enough to run the store hooks outside a browser.
const hooks = vi.hoisted(() => ({ slots: [] as unknown[], next: 0 }))
vi.mock('react', () => ({
  useState: (initial: unknown) => {
    const at = hooks.next++
    if (!(at in hooks.slots)) hooks.slots[at] = typeof initial === 'function' ? (initial as () => unknown)() : initial
    return [hooks.slots[at], (value: unknown) => { hooks.slots[at] = typeof value === 'function' ? (value as (current: unknown) => unknown)(hooks.slots[at]) : value }]
  },
  useEffect: (effect: () => void, deps: unknown[]) => {
    const at = hooks.next++
    if (String(hooks.slots[at]) === String(deps)) return
    hooks.slots[at] = deps
    effect()
  },
  useMemo: (make: () => unknown) => make(),
}))

type Constraint = [string, string, unknown]
const listened: Constraint[][] = []
const docsOf = (ids: string[]) => ({ docs: ids.map(id => ({ id, data: () => ({}) })) })
vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, name: string) => name,
  doc: vi.fn(),
  limit: vi.fn(),
  where: (...args: Constraint) => args,
  query: (_name: string, ...constraints: Constraint[]) => constraints,
  onSnapshot: (constraints: Constraint[], done: (snapshot: unknown) => void) => {
    listened.push(constraints)
    done(docsOf(constraints[0][0] === 'status' ? ['old-open', 'both'] : ['recent', 'both']))
    return () => {}
  },
}))
vi.mock('../firebase', () => ({ db: {} }))

const { useAllRequests, useLeaveRequests } = await import('./store')
const run = <TData>(hook: () => TData) => { hooks.next = 0; hook(); hooks.next = 0; return hook() }

beforeEach(() => { hooks.slots = []; listened.length = 0 })

describe('bounded request queries', () => {
  it('reads open requests of any age plus the last 12 months, each once', () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-22T00:00:00Z') })
    const live = run(() => useAllRequests(true))
    vi.useRealTimers()
    expect(listened).toEqual([[['status', '==', 'pending']], [['createdAt', '>=', Date.parse('2025-12-22T00:00:00Z')]]])
    expect(live.rows.map(row => row.id).sort()).toEqual(['both', 'old-open', 'recent'])
  })
  it('listens to nothing when disabled', () => {
    expect(run(() => useAllRequests(false)).rows).toEqual([])
    expect(listened).toEqual([])
  })
  it('keeps every leave request for balances', () => {
    run(() => useLeaveRequests())
    expect(listened).toEqual([[['type', '==', 'leave']]])
  })
})
