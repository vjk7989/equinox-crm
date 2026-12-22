// Focus inside Dialog while its buttons are disabled or removed. The suite has no browser, so elements are small stand-ins:
// this proves what Dialog decides, not that a browser reports the loss of focus the same way.
import * as React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Dialog } from './Dialog'

type Row = Record<string, any>
class Item {
  children: Item[] = []
  parent: Item | null = null
  disabled = false
  shown = true
  constructor(public name: string, public part = '') {}
  add(...items: Item[]) { for (const item of items) { item.parent = this; this.children.push(item) } return this }
  remove() { this.parent!.children = this.parent!.children.filter(other => other !== this); this.parent = null; if (page.activeElement === this) page.activeElement = page.body }
  all(): Item[] { return this.children.flatMap(child => [child, ...child.all()]) }
  contains(other: Item | null) { return other === this || this.all().includes(other!) }
  querySelector(what: string) { return this.all().find(item => (what === '[role="dialog"]' ? item.name === 'dialog' : `.${item.part}` === what)) ?? null }
  querySelectorAll() { return this.all().filter(item => item.name === 'button' && !item.disabled) }
  matches(what: string) { if (what !== ':disabled') throw new Error(what); return this.disabled }
  getClientRects() { return this.shown ? [1] : [] }
  focus() { page.activeElement = this }
}
const body = new Item('body')
const page = { body, activeElement: body as Item | null, contains: (item: Item) => body.contains(item) }
let watchers: { tell: () => void; target?: Item; options?: Row; on: boolean }[] = []

const internals = (React as any).__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED
const open = (props: Row = {}, buttons = 2) => {
  const box = new Item('box')
  const close = new Item('button', 'x')
  const inside = Array.from({ length: buttons }, () => new Item('button'))
  box.add(close, new Item('part', 'mo-b'), new Item('part', 'mo-f').add(...inside))
  body.add(box)
  const onClose = vi.fn()
  const hooks: any[] = []
  let effects: (() => any)[] = []
  let output: any
  const draw = (extra: Row = {}) => {
    let at = 0
    const slot = (make: () => any) => { const index = at++; if (index >= hooks.length) hooks.push(make()); return hooks[index] }
    const before = internals.ReactCurrentDispatcher.current
    internals.ReactCurrentDispatcher.current = {
      useRef: (value: any) => slot(() => ({ current: value })),
      useState: (value: any) => { const cell = slot(() => ({ value })); return [cell.value, (next: any) => { cell.value = next }] },
      useEffect: (run: () => any) => { slot(() => { effects.push(run); return {} }) },
    }
    try { output = Dialog({ title: 'T', onClose, children: null, ...props, ...extra } as any) } finally { internals.ReactCurrentDispatcher.current = before }
    hooks[0].current = box
  }
  draw()
  const stops = effects.map(run => run())
  effects = []
  const key = (name: string, shiftKey = false) => { const event = { key: name, shiftKey, preventDefault: vi.fn(), stopPropagation: vi.fn() }; output.props.children[0].props.onKeyDown(event); return event }
  return { box, close, inside, onClose, draw, key, tell: () => watchers.filter(({ on, target }) => on && target === box).forEach(({ tell }) => tell()), unmount: () => { stops.forEach(stop => stop?.()); box.remove() } }
}

beforeEach(() => {
  body.children = []; page.activeElement = body; watchers = []
  vi.stubGlobal('document', page)
  vi.stubGlobal('MutationObserver', class {
    entry: (typeof watchers)[number]
    constructor(tell: () => void) { this.entry = { tell, on: false }; watchers.push(this.entry) }
    observe(target: Item, options: Row) { Object.assign(this.entry, { target, options, on: true }) }
    disconnect() { this.entry.on = false }
  })
})
afterEach(() => vi.unstubAllGlobals())

describe('focus while something inside changes', () => {
  it('starts on the first button of the footer, and watches everything inside for disabling and removal', () => {
    const { box, inside } = open()
    expect(page.activeElement).toBe(inside[0])
    expect(watchers).toHaveLength(1)
    expect(watchers[0]).toMatchObject({ target: box, options: { subtree: true, childList: true, attributeFilter: ['disabled'] } })
  })
  it('the focused button is disabled, whether or not the browser drops its focus: the box takes it', () => {
    for (const dropped of [false, true]) {
      const { box, inside, tell, unmount } = open()
      inside.forEach(item => { item.disabled = true })
      if (dropped) page.activeElement = body
      tell()
      expect(page.activeElement).toBe(box)
      unmount()
    }
  })
  it('the focused button is removed, or nothing has focus at all: the box takes it', () => {
    const { box, inside, tell } = open()
    inside[0].remove(); tell()
    expect(page.activeElement).toBe(box)
    page.activeElement = null; tell()
    expect(page.activeElement).toBe(box)
  })
  it('focus is left alone on a usable button, when another one is disabled, and outside the dialog', () => {
    const { inside, tell } = open()
    inside[1].disabled = true; tell()
    expect(page.activeElement).toBe(inside[0])
    const undo = new Item('button'); body.add(undo); undo.focus(); tell()
    expect(page.activeElement).toBe(undo)
  })
  it('a dialog opened inside looks after its own focus; once it is gone this one does again', () => {
    const { box, inside, tell } = open()
    const inner = new Item('dialog'); box.children[1].add(inner)
    inside[0].disabled = true; page.activeElement = body; tell()
    expect(page.activeElement).toBe(body)
    inner.remove(); tell()
    expect(page.activeElement).toBe(box)
  })
  it('closing stops watching and gives focus back to what opened it, unless that is gone', () => {
    const opener = new Item('button'); body.add(opener); opener.focus()
    const one = open(); one.unmount()
    expect(page.activeElement).toBe(opener)
    expect(watchers.every(({ on }) => !on)).toBe(true)
    const two = open(); opener.remove(); two.unmount()
    expect(page.activeElement).not.toBe(opener)
  })
})

describe('keys while saving', () => {
  it('Tab stays put both ways when every button is disabled or hidden', () => {
    const { box, close, inside, key, draw } = open()
    draw({ busy: true })
    close.disabled = true; inside[0].disabled = true; inside[1].shown = false; box.focus()
    for (const back of [false, true]) expect(key('Tab', back).preventDefault).toHaveBeenCalledTimes(1)
    expect(page.activeElement).toBe(box)
  })
  it('from the box itself Tab goes to a button inside once they work again', () => {
    for (const back of [false, true]) {
      const { box, close, inside, key, unmount } = open()
      box.focus(); key('Tab', back)
      expect([close, ...inside, box]).toContain(page.activeElement)
      expect(back ? page.activeElement : close).toBe(back ? inside[1] : close)
      unmount()
    }
  })
  it('one button left: Tab stays on it in both directions', () => {
    const { close, key } = open({}, 0)
    close.focus()
    for (const back of [false, true]) { expect(key('Tab', back).preventDefault).toHaveBeenCalled(); expect(page.activeElement).toBe(close) }
  })
  it('Escape does nothing while saving, and closes once when it is over', () => {
    const { key, onClose, draw } = open()
    draw({ busy: true }); key('Escape')
    expect(onClose).not.toHaveBeenCalled()
    draw({ busy: false }); expect(key('Escape').stopPropagation).toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
