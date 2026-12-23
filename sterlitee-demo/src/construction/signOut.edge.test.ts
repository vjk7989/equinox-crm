// R10: the Sign out step. Unsent site entries are warned about; everybody else leaves in one click; nothing can keep a person signed in.
import * as React from 'react'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearConstructionDrafts, draftKeys, writeDraft } from './drafts'
import { SignOutCheck } from './SignOutCheck'

const wait = globalThis.setTimeout

type Row = Record<string, any>
type Host = { type: string; props: Row; children: (Host | string)[] }
type Instance = { hooks: any[]; effects: (() => void)[]; alive: boolean }

// No DOM library is installed, so this draws the real components with a small set of hooks. Only Dialog is replaced.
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
      await new Promise(resolve => wait(resolve, 0))
      if (dirty) { dirty = false; draw() }
    }
  }
  const all = (nodes = tree): Host[] => nodes.flatMap(node => (typeof node === 'string' ? [] : [node, ...all(node.children)]))
  const text = (nodes: (Host | string)[] = tree): string => nodes.map(node => (typeof node === 'string' ? node : text(node.children))).join('')
  const button = (label: string) => all().find(node => node.type === 'button' && (node.props['aria-label'] ?? text(node.children)) === label)
  // An open dialog covers the page, so its fields win.
  const scope = () => { const dialog = all().filter(node => node.type === 'dialog').slice(-1)[0]; return all(dialog ? dialog.children : tree) }
  const fields = (label: string) => scope().filter(node => node.type === 'label' && text(node.children).replace(' (optional)', '').trim() === label)
    .map(node => scope().find(row => row.props.id === node.props.htmlFor && node.props.htmlFor) ?? all(node.children).find(row => row.type === 'input')!)
  const click = async (label: string) => {
    const found = button(label)
    if (!found || found.props.disabled) throw new Error(`No usable button "${label}"`)
    found.props.onClick({ preventDefault() {} })
    await flush()
  }
  const change = async (label: string, value: string | boolean, index = 0) => {
    const found = fields(label)[index]
    if (!found || found.props.disabled) throw new Error(`No usable field "${label}"`)
    found.props.onChange({ target: { value, checked: value } })
    await flush()
  }
  const openRow = async (words: string) => {
    const found = all().find(node => node.type === 'tr' && node.props.onClick && text(node.children).includes(words))
    if (!found) throw new Error(`No row "${words}"`)
    found.props.onClick()
    await flush()
  }
  const attributes = () => all().flatMap(node => ['title', 'aria-label', 'href', 'placeholder', 'value'].map(key => node.props[key]).filter(value => typeof value === 'string')).join('\n')
  draw()
  return { all, words: (node: Host) => text(node.children), within: (node: Host) => all(node.children), text: () => text(), button, fields, click, openRow, change, flush, attributes, update: async (next: React.ReactElement) => { root = next; draw(); await flush() } }
}


const ME = 'me@x.com'
const OTHER = 'me@x.com.au'
const entry = { savedAt: Date.now(), title: 'typed' }
const signOut = vi.fn()
const cancel = vi.fn()
const press = async () => {
  const page = mount(createElement(SignOutCheck, { email: ME, onSignOut: signOut, onCancel: cancel }))
  await page.flush()
  return page
}
beforeEach(async () => {
  signOut.mockReset()
  cancel.mockReset()
  for (const who of [ME, OTHER, 'some@x.com']) await clearConstructionDrafts(who)
})
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

describe('pressing Sign out', () => {
  it('with nothing unsent: signs out once, at once, without a question', async () => {
    const page = await press()
    expect(signOut).toHaveBeenCalledTimes(1)
    expect(page.text()).toBe('')
  })
  it('with only kept lists and the last project: no question, and they are removed', async () => {
    await writeDraft(`${ME}|cache|P`, { savedAt: 1 })
    await writeDraft(`${ME}|project`, 'P')
    await press()
    expect(signOut).toHaveBeenCalledTimes(1)
    expect(await draftKeys(`${ME}|`)).toEqual([])
  })
  it('with unsent entries: says how many and waits', async () => {
    await writeDraft(`${ME}|report|P|2026-12-22`, entry)
    await writeDraft(`${ME}|snag|P|new`, entry)
    const page = await press()
    expect(page.text()).toContain('2 construction entries have not been sent. Signing out removes them from this phone.')
    expect(signOut).not.toHaveBeenCalled()
  })
  it('Cancel keeps the entries and the session', async () => {
    await writeDraft(`${ME}|snag|P|new`, entry)
    const page = await press()
    await page.click('Cancel')
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(signOut).not.toHaveBeenCalled()
    expect(await draftKeys(`${ME}|`)).toHaveLength(1)
  })
  it("confirming removes this person's entries only, then signs out once however often it is pressed", async () => {
    for (const who of [ME, OTHER, 'some@x.com']) await writeDraft(`${who}|snag|P|new`, entry)
    const page = await press()
    const found = page.all().filter(node => node.type === 'button' && page.words(node) === 'Sign out')[0]
    found.props.onClick()
    found.props.onClick()
    await page.flush()
    expect(signOut).toHaveBeenCalledTimes(1)
    expect(await draftKeys(`${ME}|`)).toEqual([])
    expect([await draftKeys(`${OTHER}|`), await draftKeys('some@x.com|')].map(keys => keys.length)).toEqual([1, 1])
  })
  it("another person's entries on the phone are neither mentioned nor removed", async () => {
    await writeDraft(`${OTHER}|snag|P|new`, entry)
    await press()
    expect(signOut).toHaveBeenCalledTimes(1)
    expect(await draftKeys(`${OTHER}|`)).toHaveLength(1)
  })
  it.each<[string, () => unknown]>([
    ['refuses to open', () => { throw new DOMException('denied', 'SecurityError') }],
    ['fails to open', () => { const request: Row = { error: new Error('broken') }; queueMicrotask(() => request.onerror()); return request }],
  ])('a phone store that %s does not stop the person', async (_name, open) => {
    vi.stubGlobal('indexedDB', { open })
    await press()
    expect(signOut).toHaveBeenCalledTimes(1)
  })
  it('a phone store that never answers holds them 5 seconds at most', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('indexedDB', { open: () => ({}) })
    mount(createElement(SignOutCheck, { email: ME, onSignOut: signOut, onCancel: cancel }))
    await vi.advanceTimersByTimeAsync(5000)
    expect(signOut).toHaveBeenCalledTimes(1)
  })
})

describe('leaving without the button', () => {
  const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8')
  it('the 30 minute and 12 hour sign-out, and the closed-account screen, go straight to signOut', () => {
    expect(app).toMatch(/useSession\(Boolean\(user && role\), \(\) => \(awaitingFirstSync \? null : crmSettings\.security\), signOut\)/)
    expect(app).toMatch(/<NoAccess [^>]*onSignOut=\{signOut\}/)
    expect(app.match(/setLeaving\(true\)/g)).toHaveLength(2)
  })
  it('an open question does not keep the session or lose the entries when time runs out', async () => {
    await writeDraft(`${ME}|snag|P|new`, entry)
    const page = await press()
    // The session ends underneath: the app, and the question with it, goes away.
    await page.update(createElement('div', null))
    expect(page.text()).toBe('')
    expect(await draftKeys(`${ME}|`)).toHaveLength(1)
  })
  it('a closed account clears its own entries even when the phone store is broken, without an unhandled error', async () => {
    const effect = /useEffect\(\(\) => \{ if \(noRole [^\n]*clearConstructionDrafts\(email\)([^\n]*)\}, \[noRole/.exec(app)
    expect(effect?.[1]).toContain('catch')
  })
})
