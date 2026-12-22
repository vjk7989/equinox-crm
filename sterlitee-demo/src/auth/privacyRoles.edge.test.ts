// R7: the Privacy page follows privacyRoles in the CRM settings, and saving CRM Permissions never loses or revives that list.
import * as React from 'react'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../firebase', () => ({ db: {}, auth: { currentUser: null }, storage: {}, functions: {}, app: {} }))
vi.mock('firebase/firestore', async original => ({ ...(await original<object>()), collection: () => ({}), doc: () => ({}), onSnapshot: () => () => {} }))
const { DOCUMENT_SPECS } = await import('./documents')
const { DEFAULT_PERMISSIONS, FINANCE_PAGES, ROLES, canCreate, canView, sanitizePermissions, withPermissions } = await import('./roles')
const { PermissionsSection } = await import('../pages/crmSettings/PermissionsSection')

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

const role = (id: string) => ({ ...ROLES.find(item => item.id === id)!, builtIn: true })
const custom = { id: 'site-clerk', label: 'Site clerk', person: '', email: '', description: '', home: 'leads' as const, view: ['leads' as const], create: ['leads' as const] }
// What a browser makes of the stored settings document.
const read = (doc: Row) => DOCUMENT_SPECS.crm_settings.fromRemote(doc as never)
const write = (settings: unknown) => JSON.parse(JSON.stringify(DOCUMENT_SPECS.crm_settings.toRemote(settings as never))) as Row
const stored = (privacyRoles: unknown, extra: Row = {}) => ({ permissions: { ...DEFAULT_PERMISSIONS, privacyRoles, ...extra } })
const given = (who: any, doc: Row) => withPermissions(who, read(doc).permissions)

describe('the Privacy page', () => {
  it('appears for a role when it is added and goes when it is taken off, changing no other page', () => {
    for (const who of [...ROLES.filter(({ id }) => !['admin', 'gre-desk'].includes(id)).map(({ id }) => role(id)), custom]) {
      const [without, listed] = [given(who, stored([])), given(who, stored([who.id]))]
      expect([canView(without, 'privacy'), canView(listed, 'privacy')], who.id).toEqual([false, true])
      expect(listed.view.filter(page => page !== 'privacy')).toEqual(without.view)
      expect([listed.home, listed.create, listed.ownOnly]).toEqual([without.home, without.create, without.ownOnly])
      expect(canCreate(listed, 'privacy')).toBe(false)
    }
  })
  it('a role with finance pages gets both, once each', () => {
    const view = given(role('accounts'), stored(['accounts', 'accounts'], { financeRoles: ['accounts'] })).view
    for (const page of [...FINANCE_PAGES, 'privacy']) expect(view.filter(item => item === page)).toHaveLength(1)
  })
  it('never for the GRE desk, however it is listed, built in or not', () => {
    for (const list of [['gre-desk'], ['gre-desk', 'manager'], ['gre-desk', 'gre-desk']]) for (const builtIn of [true, false]) {
      expect(canView(given({ ...role('gre-desk'), builtIn }, stored(list)), 'privacy')).toBe(false)
    }
  })
  it('admin keeps it whatever the list says, and its own finance and home pages', () => {
    for (const list of [[], ['admin'], null, 'manager', undefined]) expect(canView(given(role('admin'), stored(list)), 'privacy')).toBe(true)
  })
  it.each([[undefined], [null], ['manager'], [{ manager: true }], [[1, null, { id: 'manager' }]], [['Manager']], [['constructor', '__proto__']]])('a broken list %j gives it to nobody and breaks nothing', list => {
    for (const who of [role('manager'), role('executive'), custom]) expect(canView(given(who, stored(list)), 'privacy')).toBe(false)
  })
  it('settings saved before the release have no list: every role is as it was, except admin\'s new page', () => {
    const doc = stored(undefined); delete (doc.permissions as Row).privacyRoles
    for (const { id } of ROLES) expect(canView(given(role(id), doc), 'privacy')).toBe(id === 'admin')
    expect(() => withPermissions(role('manager'), doc.permissions as never)).not.toThrow()
  })
  it('as a landing page it works only while the role has it', () => {
    const landing = { landing: { manager: 'privacy' } }
    expect(given(role('manager'), stored(['manager'], landing)).home).toBe('privacy')
    expect(given(role('manager'), stored([], landing)).home).toBe(role('manager').home)
  })
})

describe('saving the CRM settings keeps the list', () => {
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
  const saved = (save: ReturnType<typeof vi.fn>, remote: Row) => write(save.mock.calls[save.mock.calls.length - 1][0](read(remote))).permissions

  it('any other section saved from the newest settings', () => {
    expect(write({ ...read(stored(['manager', 'site-clerk'])), lists: read({}).lists }).permissions.privacyRoles).toEqual(['manager', 'site-clerk'])
  })
  it.each([[[], ['hr']], [['manager'], []], [['manager'], ['manager', 'site-clerk']]])('a tab opened when the list was %j saves over %j without changing it', async (then, now) => {
    const { save, tick, submit } = await open(read(stored(then)))
    await tick(0, true)
    await submit()
    const result = saved(save, stored(now))
    expect(result.privacyRoles).toEqual(now)
    expect(result.pricingRoles).toHaveLength(1)
  })
  it('a tab holding settings from before the list existed', async () => {
    const old = read({}) as any
    const { privacyRoles: _none, ...before } = old.permissions
    const { save, tick, submit } = await open({ ...old, permissions: before })
    await tick(0, true)
    await submit()
    expect(saved(save, stored(['manager'])).privacyRoles).toEqual(['manager'])
  })
  it('Reset to defaults, then Save', async () => {
    const { page, save, submit } = await open(read(stored(['manager'], { bookingRoles: ['executive'] })))
    const reset = page.all().find(host => host.type === 'button' && /[Rr]eset/.test(String(host.children[0])))!
    reset.props.onClick()
    await page.flush()
    await submit()
    expect(saved(save, stored(['manager'], { bookingRoles: ['executive'] }))).toMatchObject({ privacyRoles: ['manager'], bookingRoles: DEFAULT_PERMISSIONS.bookingRoles })
  })
  it('the section itself offers no tick for it and does not name the GRE desk', async () => {
    const { page } = await open(read(stored(['manager'])))
    expect(page.text()).not.toMatch(/privacy roles/i)
    expect(page.text()).not.toContain(ROLES.find(({ id }) => id === 'gre-desk')!.label)
  })
  it('sanitizing twice changes nothing', () => {
    const once = sanitizePermissions(stored(['manager', 'admin', 'hr']).permissions)
    expect(sanitizePermissions(once)).toEqual(once)
    expect(once.privacyRoles).toEqual(['manager', 'hr'])
  })
})
