import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// No DOM here: the two hooks are replayed by hand and the node is a stand-in.
const hooks = vi.hoisted(() => ({ refs: [] as { current: any }[], at: 0, effects: [] as { run: () => any; once: boolean }[] }))
vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useRef: (value: unknown) => (hooks.refs[hooks.at++] ??= { current: value }),
  useEffect: (run: () => any, deps?: unknown[]) => { hooks.effects.push({ run, once: Boolean(deps) }) },
}))

const { Banner } = await import('./Banner')

let reduced = false
const body = {}
const page = { activeElement: body as object, body }

beforeEach(() => {
  hooks.refs = []
  reduced = false
  page.activeElement = body
  vi.useFakeTimers()
  vi.stubGlobal('window', { matchMedia: () => ({ matches: reduced }) })
  vi.stubGlobal('document', page)
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

function refusal(dialog: any = null) {
  const node = { textContent: '', scrollIntoView: vi.fn(), focus: vi.fn(), closest: () => dialog }
  const stops: (() => void)[] = []
  let mounted = false
  const draw = (text: string) => {
    hooks.at = 0
    hooks.effects = []
    const outer = Banner({ tone: 'bad', children: text, refusal: true }) as any
    const view = outer.type(outer.props)
    view.ref.current = node
    node.textContent = text
    for (const effect of hooks.effects) if (!effect.once || !mounted) { const stop = effect.run(); if (stop) stops.push(stop) }
    mounted = true
    return view
  }
  return { node, draw, unmount: () => stops.forEach(stop => stop()) }
}

const fakeDialog = () => {
  const listeners: ((event: any) => void)[] = []
  const inside = {}
  return {
    inside,
    listeners,
    contains: (target: unknown) => target === inside,
    addEventListener: (_: string, listener: (event: any) => void) => listeners.push(listener),
    removeEventListener: (_: string, listener: (event: any) => void) => listeners.splice(listeners.indexOf(listener), 1),
    tap(onButton = true) { listeners.forEach(listener => listener({ target: { closest: () => (onButton ? {} : null) } })); vi.runAllTimers() },
  }
}

describe('Banner', () => {
  it('a plain banner takes no focus and is not a tab stop', () => {
    const view = Banner({ tone: 'bad', children: 'x' }) as any
    expect([view.type, view.ref, view.props.tabIndex, view.props.role]).toEqual(['div', null, undefined, 'alert'])
    expect(hooks.refs).toHaveLength(0)
  })
})

describe('Banner refusal', () => {
  it('is scrolled into view and focused, without being a tab stop', () => {
    const banner = refusal()
    const view = banner.draw('No')
    expect([view.props.tabIndex, view.props.role]).toEqual([-1, 'alert'])
    expect(banner.node.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', behavior: 'smooth' })
    expect(banner.node.focus).toHaveBeenCalledWith({ preventScroll: true })
  })

  it('does not glide when the person asked for less motion', () => {
    reduced = true
    const banner = refusal()
    banner.draw('No')
    expect(banner.node.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', behavior: 'auto' })
  })

  it('takes focus again only when the words change', () => {
    const banner = refusal()
    banner.draw('No')
    banner.draw('No')
    expect(banner.node.focus).toHaveBeenCalledTimes(1)
    banner.draw('Still no')
    expect(banner.node.focus).toHaveBeenCalledTimes(2)
  })

  it('is shown again by a dialog button, unless another question holds the focus', () => {
    const dialog = fakeDialog()
    const banner = refusal(dialog)
    banner.draw('No')
    dialog.tap()
    expect(banner.node.focus).toHaveBeenCalledTimes(2)
    page.activeElement = dialog.inside
    dialog.tap()
    expect(banner.node.focus).toHaveBeenCalledTimes(3)
    dialog.tap(false)
    page.activeElement = {}
    dialog.tap()
    expect(banner.node.focus).toHaveBeenCalledTimes(3)
    banner.unmount()
    expect(dialog.listeners).toHaveLength(0)
  })
})
