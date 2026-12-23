import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Runs the real hook and the real release check against a stand-in server, browser storage and hooks.
type Slot = { start?: () => (() => void) | void; value?: unknown; deps?: unknown[]; cleanup?: (() => void) | void }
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
      own.start = run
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

let strict = false
// Every drawing, so a loading screen that shows for one moment is found too.
let seen: { settingsLoading?: boolean }[] = []
const run = <T,>(render: () => T) => {
  let started = false
  const own: Instance = { slots: [], index: 0, effects: [], dirty: true }
  let result: T
  const view = (): T => {
    const outer = host.current
    host.current = own
    while (own.dirty) {
      own.dirty = false
      own.index = 0
      result = render()
      if (strict) {
        // React's development mode draws everything twice and, the first time, starts every effect twice.
        const kept = own.effects.splice(0)
        own.index = 0
        result = render()
        kept.push(...own.effects.splice(0))
        kept.forEach(effect => effect())
        if (!started) { own.slots.forEach(slot => { if (slot.start) { slot.cleanup?.(); slot.cleanup = slot.start() } }) }
      } else own.effects.splice(0).forEach(effect => effect())
      started = true
      seen.push(result as unknown as { settingsLoading?: boolean })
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
  seen = []
  strict = false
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

// What App does with the hook: the pages are open while this is false, and closed, with what was typed, when it is true.
const closedAgain = () => { const first = seen.findIndex(view => !view.settingsLoading); return first >= 0 && seen.slice(first).some(view => view.settingsLoading) }
const copyOf = (id: string) => JSON.parse(stored.get(keyOf(id))!) as Data
const signIn = async () => { const { useSharedDocuments } = await import('./useSharedDocuments'); const tab = run(() => useSharedDocuments()); tabs.push(tab); return tab }

describe.each([['drawn once', false], ['drawn twice, as in development', true]])('settings on screen, %s', (_name, twice) => {
  beforeEach(() => { strict = twice })

  it('stay when a new version removes the copy, through every event and poll that follows', async () => {
    const tab = await openTab()
    const before = tab.settings()
    localStorage.removeItem(KEY)
    fire('storage', { key: KEY, newValue: null })
    expect(tab.settings()).toBe(before)
    fire('storage', { key: 'sterlitee.rates' })
    fire('storage', { key: null })
    expect(tab.settings()).toBe(before)
    server.online = false
    await wait(60_000)
    fire('storage', { key: KEY, newValue: null })
    server.online = true
    fire('online')
    await wait(60_000)
    expect(tab.settings().note).toBe('server')
    expect(closedAgain()).toBe(false)
  })
  it('stay when the copy is damaged or turned into nothing', async () => {
    const tab = await openTab()
    for (const value of ['', '{', 'null', '"x"', '[]']) {
      stored.set(KEY, value)
      fire('storage', { key: KEY, newValue: value })
      expect(tab.view().settingsLoading).toBe(false)
    }
    await wait(20_000)
    expect(tab.settings().note).toBe('server')
    expect(closedAgain()).toBe(false)
  })
  it('follow a change saved in another tab of the same version, without a reload', async () => {
    const tab = await openTab()
    stored.set(KEY, JSON.stringify({ version: 1, note: 'from the other tab', newField: 1 }))
    fire('storage', { key: KEY })
    expect(tab.settings()).toMatchObject({ note: 'from the other tab', newField: 1 })
  })
  it('a change of another document from another tab arrives also when the settings copy is gone', async () => {
    const tab = await openTab()
    const before = tab.settings()
    localStorage.removeItem(KEY)
    const { DOCUMENT_SPECS } = await import('./documents')
    const next = { ...DOCUMENT_SPECS.appearance.empty, density: 'compact' } as never
    DOCUMENT_SPECS.appearance.writeLocal(next)
    const rows = [...stored.keys()].filter(key => DOCUMENT_SPECS.appearance.isLocalKey(key))
    expect(rows).toHaveLength(1)
    const held = tab.view().data.appearance
    fire('storage', { key: rows[0] })
    expect(tab.view().data.appearance).not.toBe(held)
    expect(tab.settings()).toBe(before)
  })
  it('sign-out and somebody else signing in on the same page: a fresh start, and nothing saved before the read', async () => {
    const first = await openTab()
    first.close()
    // The copy went meanwhile, so the next person has none.
    localStorage.removeItem(KEY)
    seen = []
    server.docs.crm_settings = { doc: { note: 'changed since' }, version: '7' }
    server.delay = 500
    const second = await signIn()
    expect(second.view().settingsLoading).toBe(true)
    void second.view().update('crm_settings', note('too early'))
    expect(second.view().toast).toBe(LOADING)
    await wait(500)
    expect(second.view().settingsLoading).toBe(false)
    expect((second.view().data.crm_settings as unknown as Data).note).toBe('changed since')
    expect(settingsSaves()).toEqual([])
    expect(closedAgain()).toBe(false)
  })
  it('an answer meant for the person who left does not open saving for the next one', async () => {
    server.delay = 3000
    const first = await openTab()
    await wait(1000)
    first.close()
    const second = await signIn()
    await wait(2100)
    // The first person's read has come back, the second one's has not.
    void second.view().update('crm_settings', note('too early'))
    expect(second.view().toast).toBe(LOADING)
    await wait(1000)
    expect(settingsSaves()).toEqual([])
    void second.view().update('crm_settings', note('typed'))
    await wait(8000)
    expect(settingsSaves().map(save => save.doc.note)).toEqual(['typed'])
  })
  it('sign-out in another tab leaves this one as it is, whatever that tab removes', async () => {
    const tab = await openTab()
    const other = await signIn()
    other.close()
    const before = tab.settings()
    fire('storage', { key: 'firebase:authUser:x', newValue: null })
    expect(tab.settings()).toBe(before)
    expect(tab.view().settingsLoading).toBe(false)
  })
  it.each([true, false])('a first read that fails, then succeeds: the pages open once and get the settings, with a copy: %s', async copy => {
    if (copy) stored.set(KEY, JSON.stringify({ note: 'local' }))
    server.online = false
    const tab = await openTab()
    await flush()
    expect(tab.view().settingsLoading).toBe(false)
    void tab.update('crm_settings', note('too early'))
    expect(tab.view().toast).toBe(LOADING)
    server.online = true
    fire('online')
    await wait(1000)
    expect(tab.settings().note).toBe('server')
    expect(copyOf('r1').note).toBe('server')
    expect(closedAgain()).toBe(false)
    void tab.update('crm_settings', note('typed'))
    await wait(1000)
    expect(settingsSaves().map(save => save.doc.note)).toEqual(['typed'])
  })
  it('pages opened because the role could not be read stay open when it can be read again before the settings', async () => {
    const access: { next?: (value: object) => void; fail?: () => void } = {}
    vi.doMock('../firebase', () => ({ db: {}, auth: { currentUser: { email: 'info@sterlitee.com' } }, storage: {}, functions: {} }))
    vi.doMock('../data/crmCollections', async original => ({ ...(await original<object>()), subscribeRecords: () => () => undefined, watchAccess: (_email: string, next: (value: object) => void, fail: () => void) => { Object.assign(access, { next, fail }); return () => undefined } }))
    server.delay = 4000
    const tab = await openTab()
    vi.doUnmock('../data/crmCollections')
    vi.doMock('../firebase', () => ({ db: {}, auth: { currentUser: null }, storage: {}, functions: {} }))
    expect(tab.view().settingsLoading).toBe(true)
    access.fail!()
    expect(tab.view().settingsLoading).toBe(false)
    access.next!({ email: 'info@sterlitee.com', role: 'admin', permissions: undefined, ownOnlyRoles: [], crmReadRoles: [], teamOnlyRoles: [] })
    expect(tab.view().settingsLoading).toBe(false)
    await wait(5000)
    expect(tab.settings().note).toBe('server')
    expect(closedAgain()).toBe(false)
  })
  it('a slow first start waits, opens once, and never closes', async () => {
    server.delay = 4000
    const tab = await openTab()
    expect(tab.view().settingsLoading).toBe(true)
    await wait(3900)
    expect(tab.view().settingsLoading).toBe(true)
    await wait(100)
    expect([tab.view().settingsLoading, tab.settings().note]).toEqual([false, 'server'])
    await wait(60_000)
    expect(closedAgain()).toBe(false)
  })
  it('a save on a current tab still arrives once and in order', async () => {
    const tab = await openTab()
    server.docs.crm_settings.doc = { note: '' }
    await Promise.all(['a', 'b', 'c'].map(value => tab.update('crm_settings', add(value))))
    expect(settingsSaves().map(save => save.doc.note)).toEqual(['a', 'ab', 'abc'])
  })
})
