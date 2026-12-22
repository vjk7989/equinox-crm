import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Access, Plan, Subscription } from '../data/crmCollections'
import { RECORD_STORES, type RecordId, type RecordsDoc } from '../data/records'
import { pageNeeds } from '../data/pageNeeds'

// The repo has no DOM renderer, so the hook runs on a small stand-in for React's hooks: state, refs and effects in commit order.
const runtime = vi.hoisted(() => {
  type Cell = { value?: unknown; set?: unknown; deps?: unknown[]; cleanup?: (() => void) | void; effect?: () => (() => void) | void }
  let cells: Cell[] = []
  let cursor = 0
  let dirty = false
  let queued: Cell[] = []
  const changed = (before: unknown[] | undefined, after: unknown[] | undefined) => !before || !after || before.length !== after.length || before.some((item, index) => !Object.is(item, after[index]))
  const next = () => (cells[cursor++] ??= {})
  return {
    reset: () => { cells = []; cursor = 0; dirty = false; queued = [] },
    isDirty: () => dirty,
    render: <TResult,>(body: () => TResult): TResult => { cursor = 0; dirty = false; return body() },
    commit: () => {
      const ready = queued
      queued = []
      ready.forEach(cell => { cell.cleanup?.(); cell.cleanup = undefined })
      ready.forEach(cell => { cell.cleanup = cell.effect?.() })
    },
    unmount: () => cells.forEach(cell => { cell.cleanup?.(); cell.cleanup = undefined }),
    replayEffects: () => cells.filter(cell => cell.effect).forEach(cell => { cell.cleanup = cell.effect?.() }),
    hooks: {
      useState: (initial: unknown) => {
        const cell = next()
        if (!('value' in cell)) {
          cell.value = typeof initial === 'function' ? (initial as () => unknown)() : initial
          cell.set = (update: unknown) => {
            const value = typeof update === 'function' ? (update as (previous: unknown) => unknown)(cell.value) : update
            if (!Object.is(value, cell.value)) { cell.value = value; dirty = true }
          }
        }
        return [cell.value, cell.set]
      },
      useRef: (initial: unknown) => { const cell = next(); if (!('value' in cell)) cell.value = { current: initial }; return cell.value },
      useCallback: (callback: unknown, deps: unknown[]) => { const cell = next(); if (changed(cell.deps, deps)) { cell.value = callback; cell.deps = deps } return cell.value },
      useEffect: (effect: Cell['effect'], deps?: unknown[]) => { const cell = next(); if (changed(cell.deps, deps)) { cell.effect = effect; cell.deps = deps; if (!queued.includes(cell)) queued.push(cell) } },
    },
  }
})

type Listener = Subscription & { emit: (rows: object[]) => void; fail: () => void; open: boolean }
const remote = vi.hoisted(() => ({
  listeners: [] as Listener[],
  writes: [] as Array<{ id: string; plan: Plan }>,
  setAccess: (() => undefined) as (access: Access) => void,
  writeResult: (() => Promise.resolve()) as (id: string) => Promise<void>,
  email: 'one@sterlitee.com' as string | null,
  healthy: false,
  focus: () => undefined as void,
}))

vi.mock('react', async original => ({ ...(await original<object>()), ...runtime.hooks }))
vi.mock('../firebase', () => ({ db: {}, auth: { get currentUser() { return remote.email ? { email: remote.email } : null } }, storage: {}, functions: {} }))
vi.mock('./activityLog', () => ({ flushQueuedEvents: () => Promise.resolve(), logEvent: () => undefined, logAudit: () => undefined }))
vi.mock('./sharedStore', () => ({
  loadAll: (ids: readonly string[]) => Promise.resolve(remote.healthy ? { ok: true, docs: Object.fromEntries(ids.map(id => [id, { ok: true, doc: {}, version: '1' }])) } : { ok: false }),
  saveDocument: () => Promise.resolve('saved'),
  withTimeout: (work: Promise<unknown>) => work,
  getLastSyncError: () => '',
}))
vi.mock('../data/crmCollections', async original => ({
  ...(await original<typeof import('../data/crmCollections')>()),
  watchAccess: (_email: string, onAccess: (access: Access) => void) => { remote.setAccess = onAccess; return () => { remote.setAccess = () => undefined } },
  subscribeRecords: (subscription: Subscription, onDoc: (doc: RecordsDoc) => void, onError: (error: unknown) => void) => {
    const listener: Listener = { ...subscription, open: true, emit: rows => { if (listener.open) onDoc(RECORD_STORES[subscription.id].fromRemote({ added: rows })) }, fail: () => { if (listener.open) onError(new Error('permission-denied')) } }
    remote.listeners.push(listener)
    return () => { listener.open = false }
  },
  writePlan: (id: string, plan: Plan) => { remote.writes.push({ id, plan }); return remote.writeResult(id) },
}))

import { useSharedDocuments } from './useSharedDocuments'

type Hook = ReturnType<typeof useSharedDocuments>
let hook: Hook
let needs: readonly RecordId[] = []

const renderAll = () => {
  let rounds = 0
  do {
    do {
      if (++rounds > 50) throw new Error('render loop')
      hook = runtime.render(() => { const value = useSharedDocuments(); value.need(needs); return value })
    } while (runtime.isDirty())
    runtime.commit()
  } while (runtime.isDirty())
}
const settle = async () => { for (let step = 0; step < 5; step++) { await new Promise(resolve => setImmediate(resolve)); renderAll() } }
const open = async (page: string) => { needs = pageNeeds(page); renderAll(); await settle() }
const act = async (change: () => void) => { change(); renderAll(); await settle() }
const role = (name: string, extra: Partial<Access> = {}): Access => ({ email: 'one@sterlitee.com', role: name, ownOnlyRoles: ['executive'], crmReadRoles: ['admin', 'manager', 'executive', 'accounts'], ...extra })
const live = (id?: RecordId) => remote.listeners.filter(listener => listener.open && (!id || listener.id === id))
const emitAll = (rows: Partial<Record<RecordId, object[]>> = {}) => act(() => live().forEach(listener => listener.emit(rows[listener.id] ?? [])))
const lead = (id: string, extra: object = {}) => ({ id, name: `Lead ${id}`, phone: '9876543210', status: 'new', ...extra })
const rowsShown = (id: RecordId) => (RECORD_STORES[id].merge(hook.data[id]) as Array<{ id: string }>).map(row => row.id)
const patchLead = (id: string, changes: object) => hook.update('leads', doc => RECORD_STORES.leads.patch(doc, id, changes as never) as never)
const outcome = async (work: Promise<void>) => { let state = 'waiting'; work.then(() => { state = 'saved' }, () => { state = 'rejected' }); await settle(); return () => state }

const mount = () => { runtime.reset(); renderAll() }

beforeEach(() => {
  remote.listeners = []
  remote.writes = []
  remote.writeResult = () => Promise.resolve()
  remote.email = 'one@sterlitee.com'
  remote.healthy = false
  needs = []
  vi.stubGlobal('window', { addEventListener: (name: string, handler: () => void) => { if (name === 'focus') remote.focus = handler }, removeEventListener: () => undefined })
  vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: () => undefined, removeEventListener: () => undefined })
  mount()
})
afterEach(() => { runtime.unmount(); vi.unstubAllGlobals() })

describe('R1.3 subscriptions', () => {
  it('opens nothing on a page that needs nothing, and is not loading', async () => {
    await act(() => remote.setAccess(role('admin')))
    await open('bookings')
    expect(remote.listeners).toEqual([])
    expect(hook.loading(pageNeeds('bookings'))).toBe(false)
  })
  it('opens the five lead collections together, and payments only when a page asks', async () => {
    await act(() => remote.setAccess(role('admin')))
    await open('leads')
    expect(live().map(item => item.id).sort()).toEqual(['deals', 'inventory', 'leads', 'tasks', 'visits'])
    await emitAll()
    await open('payments')
    expect(live('payments')).toHaveLength(1)
    expect(remote.listeners).toHaveLength(6)
    expect(hook.loading(pageNeeds('payments'))).toBe(true)
    expect(hook.loading(pageNeeds('leads'))).toBe(false)
  })
  it('quick moves between pages never open a collection twice or close one', async () => {
    await act(() => remote.setAccess(role('admin')))
    for (const page of ['leads', 'bookings', 'payments', 'hr-performance', 'dashboard', 'my-hr', 'leads']) { needs = pageNeeds(page); renderAll() }
    await settle()
    expect(remote.listeners).toHaveLength(6)
    expect(live()).toHaveLength(6)
  })
  it('pages asked for before the role is known open once it arrives', async () => {
    await open('leads')
    await open('payments')
    expect(remote.listeners).toEqual([])
    expect(hook.loading(pageNeeds('leads'))).toBe(true)
    await act(() => remote.setAccess(role('admin')))
    expect(live()).toHaveLength(6)
  })
  it('keeps own-only filters, and never opens payments for an executive', async () => {
    await act(() => remote.setAccess(role('executive')))
    await open('dashboard')
    expect(live().filter(item => item.id !== 'inventory').map(item => item.ownEmail)).toEqual(Array(4).fill('one@sterlitee.com'))
    expect(live('payments')).toEqual([])
    await emitAll()
    expect(hook.loading(pageNeeds('dashboard'))).toBe(false)
  })
  it('an identical access update does not reopen anything', async () => {
    await act(() => remote.setAccess(role('admin')))
    await open('leads')
    await act(() => remote.setAccess(role('admin')))
    expect(remote.listeners).toHaveLength(5)
  })
  it('a change to own-only reopens the four filtered collections, keeps units, and loads again', async () => {
    await act(() => remote.setAccess(role('admin')))
    await open('leads')
    await emitAll()
    await act(() => remote.setAccess(role('executive')))
    expect(live()).toHaveLength(5)
    expect(remote.listeners).toHaveLength(9)
    expect(live('leads')[0].ownEmail).toBe('one@sterlitee.com')
    expect(hook.loading(['leads'])).toBe(true)
    expect(hook.loading(['inventory'])).toBe(false)
  })
  it('strict-mode effect replay leaves one live listener per collection', async () => {
    await act(() => remote.setAccess(role('admin')))
    await open('leads')
    await act(() => { runtime.unmount(); runtime.replayEffects() })
    expect(live()).toHaveLength(5)
  })
  it('a role that loses a collection stops listening and no longer holds its rows', async () => {
    await act(() => remote.setAccess(role('accounts')))
    await open('payments')
    await emitAll({ payments: [{ id: 'P1', customer: 'Asha', amount: 5, paid: 0, status: 'Due', due: '2026-12-01' }] })
    expect(rowsShown('payments')).toEqual(['P1'])
    await act(() => remote.setAccess(role('hr')))
    expect(live('payments')).toEqual([])
    expect(rowsShown('payments')).toEqual([])
  })
  it('a collection whose listener failed is opened again when access changes to a role that may read it', async () => {
    await act(() => remote.setAccess(role('accounts')))
    await open('leads')
    await act(() => live('leads')[0].fail())
    await act(() => remote.setAccess(role('manager')))
    await act(() => live('leads')[0].emit([lead('L1')]))
    expect(remote.listeners.filter(item => item.id === 'leads')).toHaveLength(2)
  })
})

describe('R1.3 sign-out and sign-in in one tab', () => {
  it('closes every listener and carries neither rows nor collections to the next person', async () => {
    await act(() => remote.setAccess(role('admin')))
    await open('dashboard')
    await emitAll({ leads: [lead('L1')] })
    runtime.unmount()
    expect(live()).toEqual([])
    needs = []
    remote.email = 'two@sterlitee.com'
    mount()
    await act(() => remote.setAccess(role('executive', { email: 'two@sterlitee.com' })))
    expect(live()).toEqual([])
    expect(rowsShown('leads')).toEqual([])
    await open('leads')
    expect(live('leads')[0].ownEmail).toBe('two@sterlitee.com')
  })
  it('a waiting write is not sent after sign-out, and its caller is told', async () => {
    await act(() => remote.setAccess(role('admin')))
    const state = await outcome(patchLead('L1', { city: 'Pune' }))
    const old = live('leads')[0]
    runtime.unmount()
    old.emit([lead('L1')])
    await new Promise(resolve => setImmediate(resolve))
    expect(remote.writes).toEqual([])
    expect(state()).toBe('rejected')
  })
})

describe('R1.3 writes before the first snapshot', () => {
  it('opens the collection, waits, then plans against the real rows', async () => {
    await act(() => remote.setAccess(role('admin')))
    const state = await outcome(patchLead('L1', { city: 'Pune' }))
    expect(live('leads')).toHaveLength(1)
    expect(state()).toBe('waiting')
    expect(remote.writes).toEqual([])
    await act(() => live('leads')[0].emit([lead('L1'), lead('L2')]))
    expect(state()).toBe('saved')
    expect(remote.writes).toHaveLength(1)
    expect(remote.writes[0].plan).toMatchObject({ creates: [], deletes: [], updates: [{ docId: 'L1', fields: { city: 'Pune' } }] })
    expect(rowsShown('leads')).toEqual(['L1', 'L2'])
  })
  it('several waiting writes run once each, in the order they were made', async () => {
    await act(() => remote.setAccess(role('admin')))
    const work = ['Pune', 'Goa', 'Surat'].map(city => patchLead('L1', { city }))
    await settle()
    await act(() => live('leads')[0].emit([lead('L1')]))
    await Promise.all(work)
    expect(remote.writes.map(item => item.plan.updates[0].fields.city)).toEqual(['Pune', 'Goa', 'Surat'])
    await act(() => live('leads')[0].emit([lead('L1', { city: 'Surat' })]))
    expect(remote.writes).toHaveLength(3)
  })
  it('a read-modify-write sees the loaded rows, not an empty list', async () => {
    await act(() => remote.setAccess(role('admin')))
    const seen: number[] = []
    const work = hook.update('leads', doc => { seen.push((RECORD_STORES.leads.merge(doc as never) as unknown[]).length); return doc })
    await settle()
    await act(() => live('leads')[0].emit([lead('L1'), lead('L2')]))
    await work
    expect(seen).toEqual([2])
  })
  it('rejects when the collection cannot load, and one failed collection does not block another', async () => {
    await act(() => remote.setAccess(role('admin')))
    const leads = await outcome(patchLead('L1', { city: 'Pune' }))
    const tasks = await outcome(hook.update('tasks', doc => RECORD_STORES.tasks.patch(doc as never, 'T1', { title: 'Call' } as never) as never))
    await act(() => live('leads')[0].fail())
    expect(leads()).toBe('rejected')
    expect(tasks()).toBe('waiting')
    expect(remote.writes).toEqual([])
    expect(hook.toastKind).toBe('error')
    await act(() => live('tasks')[0].emit([{ id: 'T1', title: 'Visit', status: 'Open' }]))
    expect(tasks()).toBe('saved')
  })
  it('does not claim a rejected write was saved on this device', async () => {
    await act(() => remote.setAccess(role('admin')))
    await outcome(patchLead('L1', { city: 'Pune' }))
    await act(() => live('leads')[0].fail())
    expect(hook.toast).not.toMatch(/saved on this device/i)
  })
  it('a failed save puts the server rows back and rejects', async () => {
    await act(() => remote.setAccess(role('admin')))
    remote.writeResult = () => Promise.reject(new Error('unavailable'))
    const state = await outcome(patchLead('L1', { city: 'Pune' }))
    await act(() => live('leads')[0].emit([lead('L1', { city: 'Delhi' })]))
    expect(state()).toBe('rejected')
    expect((RECORD_STORES.leads.merge(hook.data.leads as never) as unknown as Array<{ city: string }>)[0].city).toBe('Delhi')
  })
  it('a write waiting through a change to own-only runs once, on the new listener', async () => {
    await act(() => remote.setAccess(role('admin')))
    const state = await outcome(patchLead('L1', { city: 'Pune' }))
    await act(() => remote.setAccess(role('executive')))
    expect(state()).toBe('waiting')
    await act(() => live('leads')[0].emit([lead('L1')]))
    expect(state()).toBe('saved')
    expect(remote.writes).toHaveLength(1)
  })
  // watchAccess reports role '' whenever crm_settings answers before the allowlist read.
  it('a write made while the role is still unknown is not planned against the empty list', async () => {
    const state = await outcome(patchLead('L1', { city: 'Pune' }))
    await act(() => remote.setAccess(role('')))
    await act(() => remote.setAccess(role('admin')))
    await act(() => live('leads')[0]?.emit([lead('L1')]))
    expect(state()).toBe('saved')
    expect(remote.writes).toHaveLength(1)
  })
})

describe('R1.3 loading state', () => {
  it('lasts until every needed collection has answered', async () => {
    await act(() => remote.setAccess(role('admin')))
    await open('leads')
    for (const id of ['leads', 'deals', 'visits', 'tasks'] as const) { await act(() => live(id)[0].emit([])); expect(hook.loading(pageNeeds('leads')), id).toBe(true) }
    await act(() => live('inventory')[0].emit([]))
    expect(hook.loading(pageNeeds('leads'))).toBe(false)
  })
  it('stays on while the role is still unknown, so no page shows "not found" or zero totals', async () => {
    await open('leads')
    await act(() => remote.setAccess(role('')))
    await act(() => live().forEach(listener => listener.emit([])))
    expect(hook.loading(pageNeeds('leads'))).toBe(true)
  })
  // Pages draw "not found" and zero totals from this state, and the sync pill is the only warning.
  it('a collection that failed to load stays flagged after the next healthy sync', async () => {
    await act(() => remote.setAccess(role('admin')))
    await open('leads')
    await act(() => live().forEach(listener => (listener.id === 'leads' ? listener.fail() : listener.emit([]))))
    expect(hook.status.offline).toBe(true)
    remote.healthy = true
    await act(() => remote.focus())
    expect(hook.loading(['leads']) || hook.status.offline).toBe(true)
  })
})
