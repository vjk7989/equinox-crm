import { readFileSync } from 'node:fs'
import { createElement as h, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Button, IconButton, type ButtonProps } from './Button'
import { Field, type FieldProps } from './Field'
import { FilterBar } from './FilterBar'
import { Segmented } from './Segmented'
import { Select } from './Select'
import { nextTabIndex, Tabs } from './Tabs'

const css = readFileSync(new URL('./controls.css', import.meta.url), 'utf8')
const html = renderToStaticMarkup
const btn = (props: Omit<ButtonProps, 'children'>, label: string) => h(Button, { ...props, children: label } as ButtonProps)
const field = (props: Omit<FieldProps, 'children'>, child: ReactElement) => h(Field, { ...props, children: child })
const noop = () => undefined

describe('Button', () => {
  it('defaults to type=button and the plain .btn look', () => {
    const out = html(btn({}, 'Add lead'))
    expect(out).toContain('type="button"')
    expect(out).not.toContain('pri')
  })
  it('maps variants', () => {
    expect(html(btn({ variant: 'primary' }, 'Save'))).toContain('btn ds-btn pri')
    expect(html(btn({ variant: 'danger' }, 'Delete lead'))).toContain('pri danger')
    expect(html(btn({ variant: 'link' }, 'More'))).toContain('ds-link')
  })
  it('busy disables, sets aria-busy, shows busyLabel and keeps the label for width', () => {
    const out = html(btn({ busy: true }, 'Save lead'))
    expect(out).toContain('disabled=""')
    expect(out).toContain('aria-busy="true"')
    expect(out).toContain('Saving…')
    expect(out).toContain('Save lead')
    expect(html(btn({ busy: true, busyLabel: 'Sending…' }, 'Send'))).toContain('Sending…')
  })
  it('href renders a link, not a button', () => {
    const out = html(btn({ href: 'tel:+919876543210' }, 'Call'))
    expect(out.startsWith('<a ')).toBe(true)
    expect(out).toContain('href="tel:+919876543210"')
  })
  it('a busy link drops its href and is aria-disabled', () => {
    const out = html(btn({ href: '/x', busy: true }, 'Go'))
    expect(out).not.toContain('href=')
    expect(out).toContain('aria-disabled="true"')
  })
})

describe('IconButton', () => {
  it('uses label for aria-label and title', () => {
    const out = html(h(IconButton, { label: 'Close', icon: 'x' }))
    expect(out).toContain('aria-label="Close"')
    expect(out).toContain('title="Close"')
  })
  it('does not compile without a label', () => {
    // @ts-expect-error label is required
    const props: Parameters<typeof IconButton>[0] = { icon: 'x' }
    expect(props).toBeTruthy()
  })
})

describe('Field', () => {
  it('puts the label above and wires the control', () => {
    const out = html(field({ label: 'Phone', required: true }, h('input', { type: 'tel' })))
    expect(out.indexOf('<label')).toBeLessThan(out.indexOf('<input'))
    expect(out).toMatch(/<label for="([^"]+)"/)
    expect(out).not.toContain('(optional)')
    expect(out).toContain('aria-required="true"')
    expect(out).not.toContain('aria-invalid')
  })
  it('marks optional fields', () => expect(html(field({ label: 'Notes' }, h('textarea')))).toContain('(optional)'))
  it('announces the error and links it to the control', () => {
    const out = html(field({ label: 'Phone', error: 'Enter a 10-digit phone number', hint: 'No spaces' }, h('input')))
    const id = out.match(/<label for="([^"]+)"/)![1]
    expect(out).toContain('role="alert"')
    expect(out).toContain('aria-invalid="true"')
    expect(out).toContain(`id="${id}-error"`)
    expect(out).toMatch(new RegExp(`aria-describedby="${id}-hint ${id}-error"`))
  })
})

describe('Select', () => {
  const props = { label: 'Facing', options: [{ value: 'N', label: 'North' }, { value: 'E', label: 'East' }], value: 'E', onChange: noop }
  it('renders a named select with the current value selected', () => {
    const out = html(h(Select, props))
    expect(out).toContain('>Facing</label>')
    expect(out).toMatch(/<option value="E" selected="">East/)
  })
  it('hideLabel keeps the label for assistive tech; compact adds the in-row class', () => {
    const out = html(h(Select, { ...props, hideLabel: true, compact: true }))
    expect(out).toContain('class="ds-sr-only"')
    expect(out).toContain('ds-select compact')
  })
})

describe('Tabs', () => {
  const tabs = [{ id: 'a', label: 'Overview', count: 3 }, { id: 'b', label: 'Docs', alert: true }]
  it('exposes tablist, tab and aria-selected with roving tabindex', () => {
    const out = html(h(Tabs<'a' | 'b'>, { tabs: tabs as never, active: 'a', onChange: noop, label: 'Sections' }))
    expect(out).toContain('role="tablist"')
    expect(out).toContain('aria-label="Sections"')
    expect(out.match(/role="tab"/g)).toHaveLength(2)
    expect(out).toMatch(/aria-selected="true" tabindex="0"[^>]*>Overview/)
    expect(out).toMatch(/aria-selected="false" tabindex="-1"/)
    expect(out).toContain('<span class="ds-tab-count">3</span>')
    expect(out).toContain('ds-tab-dot')
  })
  it('arrow keys wrap, Home and End jump, other keys are ignored', () => {
    expect(nextTabIndex('ArrowRight', 2, 3)).toBe(0)
    expect(nextTabIndex('ArrowLeft', 0, 3)).toBe(2)
    expect(nextTabIndex('Home', 2, 3)).toBe(0)
    expect(nextTabIndex('End', 0, 3)).toBe(2)
    expect(nextTabIndex('a', 0, 3)).toBeNull()
  })
  it('scrolls sideways and never widens the page', () => expect(css).toMatch(/\.ds-tabs\{[^}]*overflow-x:auto;max-width:100%/))
})

describe('Segmented', () => {
  it('is a labelled group of aria-pressed buttons', () => {
    const out = html(h(Segmented<'board' | 'table'>, { options: [{ id: 'board', label: 'Board' }, { id: 'table', label: 'Table' }], value: 'table', onChange: noop, label: 'View' }))
    expect(out).toContain('role="group"')
    expect(out).toContain('aria-label="View"')
    expect(out).toMatch(/aria-pressed="false"[^>]*>Board/)
    expect(out).toMatch(/aria-pressed="true" class="on">Table/)
    expect(out).not.toContain('disabled')
  })
  it('disables every button when disabled, styled like a disabled select', () => {
    const out = html(h(Segmented<'a' | 'b'>, { options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }], value: 'a', onChange: noop, label: 'V', disabled: true }))
    expect(out.match(/disabled=""/g)).toHaveLength(2)
    expect(css).toContain('.ds-seg button:disabled{opacity:.4;cursor:not-allowed}')
  })
})

describe('FilterBar', () => {
  it('renders search in its own container above the filter row', () => {
    const out = html(h(FilterBar, { label: 'Lead filters', search: h('input', { type: 'search' }) }, h('span', null, 'Status')))
    expect(out).toContain('aria-label="Lead filters"')
    expect(out.indexOf('ds-filters-search')).toBeLessThan(out.indexOf('ds-filters-row'))
  })
  it('at 600px and below search is full width and the rest scroll sideways', () => {
    const phone = css.slice(css.lastIndexOf('@media(max-width:600px){'))
    expect(phone).toContain('.ds-filters-search{width:100%}')
    expect(phone).toMatch(/\.ds-filters-row\{[^}]*overflow-x:auto/)
  })
})

describe('touch sizing and focus', () => {
  const touch = css.slice(css.indexOf('@media(max-width:600px),(pointer:coarse){'))
  it('buttons, icon buttons, inputs and tabs reach 44px with 16px text', () => {
    expect(touch).toMatch(/\.ds-btn[^{]*\{min-height:var\(--h-touch\)/)
    expect(touch).toMatch(/\.ico\.ds-ico\{min-width:var\(--h-touch\);min-height:var\(--h-touch\)/)
    expect(touch).toMatch(/\.ds-field input[^{]*\{height:var\(--h-touch\);font-size:var\(--fs-input\)/)
    expect(touch).toMatch(/\.ds-tabs button\{min-height:var\(--h-touch\)/)
  })
  it('never removes the global focus ring', () => expect(css).not.toMatch(/outline:\s*(none|0)/))
})
