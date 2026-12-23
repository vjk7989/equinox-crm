import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SectionProps } from '../pages/crmSettings/section'

// Runs the real hook and the real release check against a stand-in server, browser storage and hooks.
type Slot = { value?: unknown; deps?: unknown[]; cleanup?: (() => void) | void }
type Instance = { slots: Slot[]; index: number; effects: (() => void)[]; dirty: boolean }
type Data = Record<string, unknown>
const host = vi.hoisted(() => ({ current: null as unknown }))
const server = vi.hoisted(() => ({ docs: {} as Record<string, { doc: Data | null; version: string }>, saves: [] as { id: string; doc: Data }[], online: true, conflicts: 0, failing: false, delay: 0, published: 0, called: [] as string[] }))
const same = (own: Slot, deps?: unknown[]) => Boolean(own.deps && deps && deps.every((item, index) => Object.is(item, own.deps![index])))
vi.mock('react', async original => {
  const instance = () => host.current as Instance
  const slot = () => { const now = instance(); return (now.slots[now.index++] ??= {}) }
  return {
    ...(await original<object>()),
    useState: (initial: unknown) => {
      const now = instance()
      const own = slot()
      if (!('value' in own)) own.value = typeof initial === 'function' ? initial() : initial
      return [own.value, (next: unknown) => { own.value = typeof next === 'function' ? next(own.value) : next; now.dirty = true }]
    },
    useRef: (initial: unknown) => { const own = slot(); own.value ??= { current: initial }; return own.value },
    useCallback: (run: unknown, deps: unknown[]) => { const own = slot(); if (!same(own, deps)) Object.assign(own, { value: run, deps }); return own.value },
    useEffect: (run: () => (() => void) | void, deps?: unknown[]) => {
      const now = instance()
      const own = slot()
      if (same(own, deps)) return
      own.deps = deps
      now.effects.push(() => { own.cleanup?.(); own.cleanup = run() })
    },
  }
})
vi.mock('../firebase', () => ({ db: {}, auth: { currentUser: null }, storage: {}, functions: {} }))
vi.mock('firebase/functions', () => ({ httpsCallable: (_functions: unknown, name: string) => async () => { server.called.push(name) } }))
vi.mock('./activityLog', () => ({ flushQueuedEvents: async () => undefined, logEvent: () => undefined, logAudit: () => undefined }))
vi.mock('../crm/publicLogin', () => ({ publishSupportContact: async () => { server.published += 1; return true } }))
vi.mock('./sharedStore', () => ({
  loadAll: async (ids: string[]) => {
    if (server.delay) await new Promise(resolve => setTimeout(resolve, server.delay))
    return server.online
      ? { ok: true, docs: Object.fromEntries(ids.map(id => [id, { ok: true, doc: structuredClone(server.docs[id]?.doc ?? null), version: server.docs[id]?.version ?? '' }])) }
      : { ok: false }
  },
  saveDocument: async (id: string, doc: Data, version: string) => {
    if (!server.online || server.failing) return 'failed'
    if (server.conflicts > 0) { server.conflicts -= 1; return 'conflict' }
    if (version !== (server.docs[id]?.version ?? '')) return 'conflict'
    server.docs[id] = { doc: structuredClone(doc), version: `${Number(version || 0) + 1}` }
    server.saves.push({ id, doc: structuredClone(doc) })
    return 'saved'
  },
  withTimeout: (work: Promise<unknown>) => work,
  getLastSyncError: () => '',
}))

const STALE = 'This tab is from before an update. Reload, then save again.'
const LOADING = 'The settings are still loading. Try again in a moment.'
const BARE = 'sterlitee.crm_settings'
const keyOf = (id: string) => `${BARE}.${id}`
const KEY = keyOf('r1')
const stored = new Map<string, string>()
let handlers: Map<string, Set<(event?: unknown) => void>>
let release = 'r1'
let live = 'r1'
let versionDelay = 0
let versionReads = 0
let versionAnswer: () => Response
const fire = (name: string, event?: unknown) => [...(handlers.get(name) ?? [])].forEach(run => run(event))
const flush = () => vi.advanceTimersByTimeAsync(0)
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const note = (value: string) => <T extends object>(doc: T): T => ({ ...doc, note: value })
const add = (value: string) => <T extends object>(doc: T): T => ({ ...doc, note: `${(doc as { note?: string }).note ?? ''}${value}` })
const settingsSaves = () => server.saves.filter(save => save.id === 'crm_settings')

const run = <T,>(render: () => T) => {
  const own: Instance = { slots: [], index: 0, effects: [], dirty: true }
  let result: T
  const view = (): T => {
    const outer = host.current
    host.current = own
    while (own.dirty) {
      own.dirty = false
      own.index = 0
      result = render()
      own.effects.splice(0).forEach(effect => effect())
    }
    host.current = outer
    return result
  }
  view()
  // A parent that renders again hands down new props.
  const again = () => { own.dirty = true; return view() }
  return { view, again, close: () => own.slots.forEach(slot => slot.cleanup?.()) }
}
let tabs: { close: () => void }[] = []
// Each tab has its own copy of the modules, as in a browser.
const openTab = async (as = 'r1') => {
  release = as
  vi.resetModules()
  const { useSharedDocuments } = await import('./useSharedDocuments')
  const tab = run(() => useSharedDocuments())
  tabs.push(tab)
  await flush()
  const settings = () => tab.view().data.crm_settings as unknown as Data
  return { ...tab, settings, update: tab.view().update }
}

beforeEach(() => {
  vi.useFakeTimers()
  Object.assign(server, { docs: { crm_settings: { doc: { note: 'server' }, version: '1' } }, saves: [], online: true, conflicts: 0, failing: false, delay: 0, published: 0, called: [] })
  stored.clear()
  handlers = new Map()
  live = 'r1'
  versionDelay = 0
  versionReads = 0
  versionAnswer = () => new Response(JSON.stringify({ release: live }))
  tabs = []
  const target = {
    addEventListener: (name: string, handler: () => void) => { handlers.set(name, (handlers.get(name) ?? new Set()).add(handler)) },
    removeEventListener: (name: string, handler: () => void) => { handlers.get(name)?.delete(handler) },
  }
  vi.stubGlobal('window', target)
  vi.stubGlobal('document', { ...target, visibilityState: 'visible', querySelector: () => (release ? { content: release } : null) })
  // Like the browser's: its keys are its own properties.
  const storage: Record<string, unknown> = {}
  Object.defineProperties(storage, {
    getItem: { value: (key: string) => stored.get(key) ?? null },
    setItem: { value: (key: string, value: string) => { stored.set(key, value); storage[key] = value } },
    removeItem: { value: (key: string) => { stored.delete(key); delete storage[key] } },
  })
  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    versionReads += 1
    if (!server.online) throw new TypeError('Failed to fetch')
    await new Promise((resolve, reject) => {
      if (!versionDelay) return resolve(null)
      init.signal!.addEventListener('abort', () => reject(new Error('timed out')))
      setTimeout(resolve, versionDelay)
    })
    return versionAnswer()
  })
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
    const control = new AbortController()
    setTimeout(() => control.abort(), ms)
    return control.signal
  })
})
afterEach(() => { tabs.forEach(tab => tab.close()); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers() })

// A change made without a connection, in a tab that a release has since overtaken.
const queuedThenOutdated = async () => {
  const tab = await openTab()
  server.online = false
  void tab.update('crm_settings', note('typed offline'))
  await wait(1000)
  live = 'r2'
  server.docs.crm_settings = { doc: { note: 'new version', newField: { on: true } }, version: '5' }
  server.online = true
  fire('online')
  await wait(1000)
  return tab
}

describe('a refused save', () => {
  it('writes nothing to the server, the screen or this device, and says so as an error', async () => {
    const tab = await openTab()
    const local = stored.get(KEY)
    live = 'r2'
    const mutation = vi.fn(note('typed'))
    await tab.update('crm_settings', mutation)
    expect(mutation).not.toHaveBeenCalled()
    expect(server.saves).toEqual([])
    expect(tab.settings().note).toBe('server')
    expect(stored.get(KEY)).toBe(local)
    expect([tab.view().toast, tab.view().toastKind]).toEqual([STALE, 'error'])
  })
  it('replaces the "Saved" of the form that called it', async () => {
    const tab = await openTab()
    live = 'r2'
    for (let turn = 0; turn < 2; turn += 1) {
      void tab.update('crm_settings', note('typed'))
      tab.view().notify('Saved')
      await flush()
      expect(tab.view().toast).toBe(STALE)
    }
  })
  it('does not show "Saved" while the check is still waiting for its answer', async () => {
    const tab = await openTab()
    live = 'r2'
    versionDelay = 1500
    void tab.update('crm_settings', note('typed'))
    tab.view().notify('Saved')
    await wait(1000)
    const during = tab.view().toast
    await wait(500)
    expect(tab.view().toast).toBe(STALE)
    expect(during).toBe('')
  })
  it('is not written later by polling, focus, coming online or another document', async () => {
    const tab = await openTab()
    live = 'r2'
    await tab.update('crm_settings', note('typed'))
    fire('focus')
    fire('online')
    fire('visibilitychange')
    await tab.update('appearance', doc => ({ ...doc }))
    await wait(60_000)
    expect(server.saves.map(save => save.id)).toEqual(['appearance'])
    expect(tab.settings().note).toBe('server')
  })
  it.each([[4999, 1], [5001, 0]])('a release that lands between the check and the write: %i ms after the check, %i writes', async (delay, writes) => {
    const tab = await openTab()
    server.delay = delay
    void tab.update('crm_settings', note('typed'))
    await wait(100)
    live = 'r2'
    await wait(delay)
    expect(settingsSaves()).toHaveLength(writes)
    expect(tab.view().toast).toBe(writes ? '' : STALE)
    await wait(60_000)
    expect(settingsSaves()).toHaveLength(writes)
  })
  it('a release that lands during a conflict retry stops the retry', async () => {
    const tab = await openTab()
    server.conflicts = 1
    const saving = tab.update('crm_settings', note('typed'))
    await wait(100)
    live = 'r2'
    await wait(60_000)
    await saving
    expect(settingsSaves()).toEqual([])
  })
})

describe('a settings change queued offline before the release', () => {
  it('is never written by the old tab, whatever happens next', async () => {
    const tab = await queuedThenOutdated()
    fire('focus')
    await tab.update('appearance', doc => ({ ...doc }))
    server.conflicts = 2
    void tab.update('templates', doc => ({ ...doc }))
    await wait(5000)
    await tab.update('crm_settings', add(' again'))
    server.online = false
    await wait(30_000)
    server.online = true
    fire('online')
    await wait(10 * 60_000)
    expect(settingsSaves()).toEqual([])
    expect(server.docs.crm_settings.doc).toEqual({ note: 'new version', newField: { on: true } })
  })
  it('is not passed over in silence: the tab says it was not saved', async () => {
    const tab = await queuedThenOutdated()
    const { SyncNotice } = await import('./SyncNotice')
    const pill = () => { const { status } = tab.view(); return renderToStaticMarkup(createElement(SyncNotice, { status, toast: '' })) }
    const synced = tab.view().status.lastSynced
    expect([tab.view().toast, tab.view().toastKind]).toEqual([STALE, 'error'])
    expect(pill()).toBe(`<div class="sync-pill" role="status">${STALE}</div>`)
    // The message comes once; the pill stays through polls and other saves, and the last sync does not move.
    await wait(5000)
    for (let turn = 0; turn < 20; turn += 1) {
      await wait(15_000)
      if (turn === 5) await tab.update('appearance', doc => ({ ...doc }))
      expect(tab.view().toast).toBe('')
      expect(pill()).toContain(STALE)
    }
    expect(tab.view().status.lastSynced).toBe(synced)
    expect(tab.settings().note).toBe('typed offline')
  })
  it('the Admin console does not say the refused change is saved on this device', async () => {
    const tab = await queuedThenOutdated()
    vi.doMock('../pages/SignInActivity', () => ({ useSignInSummary: () => ({ summary: {} }) }))
    vi.doMock('../hr/store', () => ({ useEmployees: () => ({ rows: [] }) }))
    const { AdminConsole } = await import('../pages/Homes')
    vi.doUnmock('../pages/SignInActivity')
    vi.doUnmock('../hr/store')
    const store = { leads: [], deals: [], visits: [], payments: [], inventory: [], tasks: [] } as unknown as Parameters<typeof AdminConsole>[0]['store']
    const page = run(() => AdminConsole({ store, directory: { users: [], roles: [] } as unknown as Parameters<typeof AdminConsole>[0]['directory'], currentEmail: '', onChange: () => undefined, sync: tab.view().status }))
    type Element = ReactElement<{ className?: string; children?: ReactNode }>
    const all = (node: ReactNode): Element[] => {
      if (Array.isArray(node)) return node.flatMap(item => all(item as ReactNode))
      if (!node || typeof node !== 'object' || !('props' in node)) return []
      return [node as Element, ...all((node as Element).props.children)]
    }
    const lines = all(page.view()).filter(node => node.props.className === 'sync-line').map(node => String(node.props.children))
    expect((JSON.parse(stored.get(KEY)!) as Data).note).toBe('new version')
    expect(lines).toHaveLength(1)
    expect(lines[0]).not.toMatch(/saved on this device|last synced/)
  })
  it('is not written after the reload, and the new version keeps its own fields', async () => {
    const old = await queuedThenOutdated()
    old.close()
    const tab = await openTab('r2')
    await wait(60_000)
    expect(settingsSaves()).toEqual([])
    expect(tab.settings()).toMatchObject({ note: 'new version', newField: { on: true } })
    await tab.update('crm_settings', doc => ({ ...doc, other: 1 }))
    expect(settingsSaves()).toHaveLength(1)
    expect(server.docs.crm_settings.doc).toMatchObject({ note: 'new version', newField: { on: true }, other: 1 })
  })
  it('a save made right after the reload, before the first read, is refused and works a moment later', async () => {
    const old = await queuedThenOutdated()
    old.close()
    server.delay = 500
    const tab = await openTab('r2')
    const mutation = vi.fn(<T extends object>(doc: T): T => ({ ...doc, other: 1 }))
    const shown = tab.settings()
    void tab.update('crm_settings', mutation)
    tab.view().notify('Saved')
    await flush()
    expect([tab.view().toast, tab.view().toastKind]).toEqual([LOADING, 'error'])
    expect(mutation).not.toHaveBeenCalled()
    expect(tab.settings()).toBe(shown)
    await wait(30_000)
    expect(settingsSaves()).toEqual([])
    void tab.update('crm_settings', mutation)
    await wait(1000)
    expect(server.docs.crm_settings.doc).toMatchObject({ note: 'new version', newField: { on: true }, other: 1 })
  })
  it('does not come back through a new-version tab of the same browser', async () => {
    const queued = <T extends object>(doc: T): T => ({ ...doc, section: { first: 'old tab', second: 'server' } })
    server.docs.crm_settings.doc = { section: { first: 'server', second: 'server' } }
    const old = await openTab()
    server.online = false
    void old.update('crm_settings', queued)
    await wait(1000)
    server.online = true
    live = 'r2'
    fire('online')
    await wait(4000)
    const tab = await openTab('r2')
    expect(tab.settings().section).toEqual({ first: 'server', second: 'server' })
    // The old tab polls 10 seconds later and rewrites the shared local copy; the browser tells the other tab.
    await wait(10_100)
    fire('storage', { key: KEY })
    // A settings page saves its whole section, as it is on the screen.
    const section = { ...(tab.settings().section as Data), second: 'typed' }
    await tab.update('crm_settings', doc => ({ ...doc, section }))
    expect((server.docs.crm_settings.doc as Data).section).toEqual({ first: 'server', second: 'typed' })
  })
})

type Node = ReactElement<{ onSave?: () => void; children?: ReactNode }>
const onSaveOf = (node: ReactNode): (() => void) => (node as Node).props.onSave!

// The code of the release before: it does not know support.phone and leaves it out of what it reads.
const openOldVersion = async () => {
  vi.doMock('./documents', async original => {
    const real = await original<typeof import('./documents')>()
    const known = real.DOCUMENT_SPECS.crm_settings
    const fromRemote: typeof known.fromRemote = raw => { const doc = known.fromRemote(raw); return { ...doc, support: { email: doc.support.email } as typeof doc.support } }
    return { ...real, DOCUMENT_SPECS: { ...real.DOCUMENT_SPECS, crm_settings: { ...known, fromRemote } } }
  })
  const tab = await openTab('r1')
  vi.doUnmock('./documents')
  live = 'r2'
  return tab
}
const openSystemSection = async (tab: Awaited<ReturnType<typeof openTab>>) => {
  const { SystemSection } = await import('../pages/crmSettings/SystemSection')
  return run(() => SystemSection({ settings: tab.view().data.crm_settings, save: change => { void tab.update('crm_settings', change) }, notify: tab.view().notify, roles: [] }))
}
const support = { email: 'help@example.com', phone: '+91 80 0000 0000' }

describe('fields the old version does not know, after its ordinary polling', () => {
  beforeEach(() => { server.docs.crm_settings.doc = { support } })
  it('survive a save in a new-version tab that heard of the old tab\'s poll', async () => {
    await openOldVersion()
    await wait(5000)
    const tab = await openTab('r2')
    const section = await openSystemSection(tab)
    expect(tab.settings().support).toEqual(support)
    await wait(10_100)
    fire('storage', { key: KEY })
    section.again()
    onSaveOf(section.view())()
    await wait(1000)
    expect(settingsSaves()).toHaveLength(1)
    expect((server.docs.crm_settings.doc as Data).support).toEqual(support)
  })
  it('survive the next start: a save before the first read is refused, writes nothing and can be made again', async () => {
    const old = await openOldVersion()
    await wait(15_000)
    old.close()
    server.delay = 3000
    const tab = await openTab('r2')
    const section = await openSystemSection(tab)
    onSaveOf(section.view())()
    await flush()
    expect(tab.view().toast).toBe(LOADING)
    await wait(20_000)
    expect([settingsSaves(), server.published]).toEqual([[], 0])
    section.again()
    onSaveOf(section.again())()
    await wait(10_000)
    expect(settingsSaves()).toHaveLength(1)
    expect((server.docs.crm_settings.doc as Data).support).toEqual(support)
  })
  it('survive a save made at the next start, after the first read', async () => {
    const old = await openOldVersion()
    await wait(15_000)
    old.close()
    const tab = await openTab('r2')
    const section = await openSystemSection(tab)
    onSaveOf(section.view())()
    await wait(1000)
    expect((server.docs.crm_settings.doc as Data).support).toEqual(support)
  })
})

describe('messages while a settings save is being checked', () => {
  const undo = { label: 'Undo', run: () => undefined }
  const slowSave = async (now: string) => {
    const tab = await openTab()
    live = now
    versionDelay = 1500
    return tab
  }
  it('shows "Saved" once the check is through', async () => {
    const tab = await slowSave('r1')
    void tab.update('crm_settings', note('typed'))
    tab.view().notify('Saved', undefined, 'success')
    await wait(1499)
    expect(tab.view().toast).toBe('')
    await wait(1)
    expect([tab.view().toast, tab.view().toastKind]).toEqual(['Saved', 'success'])
    await wait(4000)
    expect(tab.view().toast).toBe('')
  })
  it('a message from elsewhere during the check shows at once, with its button', async () => {
    for (const now of ['r1', 'r2']) {
      const tab = await slowSave(now)
      void tab.update('crm_settings', note('typed'))
      await wait(500)
      tab.view().notify('Villa released', undo)
      expect([tab.view().toast, tab.view().toastAction]).toEqual(['Villa released', undo])
      await wait(2000)
    }
  })
  it('a later failure is not covered by the older "Saved"', async () => {
    const tab = await slowSave('r1')
    void tab.update('crm_settings', note('typed'))
    tab.view().notify('Saved')
    await wait(1000)
    tab.view().notify("Couldn't save the payment", undefined, 'error')
    await wait(1000)
    expect(tab.view().toast).toBe("Couldn't save the payment")
  })
  it('a message of something else in the same moment is neither lost nor held back', async () => {
    const tab = await slowSave('r2')
    const { notify } = tab.view()
    void Promise.resolve().then(() => notify("Couldn't save the payment", undefined, 'error'))
    void tab.update('crm_settings', note('typed'))
    await wait(100)
    expect(tab.view().toast).toBe("Couldn't save the payment")
  })
  it('two messages after one save keep their order', async () => {
    const tab = await slowSave('r1')
    void tab.update('crm_settings', note('typed'))
    tab.view().notify('Saved')
    tab.view().notify('Saved. One template is missing')
    await wait(2000)
    expect(tab.view().toast).toBe('Saved. One template is missing')
  })
  it('saves of other documents and plain messages never wait and never ask for the release', async () => {
    const tab = await slowSave('r2')
    versionReads = 0
    void tab.update('appearance', doc => ({ ...doc }))
    tab.view().notify('Saved', undo, 'success')
    expect([tab.view().toast, tab.view().toastAction, tab.view().toastKind]).toEqual(['Saved', undo, 'success'])
    await flush()
    expect(server.saves.map(save => save.id)).toEqual(['appearance'])
    expect(versionReads).toBe(0)
  })
})

describe('a current tab', () => {
  it('reads version.json once for one save, and does not wait longer than 2 seconds for it', async () => {
    const tab = await openTab()
    await tab.update('crm_settings', note('one'))
    expect(versionReads).toBe(1)
    versionDelay = 60_000
    void tab.update('crm_settings', note('two'))
    await wait(2000)
    expect(versionReads).toBe(2)
    expect(server.docs.crm_settings.doc!.note).toBe('two')
  })
  it('writes quick saves once each, in the order they were made', async () => {
    const tab = await openTab()
    server.docs.crm_settings.doc = { note: '' }
    await Promise.all(['a', 'b', 'c', 'd'].map(value => tab.update('crm_settings', add(value))))
    expect(settingsSaves().map(save => save.doc.note)).toEqual(['a', 'ab', 'abc', 'abcd'])
  })
  it('keeps the order when the saves are spread over a slow check', async () => {
    const tab = await openTab()
    server.docs.crm_settings.doc = { note: '' }
    versionDelay = 400
    const saves: Promise<void>[] = []
    for (const value of ['a', 'b', 'c', 'd', 'e', 'f']) {
      saves.push(tab.update('crm_settings', add(value)))
      await wait(150)
    }
    await wait(20_000)
    await Promise.all(saves)
    expect(settingsSaves().slice(-1)[0].doc.note).toBe('abcdef')
    expect(tab.settings().note).toBe('abcdef')
  })
  it.each<[string, () => void]>([
    ['the same id', () => undefined],
    ['index.html', () => { versionAnswer = () => new Response('<!doctype html>') }],
    ['nothing at all', () => { versionDelay = 60_000 }],
    ['an error', () => { versionAnswer = () => { throw new TypeError('Failed to fetch') } }],
    ['a build without an id', () => { release = '' }],
  ])('saves when version.json gives %s', async (_name, set) => {
    const tab = await openTab()
    set()
    void tab.update('crm_settings', note('typed'))
    await wait(10_001)
    expect(settingsSaves().map(save => save.doc.note)).toEqual(['typed'])
    expect(tab.view().toast).toBe('')
  })
  it('keeps an offline change and writes it once when back online', async () => {
    const tab = await openTab()
    server.online = false
    await tab.update('crm_settings', note('typed offline'))
    expect(tab.settings().note).toBe('typed offline')
    expect(tab.view().status.offline).toBe(true)
    server.online = true
    fire('online')
    await wait(60_000)
    expect(settingsSaves().map(save => save.doc.note)).toEqual(['typed offline'])
    expect(tab.view().status.offline).toBe(false)
  })
  it('a conflict is retried on the newer copy', async () => {
    const tab = await openTab()
    server.conflicts = 1
    const saving = tab.update('crm_settings', add('+mine'))
    server.docs.crm_settings = { doc: { note: 'theirs' }, version: '9' }
    await wait(2000)
    await saving
    expect(server.docs.crm_settings.doc!.note).toBe('theirs+mine')
  })
})

describe('settings pages in an old tab', () => {
  it('System: a refused save does not change the public sign-in contact either', async () => {
    const tab = await openTab()
    const { SystemSection } = await import('../pages/crmSettings/SystemSection')
    const props = (): SectionProps => ({ settings: tab.view().data.crm_settings, save: change => { void tab.update('crm_settings', change) }, notify: tab.view().notify, roles: [] })
    const section = run(() => SystemSection(props()))
    live = 'r2'
    onSaveOf(section.view())()
    await flush()
    expect(settingsSaves()).toEqual([])
    expect(tab.view().toast).toBe(STALE)
    expect(server.published).toBe(0)
  })
  it.each([['r1', ['metaManageSave'], 'Saved'], ['r2', [], STALE]])('Meta management through the server, live %s', async (now, called, message) => {
    const tab = await openTab()
    const { MetaManageSection } = await import('../pages/crmSettings/MetaManageSection')
    const notify = vi.fn()
    const section = run(() => MetaManageSection({ settings: tab.view().data.crm_settings, save: () => undefined, notify, roles: [], canManageMarketing: true }))
    live = now
    onSaveOf(section.view())()
    await flush()
    expect(server.called).toEqual(called)
    expect(notify.mock.calls).toEqual([[message]])
  })
})

describe('the settings copy on this device', () => {
  const copy = (value: string) => JSON.stringify({ version: 1, note: value })
  const seed = (key: string, value: string) => localStorage.setItem(key, copy(value))
  it('the copy without a release id is neither read, changed nor removed', async () => {
    seed(BARE, 'before the guard')
    live = 'r2'
    server.delay = 1000
    const tab = await openTab('r2')
    expect(tab.settings().note).toBeUndefined()
    await wait(20_000)
    void tab.update('crm_settings', note('typed'))
    await wait(20_000)
    expect(stored.get(BARE)).toBe(copy('before the guard'))
    expect((JSON.parse(stored.get(keyOf('r2'))!) as Data).note).toBe('typed')
  })
  it('a write to the copy without a release id is not taken over by this tab', async () => {
    const tab = await openTab('r2')
    seed(BARE, 'from a tab before the guard')
    fire('storage', { key: BARE })
    expect(tab.settings().note).toBe('server')
  })
  it('copies of other releases are removed, this one and everything else stays', async () => {
    const own = [keyOf('r2'), BARE, 'sterlitee.crm_settings_other', 'sterlitee.rates', 'other']
    for (const key of [...own, keyOf('r1'), keyOf('r0')]) seed(key, key)
    server.delay = 1000
    const tab = await openTab('r2')
    expect(own.filter(key => !stored.has(key))).toEqual([])
    expect([stored.has(keyOf('r1')), stored.has(keyOf('r0'))]).toEqual([false, false])
    expect(tab.settings().note).toBe(keyOf('r2'))
  })
  it('a new version that starts beside an old tab leaves the old tab as it was on screen', async () => {
    const old = await openTab('r1')
    expect(old.view().settingsLoading).toBe(false)
    live = 'r2'
    await openTab('r2')
    expect(stored.has(KEY)).toBe(false)
    // The browser tells the old tab that its copy is gone.
    release = 'r1'
    fire('storage', { key: KEY, newValue: null })
    // While this is true the app shows its loading screen, and every open page and typed text is gone.
    expect(old.view().settingsLoading).toBe(false)
    expect(old.settings().note).toBe('server')
  })
  it('without a release id the old copy is read, written and saved from at once, as before', async () => {
    seed(BARE, 'local')
    seed(keyOf('r1'), 'other release')
    server.delay = 500
    const tab = await openTab('')
    expect([tab.settings().note, tab.view().settingsLoading]).toEqual(['local', false])
    void tab.update('crm_settings', note('typed'))
    tab.view().notify('Saved')
    expect([tab.settings().note, tab.view().toast]).toEqual(['typed', 'Saved'])
    expect((JSON.parse(stored.get(BARE)!) as Data).note).toBe('typed')
    await wait(2000)
    expect(settingsSaves().map(save => save.doc.note)).toEqual(['typed'])
    expect(stored.has(keyOf('r1'))).toBe(true)
    expect(versionReads).toBe(0)
  })
  it('without a release id a save made offline at the start is kept and written later, as before', async () => {
    server.online = false
    const tab = await openTab('')
    void tab.update('crm_settings', note('typed'))
    await wait(1000)
    server.online = true
    fire('online')
    await wait(1000)
    expect(settingsSaves().map(save => save.doc.note)).toEqual(['typed'])
  })
})

describe('nobody is locked out of saving', () => {
  const start = async (copy = true) => { if (copy) localStorage.setItem(keyOf('r1'), JSON.stringify({ note: 'local' })); return openTab('r1') }
  const saves = async (tab: Awaited<ReturnType<typeof openTab>>) => { void tab.update('crm_settings', note('typed')); await wait(3000 + server.delay); return settingsSaves().length }
  it.each([true, false])('a first read that fails and later succeeds, with a copy on the device: %s', async copy => {
    server.online = false
    const tab = await start(copy)
    await wait(100)
    // Not held on the loading screen for want of a connection.
    expect([tab.view().settingsLoading, tab.view().status.offline]).toEqual([false, true])
    expect(await saves(tab)).toBe(0)
    expect(tab.view().toast).toBe(LOADING)
    server.online = true
    await wait(15_000)
    expect(await saves(tab)).toBe(1)
  })
  it('the connection coming back is enough, without waiting for the next poll', async () => {
    server.online = false
    const tab = await start()
    server.online = true
    fire('online')
    await flush()
    expect(await saves(tab)).toBe(1)
  })
  it('a read of 7 seconds: the loading screen without a copy, the page with one, and saving straight after', async () => {
    for (const copy of [false, true]) {
      stored.clear()
      server.saves = []
      server.delay = 7000
      const tab = await start(copy)
      expect(tab.view().settingsLoading).toBe(!copy)
      await wait(7000)
      expect(tab.view().settingsLoading).toBe(false)
      expect(await saves(tab)).toBe(1)
      tab.close()
    }
  })
  it('no settings document on the server yet', async () => {
    server.docs = {}
    const tab = await start(false)
    expect(tab.view().settingsLoading).toBe(false)
    expect(await saves(tab)).toBe(1)
    expect(server.docs.crm_settings.doc!.note).toBe('typed')
  })
  it('signing in again on the same page reads again and can save', async () => {
    const first = await start()
    first.close()
    const { useSharedDocuments } = await import('./useSharedDocuments')
    const tab = run(() => useSharedDocuments())
    tabs.push(tab)
    void tab.view().update('crm_settings', note('too early'))
    expect(tab.view().toast).toBe(LOADING)
    await wait(1000)
    void tab.view().update('crm_settings', note('typed'))
    await wait(1000)
    expect(settingsSaves().map(save => save.doc.note)).toEqual(['typed'])
  })
  it('other documents are saved before the first read of the settings, and offline ones are kept', async () => {
    server.delay = 3000
    const tab = await start(false)
    void tab.update('lead_settings', doc => ({ ...doc }))
    void tab.update('templates', doc => ({ ...doc }))
    expect(tab.view().toast).toBe('')
    await wait(20_000)
    expect(server.saves.map(save => save.id)).toEqual(['lead_settings', 'templates'])
    server.online = false
    void tab.update('appearance', doc => ({ ...doc }))
    await wait(5000)
    server.online = true
    await wait(30_000)
    expect(server.saves.map(save => save.id)).toContain('appearance')
  })
  it('marketing staff save Meta defaults through the server after the first read, and are told before it', async () => {
    server.delay = 500
    const tab = await start()
    const { MetaManageSection } = await import('../pages/crmSettings/MetaManageSection')
    const notify = vi.fn()
    const section = run(() => MetaManageSection({ settings: tab.view().data.crm_settings, save: () => undefined, notify, roles: [], canManageMarketing: true }))
    onSaveOf(section.view())()
    await flush()
    expect([notify.mock.calls, server.called]).toEqual([[[LOADING]], []])
    await wait(500)
    onSaveOf(section.view())()
    await flush()
    expect(server.called).toEqual(['metaManageSave'])
  })
  it.each([true, false])('on a normal start (first read 800 ms) "still loading" is gone a second after the page appears, with a copy: %s', async copy => {
    server.delay = 800
    const tab = await start(copy)
    let waited = 0
    while (tab.view().settingsLoading) { await wait(50); waited += 50 }
    expect(waited).toBeLessThanOrEqual(copy ? 0 : 800)
    await wait(copy ? 1000 : 0)
    void tab.update('crm_settings', note('typed'))
    await flush()
    expect(tab.view().toast).not.toBe(LOADING)
    await wait(5000)
    expect(settingsSaves()).toHaveLength(1)
  })
})

it('no other file of the app writes the settings document', () => {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const writers = (readdirSync(root, { recursive: true }) as string[])
    .map(name => name.replace(/\\/g, '/'))
    .filter(name => /\.tsx?$/.test(name) && !/\.test\./.test(name))
    .filter(name => {
      const code = readFileSync(join(root, name), 'utf8')
      return /saveDocument\(\s*(?!'(?!crm_settings)\w+')/.test(code) || (/['"`/]crm_settings/.test(code) && /\b(setDoc|updateDoc|writeBatch|runTransaction)\(/.test(code))
    })
  // sharedStore defines the writer, useSharedDocuments checks before it calls it, crmCollections names the document but writes only crm_* rows.
  expect(writers.sort()).toEqual(['auth/sharedStore.ts', 'auth/useSharedDocuments.ts', 'data/crmCollections.ts'])
})
