import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createElement as h, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup as render } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Badge, type BadgeTone } from './Badge'
import { Chip, chipColor } from './Chip'
import { DataList, DataListView, type DataColumn } from './DataList'
import { Panel } from './Panel'
import { StatTile } from './StatTile'

// Edge cases for DS-B1..B3 (plan-design-system.md, DESIGN-SYSTEM.md). No DOM: static markup, element trees and CSS text.
// Badge and Panel take children positionally here; createElement typings want them in props.
const hc = h as unknown as (type: unknown, props: unknown, ...children: ReactNode[]) => ReactElement
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const displayCss = read('./display.css')
const mainTsx = read('../main.tsx')
// Sheets main.tsx imports after `./App`, so they sit later in the cascade than display.css.
const LATER_SHEETS = ['../styles/tokens.css', '../styles.css', '../styles/mobile-shell.css', '../styles/mobile-record.css', '../styles/mobile-admin.css', '../styles/dialog.css']
const laterCss = LATER_SHEETS.map(read)

type CssRule = { media: string | null; selector: string; decls: Record<string, string> }
const parseCss = (input: string, media: string | null = null): CssRule[] => {
  const css = input.replace(/\/\*[\s\S]*?\*\//g, '')
  const out: CssRule[] = []
  let at = 0
  while (at < css.length) {
    const open = css.indexOf('{', at)
    if (open < 0) break
    const head = css.slice(at, open).trim()
    if (head.startsWith('@')) {
      let depth = 1
      let end = open + 1
      for (; depth && end < css.length; end++) depth += css[end] === '{' ? 1 : css[end] === '}' ? -1 : 0
      if (head.startsWith('@media')) out.push(...parseCss(css.slice(open + 1, end - 1), head.slice(6).trim()))
      at = end
      continue
    }
    const close = css.indexOf('}', open)
    const decls = Object.fromEntries(css.slice(open + 1, close).split(';').map(part => part.trim()).filter(Boolean).map(part => [part.slice(0, part.indexOf(':')).trim(), part.slice(part.indexOf(':') + 1).trim()]))
    for (const selector of head.split(',')) out.push({ media, selector: selector.trim(), decls })
    at = close + 1
  }
  return out
}
const mediaMatches = (media: string, width: number, coarse: boolean) => media.split(',').some(part => part.split(/\band\b/).every(feature => {
  const found = feature.replace(/[()\s]/g, '').match(/^(min-width|max-width|pointer):(\d+px|\w+)$/)
  if (!found) return false
  if (found[1] === 'pointer') return coarse && found[2] === 'coarse'
  const px = parseInt(found[2], 10)
  return found[1] === 'max-width' ? width <= px : width >= px
}))
const displayRules = parseCss(displayCss)
const styleAt = (selector: string, width: number, coarse = false) => Object.assign({}, ...displayRules.filter(rule => rule.selector === selector && (!rule.media || mediaMatches(rule.media, width, coarse))).map(rule => rule.decls)) as Record<string, string>
const laterTopLevel = (selector: string, property: string) => laterCss.flatMap(text => parseCss(text)).filter(rule => !rule.media && rule.selector === selector && property in rule.decls)
const specificity = (selector: string) => (selector.match(/[.:[]/g) ?? []).length

// Walks a returned element tree without rendering components.
type AnyElement = ReactElement<Record<string, unknown> & { children?: ReactNode }>
const elements = (node: ReactNode, out: AnyElement[] = []): AnyElement[] => {
  if (Array.isArray(node)) node.forEach(child => elements(child, out))
  else if (isValidElement(node)) { out.push(node as AnyElement); elements((node as AnyElement).props.children, out) }
  return out
}

describe('Badge (DS-B1)', () => {
  const TONES: BadgeTone[] = ['good', 'warn', 'bad', 'info', 'mute']
  const CATEGORIES = ['blue', 'purple', 'orange', 'turquoise', 'yellow', 'green', 'red', 'pink', 'gray']

  it('renders every tone with its class and a token-only rule', () => {
    for (const tone of TONES) {
      expect(render(hc(Badge, { tone }, 'Paid'))).toBe(`<span class="chip chip-${tone}"><i aria-hidden="true"></i>Paid</span>`)
      expect(styleAt(`.chip.chip-${tone}`, 1280)).toEqual({ background: `var(--${tone}-bg)`, color: `var(--${tone})` })
    }
  })

  it('renders every one of the nine category colours as c-<name>, each backed by a --cat-* rule', () => {
    const globalRules = parseCss(read('../styles.css'))
    for (const name of CATEGORIES) {
      expect(render(hc(Badge, { category: name }, 'x'))).toBe(`<span class="chip c-${name}"><i aria-hidden="true"></i>x</span>`)
      expect(globalRules.find(rule => rule.selector === `.c-${name}`)?.decls).toEqual({ background: `var(--cat-${name}-bg)`, color: `var(--cat-${name})` })
    }
  })

  it('falls back to gray with neither tone nor category, and tone wins when both are given', () => {
    expect(render(hc(Badge, null, 'x'))).toBe('<span class="chip c-gray"><i aria-hidden="true"></i>x</span>')
    expect(render(hc(Badge, { tone: 'bad', category: 'green' }, 'x'))).toBe('<span class="chip chip-bad"><i aria-hidden="true"></i>x</span>')
  })

  it('passes an unknown colour through as c-<name> (no rule, so it shows the base .chip mute background)', () => {
    expect(render(hc(Badge, { category: 'banana' }, 'x'))).toBe('<span class="chip c-banana"><i aria-hidden="true"></i>x</span>')
    expect(parseCss(read('../styles.css')).some(rule => rule.selector === '.c-banana')).toBe(false)
  })

  it('always keeps the label text next to the dot, for long, Kannada and HTML-ish labels', () => {
    const long = 'Site visit rescheduled by the customer because of rain '.repeat(4).trim()
    expect(render(hc(Badge, { tone: 'info' }, long))).toContain(`<i aria-hidden="true"></i>${long}</span>`)
    expect(render(hc(Badge, { category: 'green' }, 'ಬುಕ್ ಆಗಿದೆ'))).toBe('<span class="chip c-green"><i aria-hidden="true"></i>ಬುಕ್ ಆಗಿದೆ</span>')
    const html = render(hc(Badge, { tone: 'bad' }, '<script>alert(1)</script> & "x"'))
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;x&quot;')
  })

  it('renders an empty label as a bare dot (the caller must supply the word)', () => {
    expect(render(hc(Badge, { tone: 'good' }, ''))).toBe('<span class="chip chip-good"><i aria-hidden="true"></i></span>')
  })

  // Bug: Badge.tsx:8 renders `<i />` with no aria-hidden. Fix: `<i aria-hidden="true" />` (updates Chip bytes and display.test.ts:16,20 too).
  it('marks the decorative dot aria-hidden', () => {
    expect(render(hc(Badge, { tone: 'good' }, 'Paid'))).toContain('<i aria-hidden="true"></i>')
  })

  // Bug: Badge.tsx:7 names the prop `category`, but DESIGN-SYSTEM.md:141 specifies `color?: CategoryColor` and `dot?: boolean`.
  // A badge written to the spec renders gray. Fix: accept `color` (keep `category` as an alias while migrating) and a `dot` prop.
  it('accepts the spec prop names `color` and `dot`', () => {
    const props = { color: 'green', dot: false } as unknown as { category: string }
    expect(render(hc(Badge, props, 'Paid'))).toBe('<span class="chip c-green">Paid</span>')
  })

  it('premise: main.tsx imports App (and so display.css via ui.tsx > Chip > Badge) before styles.css', () => {
    expect(mainTsx.indexOf("from './App'")).toBeGreaterThan(-1)
    expect(mainTsx.indexOf("from './App'")).toBeLessThan(mainTsx.indexOf("'./styles.css'"))
    expect(read('../ui.tsx')).toContain("from './ui/Chip'")
    expect(read('./Chip.tsx')).toContain("from './Badge'")
    expect(read('./Badge.tsx')).toContain("import './display.css'")
  })

  // Bug: display.css:2-6 `.chip-<tone>` has the same specificity as styles.css:30 `.chip{background:var(--mute-bg)}`,
  // which loads later, so every tone badge gets the grey background. Fix: `.chip.chip-good{…}` etc. in display.css
  // (as styles.css:129 does with `.swatch.c-blue`), or move the base `.chip` rule into display.css above the tones.
  it('tone backgrounds are not overridden by the later global .chip rule', () => {
    for (const tone of TONES) {
      const toneRule = displayRules.find(rule => rule.selector.endsWith(`.chip-${tone}`))!
      const beaten = laterTopLevel('.chip', 'background').filter(rule => specificity(rule.selector) >= specificity(toneRule.selector))
      expect(beaten, `.chip-${tone}`).toEqual([])
    }
  })
})

describe('Chip renders through Badge with unchanged bytes (DS-B1)', () => {
  // Pre-change Chip from HEAD (sterlitee-demo/src/ui.tsx:6), as plain markup.
  const oldChip = (v: string, color: string | undefined, oldColor: (v: string) => string) => `<span class="chip c-${color ?? oldColor(v)}"><i aria-hidden="true"></i>${render(h('b', null, v)).slice(3, -4)}</span>`
  const SAMPLES = ['New', 'Paid', 'Overdue', 'Booked', 'Data reset', 'Unknown status', '', 'ಬುಕ್ ಆಗಿದೆ', '<b>x</b> & "y"', 'a'.repeat(300), '😀 emoji']

  it('matches known colour mapping and override output', () => {
    expect(render(h(Chip, { v: 'Paid' }))).toBe('<span class="chip c-green"><i aria-hidden="true"></i>Paid</span>')
    expect(render(h(Chip, { v: 'Paid', color: 'red' }))).toBe('<span class="chip c-red"><i aria-hidden="true"></i>Paid</span>')
    expect(render(h(Chip, { v: 'x', color: '' }))).toBe('<span class="chip c-"><i aria-hidden="true"></i>x</span>')
    expect(render(h(Chip, { v: '' }))).toBe(`<span class="chip c-${chipColor('')}"><i aria-hidden="true"></i></span>`)
  })

  let head: string | null = null
  try { head = execSync('git show HEAD:sterlitee-demo/src/ui.tsx', { cwd: new URL('.', import.meta.url), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) } catch { head = null }

  // Only meaningful while HEAD still holds the pre-design-system Chip (CHIP map + PAL); skipped once that code is gone.
  it.skipIf(!head || !/const CHIP: Record<string, string> = \{/.test(head) || !/const PAL = \[/.test(head))('is byte-for-byte the pre-change Chip for every mapped word and edge labels', () => {
    const source = head!
    const chipMap = source.match(/const CHIP: Record<string, string> = (\{[^\n]*\})/)![1]
    const palette = source.match(/const PAL = (\[[^\n]*\])/)![1]
    const oldColor = new Function('v', `const CHIP = ${chipMap}; const PAL = ${palette}; return CHIP[v] ?? PAL[[...String(v)].reduce((s, c) => s + c.charCodeAt(0), 0) % PAL.length]`) as (v: string) => string
    const words = [...Object.keys(new Function(`return ${chipMap}`)() as object), ...SAMPLES]
    for (const v of words) {
      expect(render(h(Chip, { v })), v).toBe(oldChip(v, undefined, oldColor))
      expect(render(h(Chip, { v, color: 'pink' })), v).toBe(oldChip(v, 'pink', oldColor))
    }
  })
})

describe('StatTile (DS-B2)', () => {
  const tags = (html: string) => (html.match(/<(a|button|div)\b/g) ?? []).map(tag => tag.slice(1))

  it('renders a, button or div from its props', () => {
    expect(tags(render(h(StatTile, { label: 'L', value: '1', href: '/x' })))).toEqual(['a'])
    expect(tags(render(h(StatTile, { label: 'L', value: '1', onClick: () => {} })))).toEqual(['button'])
    expect(tags(render(h(StatTile, { label: 'L', value: '1' })))).toEqual(['div'])
  })

  it('with both href and onClick renders a single anchor, never an anchor inside a button', () => {
    const html = render(h(StatTile, { label: 'L', value: '1', href: '/x', onClick: () => {} }))
    expect(tags(html)).toEqual(['a'])
    expect(html).not.toContain('<button')
  })

  it('treats an empty href as absent', () => {
    expect(tags(render(h(StatTile, { label: 'L', value: '1', href: '' })))).toEqual(['div'])
    expect(tags(render(h(StatTile, { label: 'L', value: '1', href: '', onClick: () => {} })))).toEqual(['button'])
  })

  it('gives focusable variants a 44px minimum height (--h-touch) at every width', () => {
    expect(read('../styles/tokens.css')).toMatch(/--h-touch:44px/)
    for (const width of [360, 600, 601, 1280]) expect(styleAt('.stat-act', width)['min-height']).toBe('var(--h-touch)')
  })

  it('lets ₹4,29,32,480 wrap instead of clipping', () => {
    expect(render(h(StatTile, { label: 'Collected', value: '₹4,29,32,480' }))).toContain('<strong class="stat-value">₹4,29,32,480</strong>')
    expect(styleAt('.stat-value', 360)['overflow-wrap']).toBe('anywhere')
    expect(styleAt('.stat-tile', 360)['min-width']).toBe('0')
    for (const selector of ['.stat-tile', '.stat-value', '.stat-act', '.stat-grid']) {
      const decls = styleAt(selector, 360)
      expect(decls['white-space'], selector).toBeUndefined()
      expect(decls.overflow, selector).toBeUndefined()
      expect(decls['text-overflow'], selector).toBeUndefined()
    }
  })

  it('renders 0, null, undefined, NaN and very long values without throwing', () => {
    const value = (v: unknown) => render(h(StatTile, { label: 'L', value: v as string }))
    expect(value(0)).toContain('<strong class="stat-value">0</strong>')
    expect(value(null)).toContain('<strong class="stat-value"></strong>')
    expect(value(undefined)).toContain('<strong class="stat-value"></strong>')
    expect(value(NaN)).toContain('<strong class="stat-value">NaN</strong>')
    const long = '₹'.concat('9'.repeat(500))
    expect(value(long)).toContain(long)
  })

  it('has two columns at 600px and below, auto-fit above', () => {
    for (const width of [360, 390, 600]) expect(styleAt('.stat-grid', width)['grid-template-columns']).toBe('repeat(2,minmax(0,1fr))')
    for (const width of [601, 768, 1280]) expect(styleAt('.stat-grid', width)['grid-template-columns']).toBe('repeat(auto-fit,minmax(150px,1fr))')
  })
})

describe('Panel (DS-B2)', () => {
  it('keeps the heading an h3 and actions on the right', () => {
    const html = render(hc(Panel, { title: 'Dues', actions: h('button', null, 'Add') }, 'b'))
    expect(html).toBe('<section class="ds-panel"><header class="panel-head"><h3>Dues</h3><div class="panel-actions"><button>Add</button></div></header><div class="panel-body">b</div></section>')
    expect(html).not.toMatch(/<h[1245]/)
    expect(styleAt('.panel-head', 1280)['justify-content']).toBe('space-between')
  })

  it('omits the actions wrapper when there are none', () => {
    expect(render(hc(Panel, { title: 'T' }, 'b'))).not.toContain('panel-actions')
  })

  // Bug: Panel.tsx:4,6 makes `title` required and always renders `<h3>{title}</h3>`; DESIGN-SYSTEM.md:152 says `title?`.
  // A title-less or actions-only panel gets an empty heading. Fix: `title?: string` and render the header only when
  // title or actions exist, the h3 only when title is set.
  it('renders no empty heading for a title-less panel', () => {
    expect(render(hc(Panel, { title: undefined as unknown as string }, 'b'))).not.toContain('<h3></h3>')
  })
  it('renders no empty heading for an actions-only panel', () => {
    expect(render(hc(Panel, { title: '', actions: h('button', null, 'Add') }, 'b'))).not.toContain('<h3></h3>')
  })

  // Bug: Panel reuses the legacy `.panel` class; styles.css:50 `.panel{padding:14px;margin-bottom:14px}` and
  // mobile-shell.css:62 `.panel{padding:12px}` load after display.css, so the outer padding stacks on .panel-head/.panel-body padding
  // (display.css:9,12). Fix: give Panel its own class (e.g. `ds-panel`) or reset `.panel.ds-panel{padding:0;margin:0}` in display.css.
  it('is not padded twice by the legacy .panel rules', () => {
    expect(styleAt('.panel-body', 1280).padding).toBe('var(--sp-4)')
    expect(render(hc(Panel, { title: 't' }, 'b'))).not.toContain('class="panel"')
  })
})

describe('DataList (DS-B3)', () => {
  type Row = { id: string; name: string; city: string | null }
  const ROWS: Row[] = [{ id: '1', name: 'Asha', city: 'Hyd' }, { id: '2', name: 'Ravi', city: null }]
  const COLUMNS: DataColumn<Row>[] = [
    { key: 'name', header: 'Name', render: row => row.name, sortable: true },
    { key: 'city', header: 'City', render: row => row.city, sortable: true },
    { key: 'note', header: 'Note', render: () => 'n' },
  ]
  type Props = Parameters<typeof DataList<Row>>[0]
  const base: Props = { rows: ROWS, columns: COLUMNS, rowKey: row => row.id, empty: { message: 'No buyers yet' }, label: 'Buyers' }
  const list = (props: Partial<Props> = {}) => render(h(DataList<Row>, { ...base, ...props }))
  const tree = (props: Partial<Props> = {}) => elements(DataListView<Row>({ ...base, ...props }))
  const ERROR = { message: 'Could not load', onRetry: () => {} }

  it('error beats loading beats empty when several are set', () => {
    const all = list({ rows: [], loading: true, error: ERROR })
    expect(all).toContain('Could not load')
    expect(all).not.toContain('aria-busy')
    expect(all).not.toContain('No buyers yet')
    const loadingEmpty = list({ rows: [], loading: true })
    expect(loadingEmpty).toContain('aria-busy="true"')
    expect(loadingEmpty).not.toContain('No buyers yet')
    expect(list({ error: ERROR })).not.toContain('<table')
  })

  it('shows SkeletonRows in the wide slot and SkeletonCards in the narrow slot while loading', () => {
    const html = list({ loading: true })
    expect(html.indexOf('dl-wide')).toBeLessThan(html.indexOf('dl-narrow'))
    expect(html.match(/aria-busy="true"/g)).toHaveLength(2)
    expect(html).not.toContain('<table')
  })

  it('shows the empty state for zero rows, with its action', () => {
    const html = list({ rows: [], empty: { message: 'No buyers yet', action: { label: 'Add buyer', onClick: () => {} } } })
    expect(html).toContain('No buyers yet')
    expect(html).toContain('Add buyer')
    expect(html).not.toContain('<table')
  })

  it('draws the first 50 of 1,000 rows (table and cards) in under 5 s on a shared CI runner', () => {
    const rows = Array.from({ length: 1000 }, (_, index) => ({ id: String(index), name: 'Buyer ' + index, city: 'Hyd' }))
    const started = performance.now()
    const html = list({ rows, onOpen: () => {} })
    expect(performance.now() - started).toBeLessThan(5000)
    expect(html.match(/<tr /g)).toHaveLength(50)
    expect(html.match(/class="card dl-open"/g)).toHaveLength(50)
    expect(html).toContain('Load more (950 left)')
  })

  it('still renders every row with duplicate or missing keys', () => {
    expect(list({ rowKey: () => 'same' }).match(/<td>Asha<\/td>|<td>Ravi<\/td>/g)).toHaveLength(2)
    expect(list({ rowKey: () => undefined as unknown as string }).match(/<td>Asha<\/td>|<td>Ravi<\/td>/g)).toHaveLength(2)
  })

  it('renders an empty cell when a column render returns null', () => {
    const html = list()
    expect(html).toContain('<td>Ravi</td><td></td><td>n</td>')
    expect(html).toContain('<div class="dl-field"><span>City</span><span></span></div>')
  })

  it('uses the first column as the card title, even when it is empty', () => {
    const html = list({ columns: [{ key: 'blank', header: 'Blank', render: () => null }, ...COLUMNS] })
    expect(html.match(/<div class="dl-title"><\/div>/g)).toHaveLength(2)
    expect(list()).toContain('<div class="dl-title">Asha</div>')
  })

  // Bug: DataList.tsx:27,43 destructures `first` from columns and calls `first.render`, so `columns: []` throws a TypeError
  // and takes the screen down. Fix: guard `first` (render no title, or return the empty state) when columns is empty.
  it('does not crash with no columns', () => {
    expect(() => list({ columns: [] })).not.toThrow()
  })

  it('sets aria-sort ascending, descending and none on sortable headers only', () => {
    const header = (html: string, label: string) => html.match(new RegExp(`<th[^>]*>(?:<button[^>]*>)?${label}`))![0]
    const asc = list({ sort: { key: 'name', dir: 'asc' }, onSort: () => {} })
    expect(header(asc, 'Name')).toContain('aria-sort="ascending"')
    expect(header(asc, 'City')).toContain('aria-sort="none"')
    expect(header(asc, 'Note')).not.toContain('aria-sort')
    expect(header(list({ sort: { key: 'city', dir: 'desc' }, onSort: () => {} }), 'City')).toContain('aria-sort="descending"')
    expect(header(list({ sort: { key: 'note', dir: 'asc' }, onSort: () => {} }), 'Note')).not.toContain('aria-sort')
    expect(header(list({ onSort: () => {} }), 'Note')).not.toContain('<button')
  })

  it('makes rows and cards focusable only when onOpen is set', () => {
    expect(list()).not.toMatch(/tabindex|role="button"/)
    const html = list({ onOpen: () => {} })
    expect(html.match(/<tr class="dl-open" tabindex="0">/g)).toHaveLength(2)
    expect(html.match(/<div class="card dl-open" role="button" tabindex="0">/g)).toHaveLength(2)
  })

  it('opens the row on Enter and on click, and ignores other keys', () => {
    const opened: string[] = []
    const rows = tree({ onOpen: row => opened.push(row.id) }).filter(el => el.props.tabIndex === 0)
    expect(rows.map(el => el.type)).toEqual(['tr', 'tr', 'div', 'div'])
    const keyDown = rows[0].props.onKeyDown as (event: { key: string; preventDefault: () => void; target?: unknown; currentTarget?: unknown }) => void
    keyDown({ key: 'Enter', preventDefault: () => {} })
    keyDown({ key: 'a', preventDefault: () => {} })
    ;(rows[3].props.onClick as () => void)()
    expect(opened).toEqual(['1', '2'])
  })

  // Bug: DataList.tsx:42 gives the card role="button", but the handler at :26 only answers Enter; a button must also activate on Space.
  // Fix: `if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onOpen(row) }`.
  it('opens a role="button" card on Space', () => {
    const opened: string[] = []
    const card = tree({ onOpen: row => opened.push(row.id) }).find(el => el.props.role === 'button')!
    ;(card.props.onKeyDown as (event: { key: string; preventDefault: () => void }) => void)({ key: ' ', preventDefault: () => {} })
    expect(opened).toEqual(['1'])
  })

  // Bug: DataList.tsx:26 opens on any bubbled Enter, so Enter on a button or link inside a cell also opens the row.
  // Fix: return early unless `event.target === event.currentTarget`.
  it('ignores Enter that bubbles up from a control inside the row', () => {
    const opened: string[] = []
    const row = tree({ onOpen: item => opened.push(item.id) }).find(el => el.type === 'tr' && el.props.tabIndex === 0)!
    const cell = {}
    ;(row.props.onKeyDown as (event: { key: string; target: unknown; currentTarget: unknown }) => void)({ key: 'Enter', target: { inner: true }, currentTarget: cell })
    expect(opened).toEqual([])
  })

  it('shows the table above 600px and the cards at 600px and below', () => {
    expect(styleAt('.dl-wide', 601).display).toBeUndefined()
    expect(styleAt('.dl-narrow', 601).display).toBe('none')
    expect(styleAt('.dl-cards', 601).display).toBeUndefined()
    expect(styleAt('.dl-wide', 600).display).toBe('none')
    expect(styleAt('.dl-narrow', 600).display).toBe('block')
    expect(styleAt('.dl-cards', 600).display).toBe('grid')
    expect(styleAt('.dl-open', 600)['min-height']).toBe('var(--h-touch)')
  })

  it('uses only the token breakpoints (600/601/1100/1101, DESIGN-SYSTEM.md 2.6)', () => {
    const widths = [...displayCss.matchAll(/@media[^{]*/g)].flatMap(query => [...query[0].matchAll(/(?:min|max)-width:\s*(\d+)px/g)].map(found => Number(found[1])))
    expect(widths.length).toBeGreaterThan(0)
    for (const width of widths) expect([600, 601, 1100, 1101]).toContain(width)
  })

  it('emits no duplicate ids when two lists share a page', () => {
    const page = render(h('main', null, h(DataList<Row>, base), h(DataList<Row>, { ...base, rows: [ROWS[0]] })))
    const ids = [...page.matchAll(/\sid="([^"]+)"/g)].map(found => found[1])
    expect(new Set(ids).size).toBe(ids.length)
  })

  // Bug: DataList has no `label` prop (DESIGN-SYSTEM.md:160 lists `label: string`), so the table at DataList.tsx:31 has no
  // accessible name; two lists on a page are indistinguishable. Fix: add `label` and render `<table aria-label={label}>` (and on the card list).
  it('gives the table an accessible name', () => {
    expect(list({ label: 'Buyers' } as Partial<Props>)).toMatch(/<table[^>]*aria-label="Buyers"/)
  })

  // Bug: display.css:24 sizes `.dl-sort` at --h-ctl-sm (28px) with no touch rule; DESIGN-SYSTEM.md:112 needs 44px targets
  // under `@media(max-width:600px),(pointer:coarse)` at any width, and touch tablets (601-1100px) see the table.
  // Fix: add `@media(max-width:600px),(pointer:coarse){.dl-sort{min-height:var(--h-touch)}}`.
  it('makes sort buttons 44px on touch at tablet width', () => {
    expect(styleAt('.dl-sort', 768, true)['min-height']).toBe('var(--h-touch)')
  })

  // Bug: DataList reuses the kanban `.card` and legacy `.tbl`. styles.css:35 `.card{cursor:grab;margin-bottom:6px}` loads after
  // display.css:25 `.dl-open{cursor:pointer}` at equal specificity, and styles.css:26 `.tbl tbody tr{cursor:pointer}` marks rows clickable
  // without onOpen. Fix: scope in display.css, e.g. `.dl-cards .card{cursor:default;margin:0}.dl-cards .dl-open,.tbl tr.dl-open{cursor:pointer}`
  // and `.dl-wide .tbl tbody tr:not(.dl-open){cursor:default}`.
  it('does not show grab or pointer cursors that the row behaviour does not back', () => {
    const own = (selector: string) => displayRules.find(rule => rule.selector === selector && !rule.media)!
    const cards = own('.dl-cards .card')
    expect(cards.decls.cursor).toBe('default')
    expect(laterTopLevel('.card', 'cursor').filter(rule => specificity(rule.selector) >= specificity(cards.selector))).toEqual([])
    const plain = own('.dl-wide .tbl tbody tr:not(.dl-open)')
    expect(plain.decls.cursor).toBe('default')
    expect(laterTopLevel('.tbl tbody tr', 'cursor').filter(rule => specificity(rule.selector) >= specificity(plain.selector))).toEqual([])
  })
})

describe('Guard and tokens for display files', () => {
  const tokens = read('../styles/tokens.css')

  it('display.css uses var() tokens for colour, spacing, type, radius and heights', () => {
    expect(displayCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/)
    expect(displayCss).not.toMatch(/font-size:\s*\d/)
    const TOKENISED = ['color', 'background', 'gap', 'padding', 'font-size', 'border-radius', 'min-height']
    const ALLOWED_LITERAL = new Set(['0', 'none', 'inherit', 'transparent'])
    for (const rule of displayRules) {
      for (const [property, value] of Object.entries(rule.decls)) {
        if (!TOKENISED.includes(property) || ALLOWED_LITERAL.has(value)) continue
        expect(value, `${rule.selector} ${property}`).toMatch(/^(var\(--[a-z0-9-]+\)\s*)+$/)
      }
    }
  })

  it('every var() in display.css is defined in tokens.css (both modes where the token is themed)', () => {
    const used = new Set([...displayCss.matchAll(/var\((--[a-z0-9-]+)\)/g)].map(found => found[1]))
    for (const name of used) expect(tokens, name).toContain(`${name}:`)
  })

  it('the display TSX files carry no inline styles or hex colours (designSystem.guard rules b and h)', () => {
    for (const file of ['./Badge.tsx', './Chip.tsx', './Panel.tsx', './StatTile.tsx', './DataList.tsx']) {
      const text = read(file)
      expect(text, file).not.toMatch(/style=\{\{/)
      expect(text, file).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    }
  })

  it('the guard baseline allows nothing for these files', () => {
    const baseline: Record<string, Record<string, number>> = JSON.parse(read('../styles/ds-baseline.json'))
    const names = ['ui/Badge.tsx', 'ui/Chip.tsx', 'ui/Panel.tsx', 'ui/StatTile.tsx', 'ui/DataList.tsx', 'ui/display.css']
    for (const [rule, files] of Object.entries(baseline)) for (const name of names) expect(files[name], `${rule} ${name}`).toBeUndefined()
  })
})
