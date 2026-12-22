import { Fragment, isValidElement, type ReactElement, type ReactNode } from 'react'

// A small stateful renderer for tests: this repo has no DOM test library. Use with vi.mock('react', ...) and miniHooks(actual).
type Effect = { run: () => void | (() => void); deps?: unknown[]; stop?: void | (() => void); due: boolean }
type Instance = { slots: unknown[]; next: number; seen: boolean }
export type Host = { type: string; props: Record<string, unknown>; children: (Host | string)[] }
type Root = { instances: Map<string, Instance>; dirty: boolean }

let root: Root | null = null
let current: Instance | null = null
const same = (a?: unknown[], b?: unknown[]) => Boolean(a && b && a.length === b.length && a.every((value, index) => Object.is(value, b[index])))

export function miniHooks<TReact extends object>(actual: TReact): TReact {
  const real = actual as unknown as Record<string, (...args: unknown[]) => unknown>
  const slot = <TValue,>(make: () => TValue) => { const own = current!; const at = own.next++; if (!(at in own.slots)) own.slots[at] = make(); return { own, at, value: own.slots[at] as TValue } }
  const useMemo = (make: () => unknown, deps?: unknown[]) => {
    if (!current) return real.useMemo(make, deps)
    const { own, at, value } = slot(() => ({ deps, value: make() }))
    if (!same(value.deps, deps)) own.slots[at] = { deps, value: make() }
    return (own.slots[at] as { value: unknown }).value
  }
  const useEffect = (run: Effect['run'], deps?: unknown[]) => {
    if (!current) return real.useEffect(run, deps)
    const { value } = slot<Effect>(() => ({ run, due: true }))
    if (!same(value.deps, deps)) Object.assign(value, { run, deps, due: true })
  }
  return {
    ...actual,
    useState: (initial: unknown) => {
      if (!current) return real.useState(initial)
      const { own, at, value } = slot(() => (typeof initial === 'function' ? initial() : initial))
      const home = root!
      return [value, (next: unknown) => { const made = typeof next === 'function' ? next(own.slots[at]) : next; if (!Object.is(made, own.slots[at])) { own.slots[at] = made; home.dirty = true } }]
    },
    useRef: (initial: unknown) => (current ? slot(() => ({ current: initial })).value : real.useRef(initial)),
    useMemo,
    useCallback: (run: unknown, deps?: unknown[]) => (current ? useMemo(() => run, deps) : real.useCallback(run, deps)),
    useEffect,
    useLayoutEffect: useEffect,
    useId: () => (current ? 'id' : real.useId()),
    useContext: (context: { _currentValue: unknown }) => (current ? context._currentValue : real.useContext(context)),
  }
}

export const textOf = (node: Host | string): string => (typeof node === 'string' ? node : node.children.map(textOf).join(''))
export const findHosts = (nodes: (Host | string)[], test: (host: Host) => boolean): Host[] => nodes.flatMap(node => (typeof node === 'string' ? [] : [...(test(node) ? [node] : []), ...findHosts(node.children, test)]))

export function mount(make: () => ReactElement) {
  const own: Root = { instances: new Map(), dirty: false }
  let tree: (Host | string)[] = []
  const render = (node: ReactNode, path: string): (Host | string)[] => {
    if (node === null || node === undefined || typeof node === 'boolean') return []
    if (typeof node === 'string' || typeof node === 'number') return [String(node)]
    if (Array.isArray(node)) return node.flatMap((child, index) => render(child, `${path}/${isValidElement(child) && child.key !== null ? `k${child.key}` : index}`))
    if (!isValidElement(node)) return []
    const element = node as ReactElement<{ children?: ReactNode; value?: unknown }>
    const type = element.type as unknown as string | ((props: unknown) => ReactNode) | { type?: (props: unknown) => ReactNode; render?: (props: unknown, ref: null) => ReactNode; _context?: { _currentValue: unknown } }
    if ((type as unknown) === Fragment) return render(element.props.children, path)
    if (typeof type === 'string') return [{ type, props: element.props, children: render(element.props.children, `${path}/${type}`) }]
    if (typeof type === 'object' && type._context) {
      const context = type._context
      const before = context._currentValue
      context._currentValue = element.props.value
      try { return render(element.props.children, `${path}/ctx`) } finally { context._currentValue = before }
    }
    const run = typeof type === 'function' ? type : type.type ?? ((props: unknown) => type.render!(props, null))
    const key = `${path}/${run.name}`
    const instance = own.instances.get(key) ?? { slots: [], next: 0, seen: true }
    own.instances.set(key, instance)
    Object.assign(instance, { next: 0, seen: true })
    const outer = current
    current = instance
    let out: ReactNode
    try { out = run(element.props) } finally { current = outer }
    return render(out, key)
  }
  const effects = (instance: Instance) => instance.slots.filter((item): item is Effect => typeof item === 'object' && item !== null && 'due' in item && 'run' in item)
  const drop = (instance: Instance) => effects(instance).forEach(effect => { if (typeof effect.stop === 'function') effect.stop() })
  const refresh = () => {
    for (let pass = 0; pass < 50; pass++) {
      own.dirty = false
      root = own
      own.instances.forEach(instance => { instance.seen = false })
      tree = render(make(), '')
      root = null
      own.instances.forEach((instance, key) => { if (!instance.seen) { drop(instance); own.instances.delete(key) } })
      own.instances.forEach(instance => effects(instance).filter(effect => effect.due).forEach(effect => { if (typeof effect.stop === 'function') effect.stop(); effect.due = false; effect.stop = effect.run() }))
      if (!own.dirty) return
    }
    throw new Error('render loop')
  }
  refresh()
  const find = (test: (host: Host) => boolean) => findHosts(tree, test)
  const button = (label: string) => find(host => host.type === 'button' && textOf(host).includes(label))[0]
  return {
    refresh, find, button,
    text: () => tree.map(textOf).join(''),
    // Like a browser: a disabled button does nothing.
    click(host: Host | undefined) { if (!host) throw new Error('nothing to click'); if (host.props.disabled) return; (host.props.onClick as (event: unknown) => void)({}); refresh() },
    async settle() { for (let turn = 0; turn < 12; turn++) { await Promise.resolve(); if (own.dirty) refresh() } },
    unmount() { own.instances.forEach(drop); own.instances.clear() },
  }
}
