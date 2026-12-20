import { readFileSync } from 'node:fs'
import { createElement as h, Fragment, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Button, IconButton, type ButtonProps } from './Button'
import { Field, type FieldProps } from './Field'
import { FilterBar } from './FilterBar'
import { Segmented } from './Segmented'
import { Select } from './Select'
import { nextTabIndex, Tabs } from './Tabs'

// Node only (no jsdom): render to static markup and read the CSS as text. Children always go inside props.
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const css = read('./controls.css')
const globalCss = read('../styles.css')
const html = renderToStaticMarkup
const btn = (props: Omit<ButtonProps, 'children'>, label: string) => h(Button, { ...props, children: label } as ButtonProps)
const field = (props: Omit<FieldProps, 'children'>, child: ReactElement) => h(Field, { ...props, children: child })
const noop = () => undefined
const count = (text: string, pattern: RegExp) => (text.match(pattern) ?? []).length
const labelFor = (out: string) => out.match(/<label for="([^"]+)"/)?.[1] ?? ''
const touchBlock = css.slice(css.indexOf('@media(max-width:600px),(pointer:coarse){'), css.lastIndexOf('@media(max-width:600px){'))
const phoneBlock = css.slice(css.lastIndexOf('@media(max-width:600px){'))

describe('Button edges (DS-A1)', () => {
  it('busy: disabled, aria-busy, label still rendered (width kept) and hidden only visually', () => {
    const out = html(btn({ busy: true }, 'Record payment'))
    expect(out.startsWith('<button')).toBe(true)
    expect(out).toContain('disabled=""')
    expect(out).toContain('aria-busy="true"')
    expect(out).toContain('<span class="ds-btn-label">Record payment</span>')
    expect(out).toContain('is-busy')
    expect(css).toMatch(/\.ds-btn\.is-busy \.ds-btn-label\{visibility:hidden\}/)
    expect(css).toMatch(/\.ds-btn-busy\{position:absolute;inset:0/)
    expect(css).toMatch(/\.ds-btn\{position:relative/)
  })
  it('not busy: no aria-busy, no disabled, no busy label', () => {
    const out = html(btn({}, 'Save'))
    expect(out).not.toContain('aria-busy')
    expect(out).not.toContain('disabled')
    expect(out).not.toContain('Saving…')
  })
  it('busy={false} explicitly behaves like not busy', () => expect(html(btn({ busy: false }, 'Save'))).not.toContain('aria-busy'))
  it('busy link: no href, aria-disabled, aria-busy, still an <a> with its label', () => {
    const out = html(btn({ href: 'https://wa.me/919876543210', busy: true }, 'WhatsApp'))
    expect(out.startsWith('<a ')).toBe(true)
    expect(out).not.toContain('href=')
    expect(out).toContain('aria-disabled="true"')
    expect(out).toContain('aria-busy="true"')
    expect(out).toContain('WhatsApp')
    expect(css).toMatch(/\.ds-btn\[aria-disabled=true\]\{opacity:\.4;pointer-events:none\}/)
  })
  it('idle link keeps href and has no aria-disabled or type attribute', () => {
    const out = html(btn({ href: '/leads' }, 'Open leads'))
    expect(out).toContain('href="/leads"')
    expect(out).not.toContain('aria-disabled')
    expect(out).not.toContain('type=')
  })
  it('disabled + busy: still a single disabled attribute and aria-busy', () => {
    const out = html(btn({ disabled: true, busy: true } as Omit<ButtonProps, 'children'>, 'Save'))
    expect(count(out, /disabled=""/g)).toBe(1)
    expect(out).toContain('aria-busy="true"')
  })
  it('disabled without busy: disabled, not aria-busy', () => {
    const out = html(btn({ disabled: true } as Omit<ButtonProps, 'children'>, 'Save'))
    expect(out).toContain('disabled=""')
    expect(out).not.toContain('aria-busy')
  })
  it('danger is primary + danger, and the danger look overrides primary', () => {
    const out = html(btn({ variant: 'danger' }, 'Delete lead'))
    expect(out).toContain('class="btn ds-btn pri danger"')
    expect(css).toContain('.ds-btn.pri.danger{color:var(--on-bad)}')
    // Background comes from the global dialog.css (loaded in main.tsx).
    expect(read('../styles/dialog.css')).toMatch(/\.btn\.pri\.danger\{background:var\(--bad-fill\)/)
  })
  it('defaults to type="button" so it never submits a form by accident', () => {
    const out = html(h('form', null, btn({ variant: 'primary' }, 'Save changes')))
    expect(out).toContain('type="button"')
    expect(out).not.toContain('type="submit"')
  })
  it('type="submit" and type="reset" overrides are respected', () => {
    expect(html(btn({ type: 'submit' }, 'Save'))).toContain('type="submit"')
    expect(html(btn({ type: 'reset' }, 'Clear'))).toContain('type="reset"')
  })
  it('size sm and wide add their classes; unknown combos do not leak "undefined"', () => {
    const out = html(btn({ size: 'sm', wide: true, busy: true, variant: 'link' }, 'More'))
    expect(out).toContain('class="btn ds-btn ds-link ds-sm wide is-busy"')
    expect(out).not.toContain('undefined')
  })
  it('icon renders before the label', () => {
    const out = html(btn({ icon: h('svg', { 'data-i': '1' }) }, 'Add lead'))
    expect(out.indexOf('<svg')).toBeLessThan(out.indexOf('Add lead'))
  })
  it('empty-string href is still a link (not silently a button)', () => {
    const out = html(btn({ href: '' }, 'Home'))
    expect(out.startsWith('<a ')).toBe(true)
  })
  // BUG Button.tsx:35 — React 18.3 only warns on javascript: URLs, so Button passes them straight to <a href>.
  // Fix: in Button, drop href when /^\s*javascript:/i.test(href.replace(/[\u0000-\u001F]/g, '')) (render without href, like busy).
  it('refuses a javascript: href', () => {
    for (const href of ['javascript:alert(1)', ' JavaScript:alert(1)', 'java\tscript:alert(1)']) {
      expect(html(btn({ href }, 'Open')).toLowerCase().replace(/\s/g, '')).not.toContain('javascript:')
    }
  })
})

describe('IconButton edges (DS-A1)', () => {
  it('label becomes aria-label and title; default type=button', () => {
    const out = html(h(IconButton, { label: 'Delete lead', icon: h('svg', null) }))
    expect(out).toContain('aria-label="Delete lead"')
    expect(out).toContain('title="Delete lead"')
    expect(out).toContain('type="button"')
  })
  it('the accessible name is the label, never the icon content (aria-label wins over subtree text)', () => {
    const out = html(h(IconButton, { label: 'Close', icon: 'x' }))
    expect(out).toMatch(/^<button[^>]*aria-label="Close"/)
  })
  it('passes through an icon that is already aria-hidden', () => {
    const out = html(h(IconButton, { label: 'Close', icon: h('svg', { 'aria-hidden': true }) }))
    expect(out).toContain('<svg aria-hidden="true">')
  })
  it('Kannada label is kept verbatim', () => expect(html(h(IconButton, { label: 'ಮುಚ್ಚಿ', icon: 'x' }))).toContain('aria-label="ಮುಚ್ಚಿ"'))
  it('disabled and type=submit pass through', () => {
    const out = html(h(IconButton, { label: 'Send', icon: 'x', disabled: true, type: 'submit' }))
    expect(out).toContain('disabled=""')
    expect(out).toContain('type="submit"')
    expect(globalCss).toMatch(/\.ico:disabled[^{]*\{opacity:\.4;cursor:not-allowed\}/)
  })
  it('44x44 on touch for both icon and text buttons, including size sm', () => {
    expect(touchBlock).toMatch(/\.ico\.ds-ico\{min-width:var\(--h-touch\);min-height:var\(--h-touch\)\}/)
    expect(touchBlock).toMatch(/\.ds-btn,\.ds-btn\.ds-sm\{min-height:var\(--h-touch\);min-width:var\(--h-touch\)\}/)
    expect(read('../styles/tokens.css')).toMatch(/--h-touch:44px/)
  })
})

describe('Field edges (DS-A2)', () => {
  it('label htmlFor equals the control id', () => {
    const out = html(field({ label: 'Phone' }, h('input', { type: 'tel' })))
    const id = labelFor(out)
    expect(id).not.toBe('')
    expect(out).toContain(`<input type="tel" id="${id}"`)
  })
  it('two fields with the same label get different ids, each label points at its own control', () => {
    const out = html(h(Fragment, { children: [field({ label: 'Phone' }, h('input', { key: 'a' })), field({ label: 'Phone' }, h('input', { key: 'b' }))] }))
    const ids = [...out.matchAll(/<label for="([^"]+)"/g)].map(match => match[1])
    expect(ids).toHaveLength(2)
    expect(ids[0]).not.toBe(ids[1])
    for (const id of ids) expect(count(out, new RegExp(`<input id="${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`, 'g'))).toBe(1)
  })
  it('hint + error: aria-describedby lists hint then error, and both ids exist', () => {
    const out = html(field({ label: 'Phone', hint: 'No spaces', error: 'Enter a 10-digit phone number' }, h('input')))
    const id = labelFor(out)
    expect(out).toContain(`aria-describedby="${id}-hint ${id}-error"`)
    expect(out).toContain(`id="${id}-hint"`)
    expect(out).toContain(`id="${id}-error"`)
    expect(out.indexOf(`id="${id}-hint"`)).toBeLessThan(out.indexOf(`id="${id}-error"`))
  })
  it('hint only: describedby is the hint; error only: describedby is the error', () => {
    const hintOnly = html(field({ label: 'Phone', hint: 'No spaces' }, h('input')))
    expect(hintOnly).toContain(`aria-describedby="${labelFor(hintOnly)}-hint"`)
    expect(hintOnly).not.toContain('role="alert"')
    const errorOnly = html(field({ label: 'Phone', error: 'Required' }, h('input')))
    expect(errorOnly).toContain(`aria-describedby="${labelFor(errorOnly)}-error"`)
  })
  it('neither hint nor error: no aria-describedby at all (no empty attribute)', () => expect(html(field({ label: 'Phone' }, h('input')))).not.toContain('aria-describedby'))
  it('error: role=alert, aria-invalid="true", has-error class', () => {
    const out = html(field({ label: 'Email', error: 'Enter a valid email' }, h('input')))
    expect(out).toContain('role="alert"')
    expect(out).toContain('aria-invalid="true"')
    expect(out).toContain('ds-field has-error')
  })
  it('no error (undefined or empty string): aria-invalid absent, no alert', () => {
    for (const error of [undefined, '']) {
      const out = html(field({ label: 'Email', error }, h('input')))
      expect(out).not.toContain('aria-invalid')
      expect(out).not.toContain('role="alert"')
      expect(out).not.toContain('has-error')
    }
  })
  it('"(optional)" shows unless required; required sets aria-required="true"', () => {
    const optional = html(field({ label: 'Notes' }, h('textarea')))
    expect(optional).toContain('(optional)')
    expect(optional).not.toContain('aria-required')
    const required = html(field({ label: 'Name', required: true }, h('input')))
    expect(required).not.toContain('(optional)')
    expect(required).toContain('aria-required="true"')
    expect(html(field({ label: 'Name', required: false }, h('input')))).toContain('(optional)')
  })
  it('the "(optional)" marker sits inside the label so it is part of the accessible name', () => {
    expect(html(field({ label: 'Notes' }, h('textarea')))).toMatch(/<label[^>]*>Notes<em class="ds-optional"> \(optional\)<\/em><\/label>/)
  })
  it('long and Kannada labels render verbatim', () => {
    const long = 'Preferred site visit date and time slot for the buyer and co-applicant '.repeat(4).trim()
    expect(html(field({ label: long }, h('input')))).toContain(long)
    expect(html(field({ label: 'ದೂರವಾಣಿ ಸಂಖ್ಯೆ', error: 'ಸರಿಯಾದ ಸಂಖ್ಯೆ ನಮೂದಿಸಿ' }, h('input')))).toContain('ದೂರವಾಣಿ ಸಂಖ್ಯೆ')
    expect(css).toMatch(/\.ds-field\{[^}]*min-width:0/)
  })
  it('works with select and textarea children too', () => {
    for (const tag of ['select', 'textarea']) {
      const out = html(field({ label: 'X', error: 'E' }, h(tag)))
      expect(out).toMatch(new RegExp(`<${tag} id="${labelFor(out).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}" aria-invalid="true"`))
    }
  })
  it('16px text and 44px height on touch', () => {
    expect(touchBlock).toMatch(/\.ds-field input,\.ds-field select,\.ds-select select,\.ds-select\.compact select\{height:var\(--h-touch\);font-size:var\(--fs-input\)\}/)
    expect(touchBlock).toMatch(/\.ds-field textarea\{font-size:var\(--fs-input\)\}/)
  })
})

describe('Select edges (DS-A2)', () => {
  const base = { label: 'Facing', value: 'N', onChange: noop }
  it('empty options: renders a labelled empty select, no crash', () => {
    const out = html(h(Select, { ...base, options: [] }))
    expect(out).toMatch(/<select id="[^"]+"><\/select>/)
    expect(out).toContain('>Facing</label>')
  })
  it('value not in options: no option is marked selected', () => {
    const out = html(h(Select, { ...base, value: 'W', options: [{ value: 'N', label: 'North' }, { value: 'E', label: 'East' }] }))
    expect(out).not.toContain('selected')
  })
  it('label for= matches the select id', () => {
    const out = html(h(Select, { ...base, options: [{ value: 'N', label: 'North' }] }))
    expect(out).toContain(`<select id="${labelFor(out)}"`)
  })
  it('hideLabel keeps the label in the DOM, wired, and visually hidden by a real sr-only rule', () => {
    const out = html(h(Select, { ...base, hideLabel: true, options: [{ value: 'N', label: 'North' }] }))
    expect(out).toMatch(/<label for="[^"]+" class="ds-sr-only">Facing<\/label>/)
    expect(css).toMatch(/\.ds-sr-only\{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset\(50%\)/)
    expect(css).not.toMatch(/\.ds-sr-only\{[^}]*display:none/)
  })
  it('compact alone: class only, label still visible', () => {
    const out = html(h(Select, { ...base, compact: true, options: [] }))
    expect(out).toContain('class="ds-select compact"')
    expect(out).not.toContain('ds-sr-only')
  })
  it('compact matches .mini on desktop (26px high, 150px max)', () => {
    expect(css).toMatch(/\.ds-select\.compact select\{height:26px;max-width:150px\}/)
    expect(globalCss).toMatch(/\.mini\{height:26px;[^}]*max-width:150px\}/)
  })
  it('disabled passes to the native select', () => expect(html(h(Select, { ...base, disabled: true, options: [] }))).toContain('disabled=""'))
  // BUG controls.css:28 — Select's <select> has no :disabled rule (only .mini/.btn/.ico/.ds-field have one), so a disabled Select
  // looks enabled; DESIGN-SYSTEM.md section 3 requires opacity .4 and not-allowed. Fix: add `.ds-select select:disabled{opacity:.4;cursor:not-allowed}`.
  it('disabled Select gets the shared disabled look', () => {
    expect(css + globalCss).toMatch(/\.ds-select select:disabled[^{]*\{[^}]*opacity:\.4/)
  })
})

describe('Tabs edges (DS-A3)', () => {
  type Id = 'a' | 'b' | 'c'
  const three = [{ id: 'a' as Id, label: 'Overview' }, { id: 'b' as Id, label: 'Docs' }, { id: 'c' as Id, label: 'Payments' }]
  const tabs = (props: Partial<Parameters<typeof Tabs<Id>>[0]>) => html(h(Tabs<Id>, { tabs: three, active: 'a', onChange: noop, label: 'Sections', ...props }))

  it('nextTabIndex wraps both ways and handles Home/End from the middle', () => {
    expect(nextTabIndex('ArrowRight', 0, 3)).toBe(1)
    expect(nextTabIndex('ArrowRight', 2, 3)).toBe(0)
    expect(nextTabIndex('ArrowLeft', 0, 3)).toBe(2)
    expect(nextTabIndex('ArrowLeft', 1, 3)).toBe(0)
    expect(nextTabIndex('Home', 1, 3)).toBe(0)
    expect(nextTabIndex('End', 1, 3)).toBe(2)
  })
  it('single tab: every key stays on 0', () => {
    for (const key of ['ArrowRight', 'ArrowLeft', 'Home', 'End']) expect(nextTabIndex(key, 0, 1)).toBe(0)
  })
  it('vertical arrows, Tab, Enter and Space are not handled', () => {
    for (const key of ['ArrowUp', 'ArrowDown', 'Tab', 'Enter', ' ', '']) expect(nextTabIndex(key, 0, 3)).toBeNull()
  })
  // BUG Tabs.tsx:14-17 — with length 0, ArrowRight/ArrowLeft return NaN ((i+1)%0) and End returns -1; callers would index tabs[NaN].
  // Fix: first line of nextTabIndex `if (length <= 0) return null`.
  it('zero tabs: every key returns null', () => {
    for (const key of ['ArrowRight', 'ArrowLeft', 'Home', 'End']) expect(nextTabIndex(key, 0, 0)).toBeNull()
  })
  it('zero tabs: renders an empty labelled tablist without crashing', () => {
    const out = tabs({ tabs: [] })
    expect(out).toBe('<div class="ds-tabs" role="tablist" aria-label="Sections"></div>')
  })
  it('exactly one tab has tabindex=0 and aria-selected=true', () => {
    for (const active of ['a', 'b', 'c'] as Id[]) {
      const out = tabs({ active })
      expect(count(out, /tabindex="0"/g)).toBe(1)
      expect(count(out, /tabindex="-1"/g)).toBe(2)
      expect(count(out, /aria-selected="true"/g)).toBe(1)
    }
  })
  // BUG Tabs.tsx:33 — when `active` matches no tab (stale id after an admin renames/hides a tab), every tab gets tabindex=-1
  // and the tablist cannot be reached with Tab. Fix: compute `const focusIndex = Math.max(0, tabs.findIndex(t => t.id === active))`
  // and use `tabIndex={index === focusIndex ? 0 : -1}`.
  it('active id not among tabs: one tab is still reachable with tabindex=0', () => {
    expect(count(tabs({ active: 'zzz' as Id }), /tabindex="0"/g)).toBe(1)
  })
  it('aria-controls, when emitted, never points at a missing id (Tabs renders no panels: no aria-controls today)', () => {
    const out = tabs({})
    for (const match of out.matchAll(/aria-controls="([^"]+)"/g)) expect(out).toContain(`id="${match[1]}"`)
    expect(out).not.toContain('aria-controls')
  })
  it('count 0 renders "0" (not hidden as falsy); count undefined renders no badge', () => {
    const out = tabs({ tabs: [{ id: 'a', label: 'Overview', count: 0 }, { id: 'b', label: 'Docs' }] })
    expect(out).toContain('<span class="ds-tab-count">0</span>')
    expect(count(out, /ds-tab-count/g)).toBe(1)
  })
  it('large counts (999, 1000, 123456) render in full and the tab never shrinks', () => {
    const out = tabs({ tabs: [{ id: 'a', label: 'Leads', count: 999 }, { id: 'b', label: 'Visits', count: 1000 }, { id: 'c', label: 'All', count: 123456 }] })
    expect(out).toContain('>999</span>')
    expect(out).toContain('>1000</span>')
    expect(out).toContain('>123456</span>')
    expect(css).toMatch(/\.ds-tabs button\{flex:0 0 auto/)
  })
  it('alert dot has a text alternative (role=img + aria-label); no dot without alert', () => {
    const out = tabs({ tabs: [{ id: 'a', label: 'Docs', alert: true }, { id: 'b', label: 'Payments', alert: false }] })
    expect(count(out, /<i class="ds-tab-dot" role="img" aria-label="Needs attention"><\/i>/g)).toBe(1)
  })
  it('Kannada and long labels render', () => {
    const out = tabs({ tabs: [{ id: 'a', label: 'ಅವಲೋಕನ' }, { id: 'b', label: 'Payment schedule and receipts for this villa booking' }] })
    expect(out).toContain('ಅವಲೋಕನ')
    expect(out).toContain('Payment schedule and receipts for this villa booking')
  })
  it('each tab is type=button (no form submit) and 44px on touch', () => {
    expect(count(tabs({}), /type="button" role="tab"/g)).toBe(3)
    expect(touchBlock).toMatch(/\.ds-tabs button\{min-height:var\(--h-touch\)\}/)
  })
  // BUG controls.css:33 — .ds-tabs has overflow-x:auto (so overflow-y computes to auto) and no padding, while the global ring is
  // `outline:2px solid var(--focus);outline-offset:2px` (styles.css:195): the focus ring of every tab is clipped top and bottom.
  // Fix: add `.ds-tabs button:focus-visible{outline-offset:-2px}` (as styles.css:202 does for rows) or pad .ds-tabs by var(--sp-1).
  it('tab focus ring is not clipped by the scrolling tablist', () => {
    const insetRing = /\.ds-tabs button:focus-visible\{[^}]*outline-offset:-/.test(css)
    const padded = /\.ds-tabs\{[^}]*padding:/.test(css)
    expect(insetRing || padded).toBe(true)
  })
})

describe('Segmented edges (DS-A3)', () => {
  type Id = 'board' | 'table' | 'map'
  const options = [{ id: 'board' as Id, label: 'Board' }, { id: 'table' as Id, label: 'Table' }, { id: 'map' as Id, label: 'Map' }]
  const seg = (value: string, opts: { id: Id; label: string; icon?: ReactElement }[] = options) => html(h(Segmented<Id>, { options: opts, value: value as Id, onChange: noop, label: 'View' }))
  it('exactly one aria-pressed=true for each valid value; the rest are false', () => {
    for (const value of ['board', 'table', 'map']) {
      const out = seg(value)
      expect(count(out, /aria-pressed="true"/g)).toBe(1)
      expect(count(out, /aria-pressed="false"/g)).toBe(2)
    }
  })
  it('value not among options: none pressed, every button still rendered and reachable', () => {
    const out = seg('calendar')
    expect(count(out, /aria-pressed="true"/g)).toBe(0)
    expect(count(out, /<button type="button" aria-pressed="false"/g)).toBe(3)
  })
  it('empty options: an empty labelled group', () => expect(seg('board', [])).toBe('<div class="seg ds-seg" role="group" aria-label="View"></div>'))
  it('icon renders before the label inside the button', () => {
    const out = seg('board', [{ id: 'board', label: 'Board', icon: h('svg', null) }])
    expect(out).toContain('<svg></svg>Board</button>')
  })
  it('44px on touch', () => expect(touchBlock).toMatch(/\.ds-seg button\{min-height:var\(--h-touch\)\}/))
})

describe('FilterBar edges (DS-A3)', () => {
  it('role=group with the default label "Filters"', () => {
    const out = html(h(FilterBar, {}))
    expect(out).toContain('role="group"')
    expect(out).toContain('aria-label="Filters"')
  })
  it('custom label is used', () => expect(html(h(FilterBar, { label: 'Villa filters' }))).toContain('aria-label="Villa filters"'))
  it('no search: no search row; the filter row is always present', () => {
    const out = html(h(FilterBar, { children: h('span', null, 'Status') }))
    expect(out).not.toContain('ds-filters-search')
    expect(out).toContain('<div class="ds-filters-row"><span>Status</span></div>')
  })
  it('search comes first, in its own container, before the scrolling row', () => {
    const out = html(h(FilterBar, { search: h('input', { type: 'search' }), children: h('span', null, 'Status') }))
    expect(out).toMatch(/<div class="ds-filters-search"><input type="search"\/><\/div><div class="ds-filters-row">/)
  })
  it('desktop: one wrapping row (the inner row dissolves into the bar)', () => {
    expect(css).toMatch(/\.ds-filters\{display:flex;flex-wrap:wrap/)
    expect(css).toMatch(/\.ds-filters-row\{display:contents\}/)
  })
  it('<=600px: column layout, search full width, rest one non-wrapping horizontally scrolling row', () => {
    expect(phoneBlock.startsWith('@media(max-width:600px){')).toBe(true)
    expect(phoneBlock).toMatch(/\.ds-filters\{flex-direction:column;align-items:stretch\}/)
    expect(phoneBlock).toContain('.ds-filters-search{width:100%}')
    expect(phoneBlock).toMatch(/\.ds-filters-row\{display:flex;[^}]*overflow-x:auto;max-width:100%/)
    expect(phoneBlock).toMatch(/\.ds-filters-row>\*\{flex:0 0 auto\}/)
    expect(phoneBlock).not.toMatch(/\.ds-filters-row\{[^}]*flex-wrap:wrap/)
  })
  // BUG controls.css:61 — same clipping as Tabs: on phones .ds-filters-row scrolls (overflow-y computes to auto) with no padding,
  // so the 2px/offset-2px focus ring on its Selects/Segmented is cut off. Fix: add `padding:var(--sp-1)` (or block padding) to that rule.
  it('phone filter row leaves room for child focus rings', () => {
    expect(phoneBlock).toMatch(/\.ds-filters-row\{[^}]*padding/)
  })
})

describe('controls.css rules', () => {
  const body = css.replace(/\/\*[\s\S]*?\*\//g, '')
  it('tokens only: no raw colours', () => {
    expect(body).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(body).not.toMatch(/\b(rgba?|hsla?)\(/)
    expect(body).not.toMatch(/:\s*(white|black|red|green|blue|gray|grey)\b/)
  })
  it('tokens only: colour, background, font-size, gap, padding, margin and radius values use var()', () => {
    const declarations = [...body.matchAll(/(?:^|[;{])\s*(color|background|border-color|font-size|gap|padding|margin-bottom|border-radius):([^;}]+)/g)]
    expect(declarations.length).toBeGreaterThan(20)
    const raw = declarations.filter(([, , value]) => /\d/.test(value) && !/var\(--/.test(value) && !/^0\b/.test(value.trim()))
    expect(raw.map(([decl]) => decl)).toEqual([])
  })
  it('touch block covers both (max-width:600px) and (pointer:coarse) in one query', () => {
    expect(css).toContain('@media(max-width:600px),(pointer:coarse){')
    expect(touchBlock).toContain('.ds-btn')
    expect(touchBlock).toContain('.ico.ds-ico')
    expect(touchBlock).toContain('.ds-field input')
    expect(touchBlock).toContain('.ds-tabs button')
    expect(touchBlock).toContain('.ds-seg button')
  })
  it('only allowed breakpoints are used', () => {
    for (const match of css.matchAll(/@media[^{]*\((max|min)-width:(\d+)px/g)) expect([600, 601, 1100, 1101]).toContain(Number(match[2]))
  })
  it('focus ring: controls.css never removes or overrides outline; global ring uses var(--focus)', () => {
    expect(css).not.toMatch(/outline\s*:/)
    expect(globalCss).toMatch(/:focus-visible\{outline:2px solid var\(--focus\);outline-offset:2px\}/)
    expect(read('../styles/tokens.css')).toMatch(/--focus:var\(--primary-tx\)/)
  })
})
