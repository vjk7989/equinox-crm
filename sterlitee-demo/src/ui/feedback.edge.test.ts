import { readdirSync, readFileSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, relative } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createElement as h, type ComponentProps, type ReactElement } from 'react'
import { renderToStaticMarkup as html } from 'react-dom/server'
import { Banner, type BannerTone } from './Banner'
import { LoadError } from './LoadError'
import { EmptyState } from './EmptyState'
import { SkeletonCards, SkeletonRows } from './Skeleton'
import { DataList } from './DataList'

// No DOM in this repo (jsdom is not installed): render to static markup and read CSS/source text.
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8').replace(/\r\n/g, '\n')
const css = read('./feedback.css')
const tokens = read('../styles/tokens.css')
const TONES: BannerTone[] = ['info', 'warn', 'good', 'bad']
const roles = (markup: string) => [...markup.matchAll(/role="([a-z]+)"/g)].map(found => found[1])
const count = (markup: string, pattern: RegExp) => (markup.match(pattern) ?? []).length

// Banner -> React element tree, so handlers can be called without a DOM.
type Tree = ReactElement<{ className?: string; role?: string; children: ReactElement<{ onClick?: () => void; type?: string }>[] }>
const bannerTree = (props: ComponentProps<typeof Banner>) => Banner(props) as Tree
const buttonOf = (tree: Tree) => [tree.props.children].flat().find(child => child && typeof child === 'object' && child.type === 'button')

describe('Banner tones', () => {
  for (const tone of TONES) {
    it(`${tone}: class banner-${tone}, role ${tone === 'bad' ? 'alert' : 'status'}`, () => {
      const out = html(h(Banner, { tone, children: 'm' }))
      expect(out).toContain(`class="banner banner-${tone}"`)
      expect(roles(out)).toEqual([tone === 'bad' ? 'alert' : 'status'])
    })
  }
  // BUG Banner.tsx:9: an unknown tone (bad data from a JS caller or config) renders `banner-loud`, a class with no CSS,
  // so the banner falls back to the grey `.banner` base instead of info. Fix: `const shown = TONES.includes(tone) ? tone : 'info'` and use `shown` for class and role.
  it('unknown tone falls back to info (class and role)', () => {
    const out = html(h(Banner, { tone: 'loud' as BannerTone, children: 'm' }))
    expect(out).toContain('class="banner banner-info"')
    expect(roles(out)).toEqual(['status'])
  })
  it('unknown tone never becomes an alert', () => {
    expect(roles(html(h(Banner, { tone: 'BAD' as BannerTone, children: 'm' })))).toEqual(['status'])
  })
})

describe('Banner content', () => {
  it('empty message renders without crashing and keeps one live region', () => {
    for (const children of ['', null, undefined]) {
      const out = html(h(Banner, { tone: 'warn', children }))
      expect(roles(out)).toEqual(['status'])
      expect(out).toContain('class="banner-msg"')
    }
  })
  it('long message is rendered whole (no truncation in markup)', () => {
    const long = 'Payment schedule could not be loaded. '.repeat(200)
    expect(html(h(Banner, { tone: 'info', children: long }))).toContain(long.trim())
  })
  it('Kannada text survives unchanged', () => {
    const kn = 'ಪಾವತಿ ವಿಫಲವಾಗಿದೆ, ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ'
    expect(html(h(Banner, { tone: 'bad', children: kn }))).toContain(kn)
  })
  it('HTML in the message is escaped, never injected', () => {
    const out = html(h(Banner, { tone: 'bad', children: '<img src=x onerror=alert(1)><script>x</script>' }))
    expect(out).not.toMatch(/<img|<script/)
    expect(out).toContain('&lt;img src=x onerror=alert(1)&gt;')
  })
  it('HTML in the action label is escaped too', () => {
    const out = html(h(Banner, { tone: 'info', children: 'm', action: { label: '<b>Go</b>', onClick: () => {} } }))
    expect(out).toContain('&lt;b&gt;Go&lt;/b&gt;')
  })
  it('long-message layout: message flexes and may shrink, row wraps', () => {
    expect(css).toMatch(/\.banner\{[^}]*flex-wrap:wrap/)
    expect(css).toMatch(/\.banner-msg\{[^}]*min-width:0/)
  })
})

describe('Banner action', () => {
  it('no action: no button', () => {
    expect(html(h(Banner, { tone: 'good', children: 'Saved' }))).not.toContain('<button')
  })
  it('action button is type="button" with class btn, so it cannot submit a surrounding form', () => {
    for (const tone of TONES) {
      const out = html(h('form', null, h(Banner, { tone, children: 'm', action: { label: 'Fix', onClick: () => {} } })))
      expect(out).toContain('<button type="button" class="btn">Fix</button>')
      expect(count(out, /<button/g)).toBe(1)
    }
  })
  it('action click calls the handler exactly once', () => {
    const onClick = vi.fn()
    buttonOf(bannerTree({ tone: 'warn', children: 'm', action: { label: 'Fix', onClick } }))!.props.onClick!()
    expect(onClick).toHaveBeenCalledTimes(1)
  })
  it('action with no handler still renders (JS caller) and does not throw on render', () => {
    const action = { label: 'Fix' } as unknown as { label: string; onClick: () => void }
    expect(() => html(h(Banner, { tone: 'info', children: 'm', action }))).not.toThrow()
    expect(buttonOf(bannerTree({ tone: 'info', children: 'm', action }))!.props.onClick).toBeUndefined()
  })
  it('empty action label renders a nameless button (documents current behaviour)', () => {
    expect(html(h(Banner, { tone: 'info', children: 'm', action: { label: '', onClick: () => {} } }))).toContain('<button type="button" class="btn"></button>')
  })
})

describe('Banner live region', () => {
  it('exactly one live region per banner, with or without action', () => {
    for (const tone of TONES) for (const action of [undefined, { label: 'A', onClick: () => {} }]) {
      expect(roles(html(h(Banner, { tone, children: 'm', action })))).toHaveLength(1)
    }
  })
  it('no alert nested inside a status (LoadError and DataList error path carry only the alert)', () => {
    expect(roles(html(h(LoadError, { message: 'x', onRetry: () => {} })))).toEqual(['alert'])
    const list = html(h(DataList<{ id: string }>, { label: 'List', rows: [], columns: [], rowKey: row => row.id, empty: { message: 'None' }, error: { message: 'Down', onRetry: () => {} } }))
    expect(roles(list)).toEqual(['alert'])
  })
  it('the role sits on the outer element, not on the message span', () => {
    expect(html(h(Banner, { tone: 'bad', children: 'x' }))).toMatch(/^<div class="banner banner-bad" role="alert"><span class="banner-msg">x<\/span><\/div>$/)
  })
})

describe('Banner colour tokens', () => {
  const block = (selector: string) => [...tokens.matchAll(new RegExp(`${selector.replace(/[[\]]/g, '\\$&')}\\{([^}]*)\\}`, 'g'))].map(found => found[1]).join(';')
  const light = block(':root') + ';' + block(':root,[data-mode]')
  const dark = block('[data-mode=dark]')
  const defines = (text: string, name: string) => new RegExp(`(^|;)\\s*--${name}:`).test(text)
  const used = [...new Set([...css.matchAll(/var\(--([a-z0-9-]+)\)/g)].map(found => found[1]))]

  for (const tone of TONES) {
    it(`${tone}: --${tone}, --${tone}-bg, --${tone}-solid are defined in light`, () => {
      for (const name of [tone, `${tone}-bg`, `${tone}-solid`]) expect(defines(light, name), name).toBe(true)
    })
    it(`${tone}: text and background are re-tuned for dark; solid border inherits from :root`, () => {
      expect(defines(dark, tone)).toBe(true)
      expect(defines(dark, `${tone}-bg`)).toBe(true)
      expect(defines(light, `${tone}-solid`)).toBe(true)
    })
    it(`${tone}: the banner rule uses exactly its own tone tokens`, () => {
      const rule = css.match(new RegExp(`\\.banner-${tone}\\{([^}]*)\\}`))?.[1] ?? ''
      expect(rule).toContain(`var(--${tone}-bg)`)
      expect(rule).toContain(`var(--${tone})`)
      expect(rule).toContain(`var(--${tone}-solid)`)
      for (const other of TONES.filter(name => name !== tone)) expect(rule).not.toContain(`--${other}`)
    })
  }
  it('every var() in feedback.css is defined in tokens.css', () => {
    const missing = used.filter(name => !defines(light, name) && !defines(block('@media\\(max-width:600px\\)\\{:root'), name))
    expect(missing).toEqual([])
  })
})

describe('LoadError', () => {
  it('Retry calls onRetry once per press', () => {
    const onRetry = vi.fn()
    const banner = LoadError({ message: 'x', onRetry }) as ReactElement<ComponentProps<typeof Banner>>
    expect(banner.type).toBe(Banner)
    const button = buttonOf(bannerTree(banner.props))!
    button.props.onClick!()
    button.props.onClick!()
    expect(onRetry).toHaveBeenCalledTimes(2)
  })
  it('is a bad Banner with label Retry', () => {
    const banner = LoadError({ message: 'x', onRetry: () => {} }) as ReactElement<ComponentProps<typeof Banner>>
    expect(banner.props.tone).toBe('bad')
    expect(banner.props.action?.label).toBe('Retry')
  })
  // BUG LoadError.tsx:3-4: onRetry is required and always wired, so a caller without one (JS, or `error.onRetry` undefined)
  // gets a Retry button that does nothing. Fix: `onRetry?: () => void` and `action={onRetry ? { label: 'Retry', onClick: onRetry } : undefined}`
  // (also update DESIGN-SYSTEM.md:212 which lists onRetry as required).
  it('with no onRetry there is no Retry button', () => {
    const props = { message: 'Down' } as unknown as ComponentProps<typeof LoadError>
    expect(html(h(LoadError, props))).not.toContain('<button')
  })
  it('message renders as text, never "[object Object]" or "Error:" from a raw Error', () => {
    const out = html(h(LoadError, { message: new Error('Network down').message, onRetry: () => {} }))
    expect(out).toContain('Network down')
    expect(out).not.toMatch(/\[object |Error: /)
  })
  it('empty message still renders a single alert with Retry', () => {
    const out = html(h(LoadError, { message: '', onRetry: () => {} }))
    expect(roles(out)).toEqual(['alert'])
    expect(out).toContain('>Retry</button>')
  })
  it('HTML in the message is escaped', () => {
    expect(html(h(LoadError, { message: '<b>x</b>', onRetry: () => {} }))).toContain('&lt;b&gt;x&lt;/b&gt;')
  })
  it('source keeps no inline style and no login class (DS-C1 check)', () => {
    const src = read('./LoadError.tsx')
    expect(count(src, /style=\{\{/g)).toBe(0)
    expect(src).not.toContain('login-')
  })
})

// Every caller of LoadError / EmptyState / Skeleton across src passes only the documented props.
describe('callers keep a supported prop shape', () => {
  const SRC = fileURLToPath(new URL('..', import.meta.url))
  const walk = (dir: string): string[] => readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? walk(path) : path.endsWith('.tsx') && !/\.test\./.test(path) ? [path] : []
  })
  const sources = walk(SRC).map(path => ({ name: relative(SRC, path).split('\\').join('/'), text: readFileSync(path, 'utf8') }))
  // Top-level props of each `<Tag …/>`, tracking braces so `=>` inside handlers does not end the tag.
  const propNames = (tag: string) => sources.flatMap(({ name, text }) => {
    const calls: { name: string; props: string[] }[] = []
    for (const { index: at = 0 } of text.matchAll(new RegExp(`<${tag}\\b`, 'g'))) {
      let depth = 0
      let top = ''
      for (let end = at + tag.length + 1; end < text.length; end++) {
        const char = text[end]
        if (char === '{') depth++
        else if (char === '}') depth--
        else if (depth === 0 && (char === '>' || (char === '/' && text[end + 1] === '>'))) break
        else if (depth === 0) top += char
      }
      calls.push({ name, props: [...top.matchAll(/(?:^|\s)([a-zA-Z]+)=/g)].map(prop => prop[1]) })
    }
    return calls
  })

  it('LoadError callers pass message, optional detail and onRetry only', () => {
    const calls = propNames('LoadError')
    expect(calls.length).toBeGreaterThanOrEqual(6)
    for (const call of calls) expect(call.props.filter(prop => prop !== 'detail').sort(), call.name).toEqual(['message', 'onRetry'])
  })
  it('LoadError message is a string literal or .message, never an Error object', () => {
    for (const { name, text } of sources) for (const found of text.matchAll(/<LoadError message=(\{[^}]*\}|"[^"]*")/g)) {
      expect(found[1], name).toMatch(/^"|\.message\}$/)
    }
  })
  it('EmptyState callers pass message and optional action only', () => {
    const calls = propNames('EmptyState')
    expect(calls.length).toBeGreaterThanOrEqual(5)
    for (const call of calls) for (const prop of call.props) expect(['message', 'action'], `${call.name}: ${prop}`).toContain(prop)
  })
  it('Skeleton callers pass rows/cards and label only', () => {
    for (const call of [...propNames('SkeletonRows'), ...propNames('SkeletonCards')]) {
      for (const prop of call.props) expect(['rows', 'cards', 'label'], `${call.name}: ${prop}`).toContain(prop)
    }
  })
  it('old prop shapes are still accepted by the types (compile-time; checked by tsc)', () => {
    const shapes = [
      { message: "Couldn't load the call logs.", onRetry: () => {} },
      { message: new Error('x').message, onRetry: () => undefined },
    ] satisfies ComponentProps<typeof LoadError>[]
    const empties = [
      { message: 'No other lead matches' },
      { message: 'None', action: { label: 'Clear filters', onClick: () => {} } },
    ] satisfies ComponentProps<typeof EmptyState>[]
    const skeletons = [{}, { rows: 3, label: 'Loading call logs' }] satisfies ComponentProps<typeof SkeletonRows>[]
    for (const props of shapes) expect(() => html(h(LoadError, props))).not.toThrow()
    for (const props of empties) expect(() => html(h(EmptyState, props))).not.toThrow()
    for (const props of skeletons) expect(() => html(h(SkeletonRows, props))).not.toThrow()
  })
})

describe('EmptyState', () => {
  it('without action: message, one status, no button', () => {
    const out = html(h(EmptyState, { message: 'No site visits this week.' }))
    expect(out).toBe('<div class="empty" role="status"><p>No site visits this week.</p></div>')
  })
  it('with action: primary button with empty-action class and type=button', () => {
    const out = html(h(EmptyState, { message: 'None', action: { label: 'Schedule visit', onClick: () => {} } }))
    expect(out).toContain('<button type="button" class="btn pri empty-action">Schedule visit</button>')
    expect(roles(out)).toEqual(['status'])
  })
  it('action click calls the handler', () => {
    const onClick = vi.fn()
    const tree = EmptyState({ message: 'None', action: { label: 'Add', onClick } }) as ReactElement<{ children: ReactElement<{ onClick?: () => void }>[] }>
    tree.props.children.find(child => child && child.type === 'button')!.props.onClick!()
    expect(onClick).toHaveBeenCalledTimes(1)
  })
  it('empty and HTML messages: renders, escapes', () => {
    expect(html(h(EmptyState, { message: '' }))).toContain('<p></p>')
    expect(html(h(EmptyState, { message: '<i>x</i>' }))).toContain('&lt;i&gt;x&lt;/i&gt;')
  })
  // EmptyState has no icon prop today; this guards that any icon added later is hidden from screen readers.
  it('any icon (svg or .ico) is aria-hidden', () => {
    const out = html(h(EmptyState, { message: 'None', action: { label: 'Add', onClick: () => {} } }))
    for (const tag of out.match(/<(svg|i|span)[^>]*(svg|ico|icon)[^>]*>/g) ?? []) expect(tag).toContain('aria-hidden="true"')
  })
  it('.empty-action spacing uses a space token', () => {
    expect(css).toMatch(/\.empty-action\{margin-top:var\(--sp-\d\)\}/)
  })
})

describe('Skeleton counts', () => {
  const rowsOf = (out: string) => count(out, /class="sk-row"/g)
  const cardsOf = (out: string) => count(out, /class="card sk-card"/g)
  it('default is 8 rows / 6 cards', () => {
    expect(rowsOf(html(h(SkeletonRows)))).toBe(8)
    expect(cardsOf(html(h(SkeletonCards)))).toBe(6)
  })
  it('count of 0 renders the busy region with no bars', () => {
    const out = html(h(SkeletonRows, { rows: 0 }))
    expect(rowsOf(out)).toBe(0)
    expect(out).toContain('aria-busy="true"')
    expect(cardsOf(html(h(SkeletonCards, { cards: 0 })))).toBe(0)
  })
  it('boundary 1 renders exactly one', () => {
    expect(rowsOf(html(h(SkeletonRows, { rows: 1 })))).toBe(1)
    expect(cardsOf(html(h(SkeletonCards, { cards: 1 })))).toBe(1)
  })
  it('negative count renders nothing and does not throw', () => {
    expect(rowsOf(html(h(SkeletonRows, { rows: -5 })))).toBe(0)
    expect(cardsOf(html(h(SkeletonCards, { cards: -1 })))).toBe(0)
  })
  it('fractional and NaN counts do not throw', () => {
    expect(rowsOf(html(h(SkeletonRows, { rows: 2.7 })))).toBe(2)
    expect(rowsOf(html(h(SkeletonRows, { rows: Number.NaN })))).toBe(0)
  })
  it('huge finite count (2000) is clamped to 50 rows (design decision) and keeps unique keys', () => {
    const out = html(h(SkeletonRows, { rows: 2000 }))
    expect(rowsOf(out)).toBe(50)
    expect(count(out, /class="sk-bar/g)).toBe(200)
  })
  // BUG Skeleton.tsx:9 and :19: `Array.from({ length: rows })` with rows = Infinity (e.g. a computed page size) throws
  // RangeError: Invalid array length and takes the screen down; 1e9 would hang the tab. Fix: clamp first,
  // `const shown = Math.min(Math.max(0, Math.floor(rows) || 0), 50)` and use `length: shown`.
  it('Infinity count does not throw (count is clamped)', () => {
    expect(() => html(h(SkeletonRows, { rows: Number.POSITIVE_INFINITY }))).not.toThrow()
    expect(() => html(h(SkeletonCards, { cards: Number.POSITIVE_INFINITY }))).not.toThrow()
  })
})

describe('Skeleton accessibility and styling', () => {
  for (const [name, el] of [['rows', h(SkeletonRows, { label: 'Loading call logs' })], ['cards', h(SkeletonCards, { label: 'Loading call logs' })]] as const) {
    it(`${name}: one status region, aria-busy, labelled`, () => {
      const out = html(el)
      expect(roles(out)).toEqual(['status'])
      expect(out).toContain('aria-busy="true"')
      expect(out).toContain('aria-label="Loading call logs"')
    })
    // BUG Skeleton.tsx:8 and :18: the label is only an aria-label on the live region and the region has no text content,
    // so screen readers announce nothing (live regions announce content, and aria-busy="true" holds announcements back).
    // Fix: render `<span className="ds-sr-only">{label}</span>` inside the region (move/duplicate `.ds-sr-only` from controls.css into feedback.css, or import it).
    it(`${name}: has visually hidden text with the label so screen readers announce loading`, () => {
      expect(html(el)).toMatch(/<span class="[^"]*sr-only[^"]*">Loading call logs<\/span>/)
    })
    it(`${name}: no inline style or injected <style>`, () => {
      expect(html(el)).not.toMatch(/style=|<style/)
    })
  }
  it('label with HTML is escaped in the attribute', () => {
    expect(html(h(SkeletonRows, { rows: 1, label: '"><x>' }))).toContain('aria-label="&quot;&gt;&lt;x&gt;"')
  })
  it('source has no style= (DS-C2 check)', () => {
    expect(count(read('./Skeleton.tsx'), /style=/g)).toBe(0)
  })
  it('every class the skeleton renders has a CSS rule', () => {
    const out = html(h('div', null, h(SkeletonRows, { rows: 1 }), h(SkeletonCards, { cards: 1 })))
    const classes = new Set([...out.matchAll(/class="([^"]+)"/g)].flatMap(found => found[1].split(' ')).filter(name => name !== 'card'))
    for (const name of classes) expect(css, name).toMatch(new RegExp(`\\.${name}[{,.:]`))
  })
  it('reduced motion turns the shimmer off for every animated rule', () => {
    const animated = [...css.matchAll(/(\.[a-z0-9-]+)\{[^}]*animation:(?!none)[^;}]+/g)].map(found => found[1])
    expect(animated).toEqual(['.sk-bar'])
    const reduced = css.match(/@media\(prefers-reduced-motion:reduce\)\{(.*)\}/)?.[1] ?? ''
    for (const selector of animated) expect(reduced).toContain(`${selector}{animation:none}`)
  })
  it('the keyframes used by .sk-bar exist', () => {
    const name = css.match(/animation:(sk-[a-z-]+)/)?.[1]
    expect(css).toContain(`@keyframes ${name}{`)
  })
})

describe('feedback.css tokens and touch', () => {
  it('no raw colours (hex, rgb, named colours)', () => {
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/)
    expect(css).not.toMatch(/(?:color|background|border-color):\s*(?:red|white|black|grey|gray|green|orange|yellow|blue)\b/)
  })
  it('no px font sizes', () => {
    expect(css).not.toMatch(/font-size:\s*\d/)
  })
  // BUG feedback.css:1, :8, :9, :10, :11, :12, :13: spacing and radius are raw px (border-radius:6px / 4px, padding:12px, gap:14px / 8px / 16px)
  // and the touch height is a raw 44px, against DESIGN-SYSTEM.md section 1 rule 6 and 2.5 (14px is not even on the scale).
  // Fix: border-radius:var(--r-md) / var(--r-sm); padding:var(--sp-3); gap:var(--sp-3) (14 -> nearest step) / var(--sp-2) / var(--sp-4);
  // min-height:var(--h-touch) as controls.css does (then update feedback.test.ts, which asserts the literal 44px).
  it('spacing, radius and touch height use scale tokens, not raw px', () => {
    const raw = [...css.matchAll(/(gap|padding|margin(?:-[a-z]+)?|border-radius|min-height):([^;}]*)/g)]
      .filter(found => /\d+px/.test(found[2].replace(/var\([^)]*\)/g, '')))
      .map(found => found[0])
    expect(raw).toEqual([])
  })
  it('one touch rule covers both narrow screens and coarse pointers (comma = OR)', () => {
    const query = css.match(/@media([^{]*)\{\.banner \.btn/)?.[1] ?? ''
    expect(query.split(',').map(part => part.trim()).sort()).toEqual(['(max-width:600px)', '(pointer:coarse)'])
  })
  it('touch rule targets the Banner action and the EmptyState action with 44px and --fs-input', () => {
    const rule = css.match(/@media\(max-width:600px\),\(pointer:coarse\)\{([^{]*)\{([^}]*)\}/)
    expect(rule?.[1].split(',').map(part => part.trim())).toEqual(['.banner .btn', '.empty .btn'])
    expect(rule?.[2]).toMatch(/min-height:(44px|var\(--h-touch\))/)
    expect(rule?.[2]).toContain('font-size:var(--fs-input)')
    expect(rule?.[2]).toContain('height:auto')
  })
  it('rendered action buttons match the touch selectors', () => {
    expect(html(h(Banner, { tone: 'bad', children: 'x', action: { label: 'R', onClick: () => {} } }))).toMatch(/class="banner[^"]*"[^>]*>.*<button[^>]*class="btn"/)
    expect(html(h(EmptyState, { message: 'x', action: { label: 'A', onClick: () => {} } }))).toMatch(/class="empty".*<button[^>]*class="btn /)
  })
  it('only allowed breakpoints (600/601/1100/1101) appear', () => {
    const widths = [...css.matchAll(/(?:min|max)-width:\s*(\d+)px/g)].map(found => Number(found[1]))
    for (const width of widths) expect([600, 601, 1100, 1101]).toContain(width)
  })
})

// Mirrors the rules in styles/designSystem.guard.test.ts for these files at zero tolerance (they are new or migrated).
describe('design-system guard rules hold at zero for the feedback files', () => {
  const HEX = /#[0-9a-fA-F]{3,8}\b/g
  const files = ['./Banner.tsx', './LoadError.tsx', './EmptyState.tsx', './Skeleton.tsx', './feedback.css']
  for (const file of files) {
    it(file, () => {
      const text = read(file)
      expect(count(text, HEX), 'raw hex').toBe(0)
      expect(count(text, /rgba?\(/g), 'rgb()').toBe(0)
      expect(count(text, /(?<![A-Za-z0-9_$.])(?:window\.)?(?:confirm|prompt|alert)\(/g), 'native dialog').toBe(0)
      expect(count(text, /className="ov/g), 'overlay').toBe(0)
      expect(count(text, /style=\{\{/g), 'inline style').toBe(0)
      expect(count(text, /font-size:\s*\d+(?:\.\d+)?px/g), 'px font').toBe(0)
      const badWidths = (text.match(/@media[^{]*/g) ?? []).flatMap(query => [...query.matchAll(/(?:min|max)-width:\s*(\d+)px/g)]).filter(found => ![600, 601, 1100, 1101].includes(Number(found[1])))
      expect(badWidths, 'breakpoint').toEqual([])
    })
  }
  // BUG styles/ds-baseline.json:116-117: h-inline-style still allows ui/LoadError.tsx: 1 and ui/Skeleton.tsx: 4 though both are now 0,
  // so inline styles could creep back without the guard failing. Fix: delete the two lines (or rerun the guard with DS_BASELINE=write).
  it('the files are absent from ds-baseline.json (nothing grandfathered)', () => {
    const baseline = read('../styles/ds-baseline.json')
    for (const file of files) expect(baseline).not.toContain(`"ui/${file.slice(2)}"`)
  })
})
