// DS-A5 edge cases: note delete with a 7 s Undo toast (RecordWorkspace) and the Dialog close paths that replaced `.ov`.
// No jsdom: React's hooks are swapped for a tiny slot runtime so useRecordActivity and Dialog run as plain functions.
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const rt = vi.hoisted(() => ({ slots: [] as unknown[], i: 0, effects: [] as (() => unknown)[] }))
vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>()
  const useState = (init: unknown) => {
    const k = rt.i++
    if (!(k in rt.slots)) rt.slots[k] = typeof init === 'function' ? (init as () => unknown)() : init
    return [rt.slots[k], (next: unknown) => { rt.slots[k] = typeof next === 'function' ? (next as (v: unknown) => unknown)(rt.slots[k]) : next }]
  }
  const useRef = (init: unknown) => {
    const k = rt.i++
    if (!(k in rt.slots)) rt.slots[k] = { current: init }
    return rt.slots[k]
  }
  const useCallback = (fn: unknown) => { rt.i++; return fn }
  const useMemo = (fn: () => unknown) => { rt.i++; return fn() }
  const useEffect = (fn: () => unknown) => { rt.i++; rt.effects.push(fn) }
  const hooks = { useState, useRef, useCallback, useMemo, useEffect }
  return { ...actual, ...hooks, default: { ...actual, ...hooks } }
})

vi.mock('../firebase', () => ({ storage: {}, db: {}, auth: { currentUser: { email: 'me@x.com' } }, functions: {} }))
const notify = vi.hoisted(() => vi.fn())
vi.mock('./context', async importOriginal => ({
  ...(await importOriginal<object>()),
  useCrm: () => ({ notify, user: { email: 'me@x.com', name: 'Me' } }),
}))
vi.mock('./recordConfig', async importOriginal => ({ ...(await importOriginal<object>()), useRecordControls: () => ({ canWrite: true }) }))
const api = vi.hoisted(() => ({ listActivities: vi.fn(), removeActivity: vi.fn() }))
vi.mock('../auth/leadActivities', async importOriginal => ({ ...(await importOriginal<object>()), listActivities: api.listActivities, removeActivity: api.removeActivity }))

const { useRecordActivity } = await import('./RecordWorkspace')
const { Dialog } = await import('../ui/Dialog')

type Note = { id: string; kind: 'note'; body: string; at: string }
const note = (id: string, at = '2026-12-01T10:00:00Z'): Note => ({ id, kind: 'note', body: id, at })
const record = { id: 'L1', name: 'Asha' }
const config = { singular: 'Lead', module: 'leads', titleKey: 'name' }
const render = () => { rt.i = 0; rt.effects = []; return useRecordActivity(record as never, config as never) }
const ids = () => render().items.map(item => item.id)
const undoOf = (call = notify.mock.calls.length - 1) => (notify.mock.calls[call][1] as { label: string; run: () => void; ms?: number })
const deferred = <T,>() => { let resolve!: (value: T) => void; const promise = new Promise<T>(r => { resolve = r }); return { promise, resolve } }

async function loaded(notes: Note[] = [note('n1'), note('n2'), note('n3')]) {
  api.listActivities.mockResolvedValue({ ok: true, data: notes })
  await render().reload()
  expect(ids()).toEqual(notes.map(item => item.id))
}

beforeEach(() => {
  rt.slots = []
  vi.useFakeTimers()
  notify.mockReset()
  api.listActivities.mockReset()
  api.removeActivity.mockReset().mockResolvedValue({ ok: true, data: undefined })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('note delete: Undo window (AC 1)', () => {
  it('delete hides the note at once and offers Undo in the toast', async () => {
    await loaded()
    render().remove('n2')
    expect(ids()).toEqual(['n1', 'n3'])
    expect(notify).toHaveBeenCalledWith('Note deleted', expect.objectContaining({ label: 'Undo' }))
    expect(api.removeActivity).not.toHaveBeenCalled()
  })

  it('Undo inside the window restores the note and the server delete never runs', async () => {
    await loaded()
    render().remove('n2')
    await vi.advanceTimersByTimeAsync(6999)
    undoOf().run()
    expect(ids()).toContain('n2')
    await vi.advanceTimersByTimeAsync(10000)
    expect(api.removeActivity).not.toHaveBeenCalled()
  })

  it('boundary: 1 ms before 7 s nothing is deleted; at 7 s it is deleted exactly once', async () => {
    await loaded()
    render().remove('n1')
    await vi.advanceTimersByTimeAsync(6999)
    expect(api.removeActivity).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(api.removeActivity).toHaveBeenCalledTimes(1)
    expect(api.removeActivity).toHaveBeenCalledWith('n1')
    await vi.advanceTimersByTimeAsync(30000)
    expect(api.removeActivity).toHaveBeenCalledTimes(1)
  })

  // BUG RecordWorkspace.tsx:113 - an action toast stays 8 s (useSharedDocuments.ts:19 TOAST_ACTION_MS) but the delete runs at 7 s.
  // Undo tapped in that last second re-adds the local copy of a note the server already deleted; the next poll drops it again.
  // Fix: make restore() a no-op once the delete has started (check pendingRemoval first), or set UNDO_MS = TOAST_ACTION_MS.
  it('Undo tapped after the window has closed does not bring a deleted note back', async () => {
    await loaded()
    render().remove('n1')
    await vi.advanceTimersByTimeAsync(7500)
    undoOf().run()
    expect(ids()).not.toContain('n1')
  })

  it('the Undo toast stays exactly as long as the Undo window, and the toast timer honours it', async () => {
    await loaded()
    render().remove('n1')
    expect(undoOf().ms).toBe(7000)
    expect(readFileSync(new URL('../auth/useSharedDocuments.ts', import.meta.url), 'utf8')).toContain('action.ms ?? TOAST_ACTION_MS')
  })

  it('two quick deletes in a row: both leave the list, each is deleted once', async () => {
    await loaded()
    render().remove('n1')
    render().remove('n2')
    expect(ids()).toEqual(['n3'])
    await vi.advanceTimersByTimeAsync(7000)
    expect(api.removeActivity.mock.calls.map(call => call[0]).sort()).toEqual(['n1', 'n2'])
  })

  it('two quick deletes, Undo on the first only keeps the first', async () => {
    await loaded()
    render().remove('n1')
    render().remove('n2')
    undoOf(0).run()
    expect(ids()).toEqual(['n1', 'n3'])
    await vi.advanceTimersByTimeAsync(7000)
    expect(api.removeActivity.mock.calls.map(call => call[0])).toEqual(['n2'])
  })

  // BUG RecordWorkspace.tsx:115 - the timer is not cancelled by Undo and is keyed only by note id. Delete, Undo, delete again:
  // the first timer still fires 7 s after the FIRST delete, so the second Undo window is cut short.
  // Fix: keep a Map<id, timeout> in a ref; restore() calls clearTimeout(timers.get(id)), and remove() clears any old timer before starting a new one.
  it('delete, Undo, delete again: the second delete gets its own full 7 s window', async () => {
    await loaded()
    render().remove('n1')
    await vi.advanceTimersByTimeAsync(2000)
    undoOf().run()
    await vi.advanceTimersByTimeAsync(1000)
    render().remove('n1') // t = 3 s
    await vi.advanceTimersByTimeAsync(4000) // t = 7 s, only 4 s into the second window
    expect(api.removeActivity).not.toHaveBeenCalled()
  })

  // BUG RecordWorkspace.tsx:115 (same cause): Undo tapped inside the second window still loses the note on the server,
  // while restore() shows it again locally until the next poll removes it - silent loss.
  it('delete, Undo, delete, Undo: the note is never deleted on the server', async () => {
    await loaded()
    render().remove('n1')
    await vi.advanceTimersByTimeAsync(2000)
    undoOf().run()
    await vi.advanceTimersByTimeAsync(1000)
    render().remove('n1')
    await vi.advanceTimersByTimeAsync(5000) // t = 8 s, inside the second window
    undoOf().run()
    await vi.advanceTimersByTimeAsync(20000)
    expect(api.removeActivity).not.toHaveBeenCalled()
  })

  it('a failed delete puts the note back and says so', async () => {
    await loaded()
    api.removeActivity.mockResolvedValue({ ok: false, error: 'offline' })
    render().remove('n2')
    await vi.advanceTimersByTimeAsync(7000)
    expect(ids()).toContain('n2')
    expect(notify).toHaveBeenLastCalledWith("Couldn't delete the note: offline")
  })

  it('removing an id that is not in the list does nothing (no toast, no timer)', async () => {
    await loaded()
    render().remove('ghost')
    expect(notify).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(7000)
    expect(api.removeActivity).not.toHaveBeenCalled()
  })

  it('empty list: remove is a no-op', async () => {
    await loaded([])
    render().remove('n1')
    await vi.advanceTimersByTimeAsync(7000)
    expect(api.removeActivity).not.toHaveBeenCalled()
  })
})

describe('note delete: unmount before 7 s (AC 1)', () => {
  const mountAndUnmount = async () => {
    vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() })
    vi.stubGlobal('document', { visibilityState: 'visible' })
    await loaded()
    render()
    const cleanups = rt.effects.map(effect => effect()).filter((c): c is () => void => typeof c === 'function')
    render().remove('n1')
    cleanups.forEach(cleanup => cleanup()) // user navigates away at t = 0
  }

  it('the delete still happens after the user leaves the record (no silent resurrection)', async () => {
    await mountAndUnmount()
    await vi.advanceTimersByTimeAsync(7000)
    expect(api.removeActivity).toHaveBeenCalledTimes(1)
    expect(api.removeActivity).toHaveBeenCalledWith('n1')
  })

  it('Undo from the app-level toast after leaving still cancels the delete', async () => {
    await mountAndUnmount()
    undoOf().run()
    await vi.advanceTimersByTimeAsync(7000)
    expect(api.removeActivity).not.toHaveBeenCalled()
  })

  it('a delete that fails after leaving is reported, not lost silently', async () => {
    await mountAndUnmount()
    api.removeActivity.mockResolvedValue({ ok: false, error: 'denied' })
    await vi.advanceTimersByTimeAsync(7000)
    expect(notify).toHaveBeenLastCalledWith("Couldn't delete the note: denied")
  })
})

describe('note delete vs the timeline poll (AC 1)', () => {
  it('a poll inside the window does not resurrect the pending note', async () => {
    await loaded()
    render().remove('n1')
    await vi.advanceTimersByTimeAsync(3000)
    await render().reload() // server still has n1
    expect(ids()).toEqual(['n2', 'n3'])
  })

  it('polls never trigger a second server delete', async () => {
    await loaded()
    render().remove('n1')
    await render().reload()
    await vi.advanceTimersByTimeAsync(7000)
    await render().reload()
    await vi.advanceTimersByTimeAsync(20000)
    expect(api.removeActivity).toHaveBeenCalledTimes(1)
  })

  // BUG RecordWorkspace.tsx:118 - pendingRemoval drops the id as soon as removeActivity resolves. A poll that was already in flight
  // (sent before the delete committed) answers afterwards with the note, and it reappears until the next poll 10 s later.
  // Fix: keep a `removed` tombstone set (filtered in reload) for one poll cycle after a successful delete, or ignore list results that started before the delete finished.
  it('a poll in flight while the delete commits does not show the deleted note again', async () => {
    await loaded()
    render().remove('n1')
    const del = deferred<{ ok: true; data: undefined }>()
    api.removeActivity.mockReturnValue(del.promise)
    await vi.advanceTimersByTimeAsync(7000)
    const list = deferred<{ ok: true; data: Note[] }>()
    api.listActivities.mockReturnValue(list.promise)
    const polling = render().reload()
    del.resolve({ ok: true, data: undefined })
    await Promise.resolve(); await Promise.resolve()
    list.resolve({ ok: true, data: [note('n1'), note('n2'), note('n3')] })
    await polling
    expect(ids()).not.toContain('n1')
  })
})

describe('Dialog close paths (AC 2)', () => {
  const press = (tree: { props: { children: unknown[] } }, key: string) => (tree.props.children[0] as { props: { onKeyDown: (e: unknown) => void } }).props.onKeyDown({ key, stopPropagation: () => undefined, shiftKey: false })
  const run = (props: Record<string, unknown>) => { rt.i = 0; return Dialog({ title: 'T', children: 'body', ...props } as never) as unknown as { props: { children: unknown[] } } }

  it('Escape on a changed form asks "Discard changes?" instead of closing', () => {
    const onClose = vi.fn()
    press(run({ onClose, dirty: true }), 'Escape')
    expect(onClose).not.toHaveBeenCalled()
    expect(run({ onClose, dirty: true }).props.children[1]).toBeTruthy()
  })

  it('Escape with dirty={false} closes at once - so a form passing dirty={false} loses typed text', () => {
    const onClose = vi.fn()
    press(run({ onClose, dirty: false }), 'Escape')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('Escape while busy does nothing', () => {
    const onClose = vi.fn()
    press(run({ onClose, dirty: false, busy: true }), 'Escape')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('a function footer gets requestClose, which asks on a changed form', () => {
    const onClose = vi.fn()
    let requestClose: () => void = () => undefined
    run({ onClose, dirty: true, footer: (rc: () => void) => { requestClose = rc; return null } })
    requestClose()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('other keys do not close', () => {
    const onClose = vi.fn()
    press(run({ onClose, dirty: false }), 'Enter')
    expect(onClose).not.toHaveBeenCalled()
  })
})
