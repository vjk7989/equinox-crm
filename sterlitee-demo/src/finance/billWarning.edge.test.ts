// R9: the duplicate warning on the Bills screen stays until it is closed; an ordinary bill behaves as it always did.
import * as React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ bills: [] as Record<string, unknown>[], notify: vi.fn(), done: undefined as undefined | ((message: string, stays: boolean) => void) }))
vi.mock('../firebase', () => ({ db: {}, functions: {} }))
vi.mock('firebase/firestore', () => ({ collection: vi.fn(), where: vi.fn(), query: vi.fn(), onSnapshot: vi.fn(), doc: vi.fn() }))
vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn() }))
vi.mock('../crm/context', () => ({ useCrm: () => ({ user: { email: 'a@x.com', name: 'A' }, role: { id: 'admin', label: 'Admin' }, notify: state.notify }) }))
vi.mock('./financeClient', async original => ({ ...await original<object>(), useCollection: (name: string) => ({ rows: name === 'crm_bills' ? state.bills : [], loading: false, failed: false, retry: () => {} }) }))
// The form itself is tested elsewhere; here only what the page does with its answer.
vi.mock('./BillDialog', async original => ({ ...await original<object>(), BillDialog: ({ onDone }: { onDone: (message: string, stays: boolean) => void }) => { state.done = onDone; return 'the bill form' } }))
const { PayablesPage } = await import('../pages/Payables')
const { payableLines } = await import('./financeClient')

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

const NOTE = 'Bill B/8 recorded. Check it: Bill B/7 from this vendor has the same date and total.'
beforeEach(() => { state.notify.mockClear(); state.done = undefined; state.bills = [] })

describe('after a bill is saved', () => {
  const open = async () => {
    const page = mount(createElement(PayablesPage))
    await page.flush()
    await page.click('Record bill')
    expect(page.text()).toContain('the bill form')
    return page
  }
  it('a warning closes the form and stays on the page until it is closed', async () => {
    const page = await open()
    state.done!(NOTE, true)
    await page.flush()
    expect(page.text()).not.toContain('the bill form')
    expect(page.text()).toContain(NOTE)
    expect(state.notify).not.toHaveBeenCalled()
    await page.click('Close')
    expect(page.text()).not.toContain(NOTE)
  })
  it('without one the form closes with the usual short message and nothing stays', async () => {
    const page = await open()
    state.done!('Bill B/8 recorded.', false)
    await page.flush()
    expect(page.text()).not.toContain('the bill form')
    expect(page.text()).not.toContain('Bill B/8 recorded.')
    expect(state.notify.mock.calls).toEqual([['Bill B/8 recorded.']])
  })
  it('a second warning replaces the first', async () => {
    const page = await open()
    state.done!(NOTE, true)
    await page.flush()
    await page.click('Record bill')
    state.done!(NOTE.replace('B/8', 'B/9'), true)
    await page.flush()
    expect(page.text()).toContain('Bill B/9 recorded')
    expect(page.text()).not.toContain('Bill B/8 recorded')
  })
})

describe('bills offered for payment', () => {
  const bill = (id: string, extra: object = {}) => ({ id, vendorId: 'v1', status: 'open', netPayablePaise: 100, paidPaise: 0, ...extra })
  it('leave out only bills on hold: a warned bill, a released one and an older one stay', () => {
    const rows = [bill('old'), bill('warned', { duplicateNote: 'x', duplicateHold: false }), bill('released', { hold: false, holdReason: 'x' }), bill('held', { hold: true }), bill('cancelled', { status: 'cancelled' }), bill('other', { vendorId: 'v2' })]
    const offered = JSON.stringify(payableLines(rows as never, [], 'v1'))
    expect(rows.map(row => row.id).filter(id => offered.includes(`"${id}"`))).toEqual(['old', 'warned', 'released'])
  })
})
