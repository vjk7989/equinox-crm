import { beforeEach, describe, expect, it, vi } from 'vitest'

// A12: no DOM renderer is installed, so react is replaced with a state table and the hook is called directly.
const harness = vi.hoisted(() => ({ values: [] as unknown[], refs: [] as Array<{ current: unknown }>, stateIndex: 0, refIndex: 0 }))
vi.mock('react', () => ({
  useState: (initial: unknown) => {
    const slot = harness.stateIndex++
    if (!(slot in harness.values)) harness.values[slot] = initial
    return [harness.values[slot], (next: unknown) => { harness.values[slot] = next }]
  },
  useRef: (initial: unknown) => {
    const slot = harness.refIndex++
    if (!harness.refs[slot]) harness.refs[slot] = { current: initial }
    return harness.refs[slot]
  },
}))

const { SAVE_ERROR, useSubmit } = await import('./useSubmit')

const render = () => { harness.stateIndex = 0; harness.refIndex = 0; return useSubmit() }
const deferred = () => {
  let resolve!: () => void
  let reject!: (error: unknown) => void
  const promise = new Promise<void>((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

beforeEach(() => { harness.values = []; harness.refs = [] })

describe('useSubmit', () => {
  it('starts idle with no error', () => {
    expect(render()).toMatchObject({ busy: false, error: '' })
  })
  it('is busy while the action is in flight and idle after it resolves', async () => {
    const gate = deferred()
    const running = render().submit(() => gate.promise)
    expect(render().busy).toBe(true)
    gate.resolve()
    expect(await running).toBe(true)
    expect(render().busy).toBe(false)
  })
  it('a second submit while one is in flight is ignored and returns false', async () => {
    const gate = deferred()
    const action = vi.fn(() => gate.promise)
    const first = render().submit(action)
    const second = await render().submit(action)
    expect(second).toBe(false)
    expect(action).toHaveBeenCalledTimes(1)
    gate.resolve()
    await first
  })
  it('double submit in the same tick (same render, stale busy=false) still runs once', async () => {
    const view = render()
    const action = vi.fn(async () => undefined)
    const results = await Promise.all([view.submit(action), view.submit(action)])
    expect(action).toHaveBeenCalledTimes(1)
    expect(results.sort()).toEqual([false, true])
  })
  it('a rejection sets the error, clears busy and returns false; retry clears the error and can succeed', async () => {
    expect(await render().submit(async () => { throw new Error('offline') })).toBe(false)
    expect(render()).toMatchObject({ busy: false, error: SAVE_ERROR })
    const gate = deferred()
    const retry = render().submit(() => gate.promise)
    expect(render().error).toBe('')
    gate.resolve()
    expect(await retry).toBe(true)
    expect(render().error).toBe('')
  })
  it('a synchronous throw is handled like a rejection', async () => {
    expect(await render().submit(() => { throw new Error('sync') })).toBe(false)
    expect(render().error).toBe(SAVE_ERROR)
  })
  it('a rejection with a non-Error value (undefined) is still caught', async () => {
    expect(await render().submit(() => Promise.reject(undefined))).toBe(false)
    expect(render().busy).toBe(false)
  })
  it('after a failure a new submit is accepted (in-flight lock released)', async () => {
    await render().submit(async () => { throw new Error('x') })
    const action = vi.fn(async () => undefined)
    expect(await render().submit(action)).toBe(true)
    expect(action).toHaveBeenCalledTimes(1)
  })
  it('a synchronous action that returns void succeeds', async () => {
    expect(await render().submit(() => undefined)).toBe(true)
  })
})
