import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { shouldDismissOnKey, shouldDismissOnPointer } from './useDismiss'

// No DOM here, so elements are small stand-ins with the two methods the hook uses.
const el = (opts: { inside?: Element[]; nested?: boolean; ignored?: boolean } = {}): Element => ({
  contains: (other: Element) => other === (undefined as unknown) || (opts.inside ?? []).includes(other),
  closest: (selector: string) => ((opts.nested && selector.includes('role="menu"')) || (opts.ignored && selector.includes('tr[')) ? ({} as Element) : null),
}) as unknown as Element
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8').replace(/\r\n/g, '\n')

describe('shouldDismissOnPointer', () => {
  it('closes on a click outside', () => expect(shouldDismissOnPointer(el(), el(), 'tr[tabindex]')).toBe(true))
  it('stays open for a click inside the panel', () => {
    const target = el()
    expect(shouldDismissOnPointer(target, el({ inside: [target] }))).toBe(false)
  })
  it('stays open for a click in a nested dialog or menu', () => expect(shouldDismissOnPointer(el({ nested: true }), el())).toBe(false))
  it('leaves the opening row to its own handler', () => expect(shouldDismissOnPointer(el({ ignored: true }), el(), 'tr[tabindex]')).toBe(false))
})

describe('shouldDismissOnKey', () => {
  const key = (name: string, target: Element, defaultPrevented = false) => ({ key: name, target, defaultPrevented })
  it('Esc closes', () => expect(shouldDismissOnKey(key('Escape', el()), el())).toBe(true))
  it('other keys do not', () => expect(shouldDismissOnKey(key('Enter', el()), el())).toBe(false))
  it('Esc already handled elsewhere does not', () => expect(shouldDismissOnKey(key('Escape', el(), true), el())).toBe(false))
  it('Esc inside a dialog or menu outside the panel does not', () => expect(shouldDismissOnKey(key('Escape', el({ nested: true })), el())).toBe(false))
})

describe('wiring', () => {
  const app = read('../App.tsx')
  const drawer = read('../crm/RecordDrawer.tsx')
  it('lead, deal and visit drawers and the Columns popup use the shared hook', () => {
    expect(drawer).toMatch(/useDismiss\(panel, onClose/)
    expect(drawer).toContain('className="drawer" ref={panel}')
    expect(app).toMatch(/function Drawer[\s\S]*useDismiss\(panel, onClose/)
    expect(app).toContain('className="drawer" ref={panel}')
    expect(app).toMatch(/useDismiss\(columnsPanel, \(\) => setPickColumns\(false\), \{ active: pickColumns \}\)/)
    expect(app).toContain('ref={columnsPanel}')
  })
  it('the Close buttons return focus', () => {
    expect(drawer).toContain('aria-label="Close" onClick={dismiss}')
    expect(app).toMatch(/function Drawer[\s\S]*aria-label="Close" onClick=\{dismiss\}/)
  })
})
