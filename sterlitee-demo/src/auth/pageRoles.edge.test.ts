// R8: pages whose roles are kept in their own settings (Privacy and Legal) follow their own list, and no save loses either list.
import * as React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// One stored settings document, with the merge write the server uses and the conditional write a browser uses.
const store = vi.hoisted(() => ({ row: undefined as any }))
vi.mock('../firebase', () => ({ db: {}, auth: { currentUser: null }, storage: {}, functions: {}, app: {} }))
vi.mock('firebase/firestore', async original => ({
  ...(await original<object>()), collection: () => ({}), doc: () => ({}), onSnapshot: () => () => {},
  runTransaction: async (_db: unknown, work: (tx: unknown) => unknown) => work({
    get: async () => ({ exists: () => store.row !== undefined, data: () => store.row }),
    set: (_ref: unknown, row: unknown) => { store.row = JSON.parse(JSON.stringify(row)) },
  }),
}))
const { DOCUMENT_SPECS } = await import('./documents')
const { saveDocument } = await import('./sharedStore')
const { DEFAULT_PERMISSIONS, PAGE_LABELS, ROLES, ROLE_LIST_PAGES, canCreate, canView, pageRolesOf, sanitizePermissions, withPermissions } = await import('./roles')
const { PermissionsSection } = await import('../pages/crmSettings/PermissionsSection')
const { publishPageRoles } = await import('../../functions/src/pageRoles')

type Row = Record<string, any>
type Host = { type: string; props: Row; children: (Host | string)[] }
type Instance = { hooks: any[]; effects: (() => void)[]; alive: boolean }

// The same small hook runner as src/privacy/privacyScreens.edge.test.ts, which cannot be imported without running its tests.
const internals = (React as any).__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED
const { createElement } = React
function mount(first: React.ReactElement) {
  let root = first
  let tree: (Host | string)[] = []
  let dirty = false
  let instances = new Map<string, Instance>()
  const draw = () => {
    const live = new Map<string, Instance>()
    const effects: (() => void)[] = []
    const walk = (node: any, path: string, contexts: Map<any, any>): (Host | string)[] => {
      if (node === null || node === undefined || typeof node === 'boolean') return []
      if (Array.isArray(node)) return node.flatMap((item, index) => walk(item, `${path}/${item?.key ?? index}`, contexts))
      if (typeof node !== 'object') return [String(node)]
      const { type, props } = node
      if (type === React.Fragment) return walk(props.children, path + '/f', contexts)
      if (typeof type === 'string') return [{ type, props, children: walk(props.children, `${path}/${type}`, contexts) }]
      if (type._context && 'value' in props) return walk(props.children, path + '/p', new Map(contexts).set(type._context, props.value))
      const render = type.$$typeof === Symbol.for('react.memo') ? type.type : type.render ? (given: any) => type.render(given, null) : type
      const key = `${path}/<${render.name || 'x'}>`
      const instance = instances.get(key) ?? { hooks: [], effects: [], alive: true }
      live.set(key, instance)
      let at = 0
      const slot = (make: () => any) => { const index = at++; if (index >= instance.hooks.length) instance.hooks.push(make()); return instance.hooks[index] }
      const state = (initial: any) => {
        const cell = slot(() => {
          const made: any = { value: typeof initial === 'function' ? initial() : initial }
          made.set = (next: any) => { if (!instance.alive) return; made.value = typeof next === 'function' ? next(made.value) : next; dirty = true }
          return made
        })
        return [cell.value, cell.set]
      }
      const memo = (make: () => any, deps?: any[]) => {
        const cell = slot(() => ({}))
        if (!cell.deps || !deps || deps.some((dep, index) => !Object.is(dep, cell.deps[index]))) { cell.value = make(); cell.deps = deps }
        return cell.value
      }
      const effect = (run: () => any, deps?: any[]) => {
        const cell = slot(() => ({}))
        if (cell.deps && deps && !deps.some((dep, index) => !Object.is(dep, cell.deps[index]))) return
        cell.deps = deps ?? []
        effects.push(() => { cell.stop?.(); cell.stop = run(); instance.effects.push(() => cell.stop?.()) })
      }
      const previous = internals.ReactCurrentDispatcher.current
      internals.ReactCurrentDispatcher.current = { useState: state, useRef: (value: any) => slot(() => ({ current: value })), useMemo: memo, useCallback: (fn: any, deps: any) => memo(() => fn, deps), useEffect: effect, useLayoutEffect: effect, useId: () => key, useContext: (context: any) => (contexts.has(context) ? contexts.get(context) : context._currentValue) }
      let output
      try { output = render(props) } finally { internals.ReactCurrentDispatcher.current = previous }
      return walk(output, key, contexts)
    }
    tree = walk(root, '', new Map())
    for (const [key, instance] of instances) if (!live.has(key)) { instance.alive = false; instance.effects.forEach(stop => stop()) }
    instances = live
    effects.forEach(run => run())
  }
  const flush = async () => {
    for (let turn = 0; turn < 8; turn += 1) {
      await new Promise(resolve => setTimeout(resolve, 0))
      if (dirty) { dirty = false; draw() }
    }
  }
  const all = (nodes = tree): Host[] => nodes.flatMap(node => (typeof node === 'string' ? [] : [node, ...all(node.children)]))
  const text = (nodes: (Host | string)[] = tree): string => nodes.map(node => (typeof node === 'string' ? node : text(node.children))).join('')
  const button = (label: string) => all().find(node => node.type === 'button' && (node.props['aria-label'] ?? text(node.children)) === label)
  // An open dialog covers the page, so its fields win.
  const field = (label: string) => {
    const dialog = all().filter(node => node.type === 'dialog').slice(-1)[0]
    const scope = all(dialog ? dialog.children : tree)
    const box = scope.filter(node => node.type === 'label' && text(node.children).startsWith(label)).slice(-1)[0]
    return scope.filter(node => ['select', 'input', 'textarea'].includes(node.type) && node.props['aria-label'] === label).slice(-1)[0] ?? (box && all(box.children).find(node => ['select', 'input', 'textarea'].includes(node.type)))
  }
  const click = async (label: string) => {
    const found = button(label)
    if (!found || found.props.disabled) throw new Error(`No usable button "${label}"`)
    found.props.onClick({ preventDefault() {} })
    await flush()
  }
  const change = async (label: string, value: string | boolean) => {
    const found = field(label)
    if (!found || found.props.disabled) throw new Error(`No usable field "${label}"`)
    found.props.onChange({ target: { value, checked: value } })
    await flush()
  }
  const attributes = () => all().flatMap(node => ['title', 'aria-label', 'href', 'placeholder', 'value'].map(key => node.props[key]).filter(value => typeof value === 'string')).join('\n')
  draw()
  return { all, text: () => text(), button, field, click, change, flush, attributes, update: async (next: React.ReactElement) => { root = next; draw(); await flush() } }
}

const custom = { id: 'site-clerk', label: 'Site clerk', person: '', email: '', description: '', home: 'leads' as const, view: ['leads' as const], create: ['leads' as const] }
const role = (id: string) => (id === custom.id ? custom : { ...ROLES.find(item => item.id === id)!, builtIn: true })
const read = (doc: Row) => DOCUMENT_SPECS.crm_settings.fromRemote(doc as never)
const write = (settings: unknown) => JSON.parse(JSON.stringify(DOCUMENT_SPECS.crm_settings.toRemote(settings as never))) as Row
const stored = (extra: Row = {}) => ({ permissions: { ...DEFAULT_PERMISSIONS, ...extra } })
const given = (id: string, extra: Row = {}) => withPermissions(role(id) as never, read(stored(extra)).permissions)
const LISTS = Object.entries(ROLE_LIST_PAGES) as [keyof typeof ROLE_LIST_PAGES, 'privacy' | 'legal'][]
const STAFF = [...ROLES.map(({ id }) => id).filter(id => !['admin', 'gre-desk'].includes(id)), custom.id]
const plain = (value: unknown) => (Array.isArray(value) ? value : [])

describe('which pages the lists give', () => {
  it('are Privacy, Legal, Purchase and Construction, each with a label, and nobody but admin has them by role', () => {
    expect(ROLE_LIST_PAGES).toEqual({ privacyRoles: 'privacy', legalRoles: 'legal', purchaseRoles: 'purchase', constructionRoles: 'construction' })
    expect(LISTS.map(([, page]) => PAGE_LABELS[page])).toEqual(['Privacy', 'Legal', 'Purchase', 'Construction'])
    for (const id of [...STAFF, 'gre-desk', 'admin']) for (const [, page] of LISTS) expect(canView(given(id), page), `${id} ${page}`).toBe(id === 'admin')
  })
  it.each(LISTS)('%s opens its own page only, for any role, to look at and nothing else', (key, page) => {
    for (const id of STAFF) {
      const [without, listed] = [given(id), given(id, { [key]: [id] })]
      expect(listed.view, id).toEqual([...without.view, page])
      expect({ ...listed, view: [] }).toEqual({ ...without, view: [] })
      expect(canCreate(listed, page)).toBe(false)
    }
  })
  it('both lists give both pages once; taking one off leaves the other', () => {
    const both = given('accounts', { privacyRoles: ['accounts', 'accounts'], legalRoles: ['accounts'] })
    expect(both.view.filter(page => page === 'privacy' || page === 'legal')).toEqual(['privacy', 'legal'])
    expect(canView(given('accounts', { privacyRoles: [], legalRoles: ['accounts'] }), 'legal')).toBe(true)
    expect(canView(given('accounts', { privacyRoles: ['accounts'], legalRoles: [], purchaseRoles: [], constructionRoles: [] }), 'legal')).toBe(false)
  })
  it.each([[undefined], [null], ['manager'], [{ manager: true }], [[7, null, ['manager']]], [['Manager', '__proto__']]])('a broken legal list %j opens nothing and leaves the privacy list alone', list => {
    const who = given('manager', { privacyRoles: ['manager'], legalRoles: list })
    expect([canView(who, 'privacy'), canView(who, 'legal')]).toEqual([true, false])
  })
  it('never open for the GRE desk; Legal as a landing page works only while listed', () => {
    expect(canView(given('gre-desk', { legalRoles: ['gre-desk'] }), 'legal')).toBe(false)
    expect(given('manager', { legalRoles: ['manager'], landing: { manager: 'legal' } }).home).toBe('legal')
    expect(given('manager', { privacyRoles: ['manager'], landing: { manager: 'legal' } }).home).toBe(role('manager').home)
  })
  it('settings stored before R8, with a privacy list only, read as before', () => {
    const { legalRoles: _none, ...before } = DEFAULT_PERMISSIONS
    const now = read({ permissions: { ...before, privacyRoles: ['manager', 'admin'] } }).permissions
    expect(pageRolesOf(now)).toEqual({ privacyRoles: ['manager'], legalRoles: [], purchaseRoles: [], constructionRoles: [] })
    expect(sanitizePermissions(now)).toEqual(now)
  })
})

describe('a save from an open Permissions tab', () => {
  const roles = [...ROLES.map(({ id, label }) => ({ id, label })), { id: custom.id, label: custom.label }]
  const open = async (settings: any) => {
    const save = vi.fn()
    const props = (now: any) => createElement(PermissionsSection, { settings: now, save, notify: () => {}, roles } as any)
    const page = mount(props(settings))
    await page.flush()
    const boxes = () => page.all().filter(host => host.type === 'input' && host.props.type === 'checkbox')
    const tick = async (index: number, checked: boolean) => { boxes()[index].props.onChange({ target: { checked } }); await page.flush() }
    const submit = async () => { const button = page.all().find(host => host.type === 'button' && /^Save/.test(String(host.children[0])))!; expect(button.props.disabled).toBeFalsy(); button.props.onClick(); await page.flush() }
    return { page, save, tick, submit, show: (now: any) => page.update(props(now)), boxes }
  }
  // The server's own function, writing with merge as Firestore does.
  const merge = (into: any, patch: any): any => Object.fromEntries([...new Set([...Object.keys(into ?? {}), ...Object.keys(patch)])].map(key =>
    [key, !(key in patch) ? into[key] : patch[key] && typeof patch[key] === 'object' && !Array.isArray(patch[key]) ? merge(into?.[key], patch[key]) : patch[key]]))
  const publish = (field: 'privacyRoles' | 'legalRoles', list: string[]) => {
    publishPageRoles({ set: (_ref: unknown, row: unknown, options: unknown) => { expect(options).toEqual({ merge: true }); store.row = merge(store.row, row) } } as never, { doc: (path: string) => { expect(path).toBe('shared_documents/crm_settings'); return {} } } as never, field, list)
  }
  const pages = () => pageRolesOf(store.row.doc.permissions)
  beforeEach(() => { store.row = { doc: write(read(stored({ privacyRoles: ['hr'], legalRoles: ['manager'] }))), updatedAt: '2026-01-01T00:00:00.000Z' } })

  it.each([[['privacyRoles']], [['legalRoles']], [['privacyRoles', 'legalRoles']], [['legalRoles', 'privacyRoles']]] as ('privacyRoles' | 'legalRoles')[][][])('opened before %j changed is refused, then saves without undoing it', async changed => {
    const version = store.row.updatedAt
    const { save, tick, submit } = await open(read(store.row.doc))
    for (const field of changed) publish(field, ['executive', custom.id])
    const expected = pages()
    await tick(0, true)
    await submit()
    const change = save.mock.calls[0][0]
    // As the hook does: a try on what the tab holds, then again on the newest settings.
    expect(await saveDocument('crm_settings', write(change(read(stored()))), version)).toBe('conflict')
    expect(pages()).toEqual(expected)
    expect(await saveDocument('crm_settings', write(change(read(store.row.doc))), store.row.updatedAt)).toBe('saved')
    expect(pages()).toEqual(expected)
    expect(store.row.doc.permissions.pricingRoles).toHaveLength(1)
  })
  it('does not bring back a role taken off while it was open, Reset included', async () => {
    const { page, save, submit } = await open(read(store.row.doc))
    publish('legalRoles', [])
    page.all().find(host => host.type === 'button' && /[Rr]eset/.test(String(host.children[0])))!.props.onClick()
    await page.flush()
    await submit()
    expect(pageRolesOf(write(save.mock.calls[0][0](read(store.row.doc))).permissions as never)).toEqual({ privacyRoles: ['hr'], legalRoles: [], purchaseRoles: [], constructionRoles: [] })
  })
  it('that never heard of the legal list keeps the newest one', async () => {
    const old = read(store.row.doc) as any
    const { legalRoles: _none, ...before } = old.permissions
    const { save, tick, submit } = await open({ ...old, permissions: before })
    await tick(0, true)
    await submit()
    expect(plain(pageRolesOf(write(save.mock.calls[0][0](read(store.row.doc))).permissions as never).legalRoles)).toEqual(['manager'])
  })
})
