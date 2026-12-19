import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Hook mode: call GrePortrait as a function, capture its effects and setters without a DOM.
type HookState = { calls: number; overrides: Record<number, unknown>; setters: Record<number, ReturnType<typeof vi.fn>>; effects: (() => void | (() => void))[] }
let hooks: HookState | null = null
vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>()
  return {
    ...actual,
    useState: (initial: unknown) => {
      if (!hooks) return actual.useState(initial)
      const index = hooks.calls++
      const setter = vi.fn()
      hooks.setters[index] = setter
      return [index in hooks.overrides ? hooks.overrides[index] : initial, setter]
    },
    useRef: (initial: unknown) => (hooks ? { current: initial } : actual.useRef(initial)),
    useCallback: (fn: unknown, deps: unknown[]) => (hooks ? fn : actual.useCallback(fn as () => void, deps)),
    useEffect: (effect: () => void | (() => void), deps?: unknown[]) => (hooks ? void hooks.effects.push(effect) : actual.useEffect(effect, deps)),
  }
})

const { GrePortrait, EMPTY_PORTRAIT } = await import('./GrePortrait')

type ElProps = Record<string, unknown> & { onClick?: () => void }
type Props = Parameters<typeof GrePortrait>[0]
// useEffect order in GrePortrait: 0 not-permitted report, 1 attach stream, 2 auto-start, 3 stop on unmount.
const EFFECT = { report: 0, autoStart: 2, unmount: 3 }
const STATE = { live: 0, note: 1 }
const flush = () => new Promise(resolve => setTimeout(resolve, 0))

function call(p: Props, overrides: Record<number, unknown> = {}) {
  hooks = { calls: 0, overrides, setters: {}, effects: [] }
  try {
    const tree = (GrePortrait as unknown as (value: Props) => ReactElement)(p)
    return { tree, effects: hooks.effects, setters: hooks.setters }
  } finally {
    hooks = null
  }
}
function buttons(node: ReactNode, out: ReactElement<ElProps>[] = []) {
  if (Array.isArray(node)) node.forEach(n => buttons(n, out))
  else if (isValidElement<Record<string, unknown>>(node)) {
    if (node.type === 'button') out.push(node)
    buttons(node.props.children as ReactNode, out)
  }
  return out
}
const label = (el: ReactElement<ElProps>) => {
  const c = el.props.children
  return (Array.isArray(c) ? c : [c]).filter(x => typeof x === 'string').join('').trim()
}
const button = (tree: ReactNode, text: string) => buttons(tree).find(b => label(b) === text)
const html = (p: Props) => renderToStaticMarkup(createElement(GrePortrait, p))
function fakeCamera() {
  const stop = vi.fn()
  const getUserMedia = vi.fn(async () => ({ getTracks: () => [{ stop }] }))
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
  return { stop, getUserMedia }
}

afterEach(() => vi.unstubAllGlobals())

describe('GrePortrait: photos off (H0.1 allowed=false)', () => {
  it('shows "Photos are off for this desk" and no camera or decline controls', () => {
    const out = html({ value: EMPTY_PORTRAIT, onChange: vi.fn(), allowed: false })
    expect(out).toContain('Photos are off for this desk')
    expect(out).not.toContain('<video')
    expect(out).not.toContain('Visitor prefers no photo')
    expect(out).not.toContain('type="file"')
  })
  it('reports not-permitted', () => {
    const onChange = vi.fn()
    call({ value: EMPTY_PORTRAIT, onChange, allowed: false }).effects[EFFECT.report]()
    expect(onChange).toHaveBeenCalledWith({ declined: false, notPermitted: true })
  })
  it('drops a captured photo when photos are turned off', () => {
    const onChange = vi.fn()
    call({ value: { data: 'data:image/jpeg;base64,AAA', declined: false }, onChange, allowed: false }).effects[EFFECT.report]()
    expect(onChange).toHaveBeenCalledWith({ declined: false, notPermitted: true })
  })
  it('reports only once: no second onChange when already not-permitted', () => {
    const onChange = vi.fn()
    call({ value: { declined: false, notPermitted: true }, onChange, allowed: false }).effects[EFFECT.report]()
    expect(onChange).not.toHaveBeenCalled()
  })
  it('never opens the camera', async () => {
    const cam = fakeCamera()
    call({ value: EMPTY_PORTRAIT, onChange: vi.fn(), allowed: false }).effects[EFFECT.autoStart]()
    await flush()
    expect(cam.getUserMedia).not.toHaveBeenCalled()
  })
  it('clears not-permitted when the admin turns photos back on', () => {
    const onChange = vi.fn()
    call({ value: { declined: false, notPermitted: true }, onChange, allowed: true }).effects[EFFECT.report]()
    expect(onChange).toHaveBeenCalledWith({ declined: false })
  })
  it('allowed with a plain empty value reports nothing', () => {
    const onChange = vi.fn()
    call({ value: EMPTY_PORTRAIT, onChange, allowed: true }).effects[EFFECT.report]()
    expect(onChange).not.toHaveBeenCalled()
  })
})

describe('GrePortrait: decline (H0.1 "Visitor prefers no photo")', () => {
  it('records declined and drops any photo', () => {
    const onChange = vi.fn()
    button(call({ value: EMPTY_PORTRAIT, onChange, allowed: true }).tree, 'Visitor prefers no photo')?.props.onClick?.()
    expect(onChange).toHaveBeenCalledWith({ declined: true })
  })
  it('a declined value shows "No photo" and offers to take one instead', () => {
    const out = html({ value: { declined: true }, onChange: vi.fn(), allowed: true, active: false })
    expect(out).toContain('No photo')
    expect(out).toContain('Take a photo instead')
    expect(out).not.toContain('Visitor prefers no photo')
  })
  it('taking a photo instead clears the decline', async () => {
    fakeCamera()
    const onChange = vi.fn()
    button(call({ value: { declined: true }, onChange, allowed: true }).tree, 'Take a photo instead')?.props.onClick?.()
    await flush()
    expect(onChange).toHaveBeenCalledWith({ declined: false })
  })
  it('a captured photo shows Retake and the image', () => {
    const out = html({ value: { data: 'data:image/jpeg;base64,AAA', declined: false }, onChange: vi.fn(), allowed: true, active: false })
    expect(out).toContain('Retake')
    expect(out).toContain('alt="Captured portrait"')
  })
  it('auto-start does not open the camera once declined', async () => {
    const cam = fakeCamera()
    call({ value: { declined: true }, onChange: vi.fn(), allowed: true }).effects[EFFECT.autoStart]()
    await flush()
    expect(cam.getUserMedia).not.toHaveBeenCalled()
  })
  it('auto-start waits for active (no category yet)', async () => {
    const cam = fakeCamera()
    call({ value: EMPTY_PORTRAIT, onChange: vi.fn(), allowed: true, active: false }).effects[EFFECT.autoStart]()
    await flush()
    expect(cam.getUserMedia).not.toHaveBeenCalled()
  })
})

describe('GrePortrait: camera lifecycle (H0.1)', () => {
  it('asks for the front camera without audio', async () => {
    const cam = fakeCamera()
    call({ value: EMPTY_PORTRAIT, onChange: vi.fn(), allowed: true }).effects[EFFECT.autoStart]()
    await flush()
    expect(cam.getUserMedia).toHaveBeenCalledWith(expect.objectContaining({ audio: false, video: expect.objectContaining({ facingMode: 'user' }) }))
  })
  it('stops the camera on unmount', async () => {
    const cam = fakeCamera()
    const { tree, effects } = call({ value: EMPTY_PORTRAIT, onChange: vi.fn(), allowed: true })
    button(tree, 'Start camera')?.props.onClick?.()
    await flush()
    const cleanup = effects[EFFECT.unmount]() as () => void
    cleanup()
    expect(cam.stop).toHaveBeenCalled()
  })
  it('decline while live stops the camera', async () => {
    const cam = fakeCamera()
    const { tree } = call({ value: EMPTY_PORTRAIT, onChange: vi.fn(), allowed: true })
    button(tree, 'Start camera')?.props.onClick?.()
    await flush()
    button(tree, 'Visitor prefers no photo')?.props.onClick?.()
    expect(cam.stop).toHaveBeenCalled()
  })
  it('no camera API: tells the GRE to use the device camera', async () => {
    vi.stubGlobal('navigator', {})
    const { tree, setters } = call({ value: EMPTY_PORTRAIT, onChange: vi.fn(), allowed: true })
    button(tree, 'Start camera')?.props.onClick?.()
    await flush()
    expect(setters[STATE.note]).toHaveBeenCalledWith(expect.stringContaining('Use device camera'))
  })
  it('a denied camera falls back with the same note and no live phase', async () => {
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn(async () => { throw new Error('NotAllowedError') }) } })
    const { tree, setters } = call({ value: EMPTY_PORTRAIT, onChange: vi.fn(), allowed: true })
    button(tree, 'Start camera')?.props.onClick?.()
    await flush()
    expect(setters[STATE.live]).toHaveBeenLastCalledWith(null)
    expect(setters[STATE.note]).toHaveBeenCalledWith(expect.stringContaining('Use device camera'))
  })
})
