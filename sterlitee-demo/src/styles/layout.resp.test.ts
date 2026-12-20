// CSS contract for the responsive-layout pass (AC 1-8). jsdom/node has no layout engine, so these tests parse the
// shipped CSS and resolve the cascade for a given viewport width (selector match by exact compound, specificity, source order).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SRC = fileURLToPath(new URL('..', import.meta.url))
// Bundle order: App (and its page CSS) is imported before styles.css in main.tsx, so component CSS comes first.
const FILES = ['ui/controls.css', 'styles/crm-settings.css', 'inventory.css', 'styles/hr.css', 'styles/hr-payroll.css', 'styles/hr-exits.css', 'styles.css', 'styles/mobile-shell.css', 'styles/mobile-record.css', 'styles/mobile-admin.css']

type Rule = { file: string; order: number; media: string | null; selectors: string[]; decl: Record<string, string> }

// Split on top-level commas only, so `.tbl td:has(button,select)` stays one selector.
function splitTop(text: string): string[] {
  const out: string[] = []
  let depth = 0
  let cur = ''
  for (const ch of text) {
    if (ch === '(') depth++
    else if (ch === ')') depth--
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = '' } else cur += ch
  }
  if (cur.trim()) out.push(cur.trim())
  return out
}

let counter = 0
function parseCss(css: string, file: string): Rule[] {
  const rules: Rule[] = []
  const walk = (text: string, media: string | null) => {
    let index = 0
    while (index < text.length) {
      const open = text.indexOf('{', index)
      if (open < 0) break
      const prelude = text.slice(index, open).trim()
      let depth = 1
      let close = open + 1
      while (depth && close < text.length) {
        if (text[close] === '{') depth++
        else if (text[close] === '}') depth--
        close++
      }
      const inner = text.slice(open + 1, close - 1)
      if (prelude.startsWith('@media')) walk(inner, [media, prelude.slice(6).replace(/\s+/g, '')].filter(Boolean).join(' && '))
      else if (prelude.startsWith('@supports')) walk(inner, media)
      else if (!prelude.startsWith('@')) {
        const decl: Record<string, string> = {}
        for (const part of inner.split(';')) {
          const colon = part.indexOf(':')
          if (colon > 0) decl[part.slice(0, colon).trim()] = part.slice(colon + 1).trim()
        }
        rules.push({ file, order: counter++, media, selectors: splitTop(prelude.replace(/\s+/g, ' ')), decl })
      }
      index = close
    }
  }
  walk(css.replace(/\/\*[\s\S]*?\*\//g, ''), null)
  return rules
}

const RULES = FILES.flatMap(file => parseCss(readFileSync(join(SRC, file), 'utf8'), file))

// Desktop mouse by default; `coarse` models a touch device.
function mediaMatches(media: string | null, width: number, coarse = false): boolean {
  if (!media) return true
  return media.split(' && ').every(group => group.split(',').some(query => {
    if (/print/.test(query)) return false
    return [...query.matchAll(/\(([\w-]+):([^)]+)\)/g)].every(([, feature, value]) => {
      if (feature === 'max-width') return width <= Number.parseFloat(value)
      if (feature === 'min-width') return width >= Number.parseFloat(value)
      if (feature === 'pointer') return coarse ? value === 'coarse' : value === 'fine'
      if (feature === 'hover') return coarse ? value === 'none' : value === 'hover'
      return true
    })
  }))
}

function specificity(selector: string): number {
  // :has()/:not() count as their most specific argument; approximate by counting classes/elements inside too.
  const s = selector.replace(/::[\w-]+/g, ' ')
  const ids = (s.match(/#[\w-]+/g) ?? []).length
  const classes = (s.match(/\.[\w-]+|\[[^\]]*\]|:(?!not|has|is|where)[\w-]+/g) ?? []).length
  const elements = (s.replace(/\[[^\]]*\]/g, '').replace(/[.#:][\w-]+/g, '').match(/[a-z][\w-]*/gi) ?? []).length
  return ids * 10000 + classes * 100 + elements
}

// Winning value of `prop` for an element matched by any of `matching` selectors, at a viewport width.
function effective(matching: string[], prop: string, width: number, coarse = false): string | undefined {
  let best: { spec: number; order: number; value: string } | undefined
  for (const rule of RULES) {
    if (!mediaMatches(rule.media, width, coarse)) continue
    for (const sel of rule.selectors) {
      if (!matching.includes(sel)) continue
      const value = rule.decl[prop]
      if (value === undefined) continue
      const spec = specificity(sel)
      if (!best || spec > best.spec || (spec === best.spec && rule.order > best.order)) best = { spec, order: rule.order, value }
    }
  }
  return best?.value
}
const overflowX = (matching: string[], width: number) => effective(matching, 'overflow-x', width) ?? effective(matching, 'overflow', width)?.split(/\s+/).slice(-1)[0]
const rulesFor = (selector: string) => RULES.filter(rule => rule.selectors.includes(selector))
const px = (value: string | undefined) => value === 'var(--fs-input)' ? 16 : value === 'var(--h-touch)' ? 44 : (value && /^\d+(\.\d+)?px$/.test(value) ? Number.parseFloat(value) : Number.NaN)
const ALL_WIDTHS = [320, 375, 600, 601, 700, 701, 768, 900, 901, 1024, 1100, 1101, 1440, 1920, 2560]
const PHONE_WIDTHS = [320, 375, 414, 600]

describe('AC1: control cells are not clipped by the .tbl td text clip', () => {
  it('plain text cells still clip at 380px with overflow hidden (regression guard)', () => {
    expect(effective(['.tbl td'], 'max-width', 1440)).toBe('380px')
    expect(effective(['.tbl td'], 'overflow', 1440)).toBe('hidden')
  })
  it.each(ALL_WIDTHS)('cells holding button/select/input/a.btn are unclipped at %ipx', width => {
    const sel = '.tbl td:has(button,select,input,a.btn)'
    expect(rulesFor(sel).some(rule => rule.media === null)).toBe(true)
    expect(effective(['.tbl td', sel], 'max-width', width)).toBe('none')
    expect(effective(['.tbl td', sel], 'overflow', width)).toBe('visible')
  })
  it.each(ALL_WIDTHS)('.td-acts cells are unclipped at %ipx (also for browsers without :has)', width => {
    expect(effective(['.tbl td', '.tbl td.td-acts'], 'max-width', width)).toBe('none')
    expect(effective(['.tbl td', '.tbl td.td-acts'], 'overflow', width)).toBe('visible')
  })
  it('the :has() selector lists every control type from the AC', () => {
    const has = RULES.flatMap(rule => rule.selectors).find(sel => sel.startsWith('.tbl td:has('))
    expect(has).toBeDefined()
    for (const control of ['button', 'select', 'input', 'a.btn']) expect(has).toContain(control)
  })
})

describe('AC2: table wrappers scroll sideways at every width', () => {
  it.each(ALL_WIDTHS)('.scroll / .tbl-wrap / .tpl-page .tbl-wrap have overflow-x auto at %ipx', width => {
    expect(overflowX(['.scroll'], width)).toMatch(/^(auto|scroll)$/)
    expect(overflowX(['.tbl-wrap'], width)).toMatch(/^(auto|scroll)$/)
    expect(overflowX(['.tbl-wrap', '.tpl-page .tbl-wrap'], width)).toMatch(/^(auto|scroll)$/)
  })
  it('.tpl-page .tbl-wrap overflow-x is declared outside any @media (not phone-only)', () => {
    const rules = rulesFor('.tpl-page .tbl-wrap').filter(rule => rule.decl['overflow-x'] || rule.decl.overflow)
    expect(rules.some(rule => rule.media === null)).toBe(true)
  })
  it('mobile-admin.css no longer carries the phone-only .tpl-page .tbl-wrap rule', () => {
    expect(RULES.filter(rule => rule.file === 'styles/mobile-admin.css' && rule.selectors.includes('.tpl-page .tbl-wrap'))).toEqual([])
  })
  it.each([320, 1024, 2560])('.scroll and .panel can shrink inside flex/grid parents at %ipx', width => {
    expect(effective(['.scroll'], 'min-width', width)).toBe('0')
    expect(effective(['.scroll'], 'max-width', width)).toBe('100%')
    expect(effective(['.panel'], 'min-width', width)).toBe('0')
    expect(effective(['.tbl-wrap'], 'max-width', width)).toBe('100%')
  })
})

describe('AC3: settings tab strip and content', () => {
  it.each(ALL_WIDTHS)('.ds-tabs never wraps and scrolls horizontally at %ipx', width => {
    expect(effective(['.ds-tabs'], 'display', width)).toBe('flex')
    expect(effective(['.ds-tabs'], 'flex-wrap', width)).toBe('nowrap')
    expect(overflowX(['.ds-tabs'], width)).toMatch(/^(auto|scroll)$/)
    expect(effective(['.ds-tabs button'], 'flex', width)).toMatch(/^0 0 /)
    expect(effective(['.ds-tabs button'], 'white-space', width)).toBe('nowrap')
  })
  it.each(PHONE_WIDTHS)('tab buttons are at least 44px tall at %ipx', width => {
    expect(px(effective(['.ds-tabs button', '.ds-tabs button.on'], 'min-height', width))).toBeGreaterThanOrEqual(44)
  })
  it('the 44px rule is scoped to <=600px (601px keeps the compact desktop height)', () => {
    expect(px(effective(['.ds-tabs button'], 'min-height', 601))).toBeLessThan(44)
  })
  it('.cset grid can shrink inside the .pad scroller', () => {
    expect(effective(['.cset'], 'min-width', 1440)).toBe('0')
    expect(effective(['.cset'], 'grid-template-columns', 1440)).toContain('minmax(0,1fr)')
    expect(effective(['.cset'], 'grid-template-columns', 900)).toBe('1fr')
  })
})

describe('AC4: top bar wraps and search shrinks', () => {
  it.each([601, 768, 1024, 1100])('.main .top and .main .top-r wrap at %ipx', width => {
    expect(effective(['.top', '.main .top'], 'flex-wrap', width)).toBe('wrap')
    expect(effective(['.top', '.main .top'], 'height', width)).toBe('auto')
    expect(effective(['.top-r', '.main .top-r'], 'flex-wrap', width)).toBe('wrap')
    expect(effective(['.top-r', '.main .top-r'], 'min-width', width)).toBe('0')
  })
  it('1101px keeps the single-row 44px bar (boundary)', () => {
    expect(effective(['.top', '.main .top'], 'flex-wrap', 1101)).not.toBe('wrap')
    expect(effective(['.top', '.main .top'], 'height', 1101)).toBe('44px')
  })
  it('no .search input rule anywhere uses a fixed 140px width', () => {
    const offenders = RULES.filter(rule => rule.selectors.some(sel => /\.search input$/.test(sel)) && rule.decl.width === '140px')
    expect(offenders.map(rule => `${rule.file}:${rule.selectors.join(',')}`)).toEqual([])
  })
  it.each(ALL_WIDTHS)('search input has min-width 0 and a non-fixed width at %ipx', width => {
    const match = ['.search input', '.top .search input', '.main .top .search input']
    expect(effective(match, 'min-width', width)).toBe('0')
    expect(Number.isNaN(px(effective(match, 'width', width)))).toBe(true)
  })
})

describe('AC5: phones reserve room for the tab bar and avoid iOS zoom', () => {
  it.each(PHONE_WIDTHS)('.pad, .tbl-wrap, .board reserve tab bar + FAB padding at %ipx', width => {
    for (const sel of ['.pad', '.tbl-wrap', '.board']) {
      const value = effective([sel], 'padding-bottom', width) ?? ''
      expect(value, sel).toMatch(/var\(--tabbar-h/)
      const extra = Number.parseFloat(/\+\s*(\d+)px/.exec(value)?.[1] ?? 'NaN')
      expect(extra, sel).toBeGreaterThanOrEqual(56)
    }
  })
  it('601px does not add the phone bottom padding (boundary)', () => {
    expect(effective(['.pad'], 'padding-bottom', 601) ?? '').not.toMatch(/--tabbar-h/)
  })
  it.each(PHONE_WIDTHS)('search / select / filter controls are >=16px font and >=44px tall at %ipx', width => {
    const groups = [['.search input', '.top .search input'], ['.sel select'], ['.st-acts select']]
    for (const group of groups) {
      expect(px(effective(group, 'font-size', width)), group.join()).toBeGreaterThanOrEqual(16)
      const height = Math.max(px(effective(group, 'min-height', width)) || 0, px(effective(group, 'height', width)) || 0)
      expect(height, group.join()).toBeGreaterThanOrEqual(44)
    }
  })
  it('touch devices wider than 600px still get 16px form fonts (pointer:coarse)', () => {
    expect(px(effective(['select'], 'font-size', 1024, true))).toBeGreaterThanOrEqual(16)
    expect(px(effective(['input'], 'font-size', 1024, true))).toBeGreaterThanOrEqual(16)
  })
})

describe('AC6: overlays fit the viewport', () => {
  const vwOk = (value: string | undefined) => !!value && /^\d+(\.\d+)?vw$/.test(value) && Number.parseFloat(value) <= 94
  it.each([601, 768, 900, 1024, 1440])('.modal, .modal.wide, .modal.xl are capped at <=94vw at %ipx', width => {
    for (const match of [['.modal'], ['.modal', '.modal.wide'], ['.modal', '.modal.xl']]) {
      const maxWidth = effective(match, 'max-width', width)
      const w = effective(match, 'width', width)
      expect(vwOk(maxWidth) || vwOk(w), `${match[match.length - 1]} max-width=${maxWidth} width=${w}`).toBe(true)
    }
  })
  it.each(PHONE_WIDTHS)('on phones modals become 100%-wide sheets (never wider than viewport) at %ipx', width => {
    for (const match of [['.modal'], ['.modal', '.modal.wide'], ['.modal', '.modal.xl']]) {
      const w = effective(match, 'width', width)
      expect(w === '100%' || vwOk(w) || vwOk(effective(match, 'max-width', width)), match[match.length - 1]).toBe(true)
    }
  })
  it('no rule gives a modal a px or >94vw max-width', () => {
    const bad = RULES.filter(rule => rule.selectors.some(sel => /^\.modal(\.[\w-]+)?$/.test(sel)) && rule.decl['max-width'] && rule.decl['max-width'] !== 'none' && !vwOk(rule.decl['max-width']))
    expect(bad.map(rule => `${rule.file}:${rule.selectors.join(',')}=${rule.decl['max-width']}`)).toEqual([])
  })
  it('.modal max-height uses dvh on desktop', () => {
    expect(effective(['.modal'], 'max-height', 1440)).toMatch(/dvh/)
  })
  it.each([320, 600])('.mo-b and every .mo-b variant are one column at %ipx', width => {
    const variants = [...new Set(RULES.flatMap(rule => rule.selectors).filter(sel => /^\.mo-b(\.[\w-]+)*$/.test(sel)))]
    expect(variants.length).toBeGreaterThan(1)
    for (const variant of variants) {
      const cols = effective(variant === '.mo-b' ? ['.mo-b'] : ['.mo-b', variant], 'grid-template-columns', width)
      expect(cols, variant).toBe('1fr')
    }
  })
  it('.mo-b is two columns at 601px (boundary)', () => {
    expect(effective(['.mo-b'], 'grid-template-columns', 601)).toBe('1fr 1fr')
  })
  it.each([601, 901, 1440])('drawer is min(400px,100%) at %ipx', width => {
    expect(effective(['.drawer'], 'width', width)).toBe('min(400px,100%)')
  })
  it.each([601, 1440])('kanban .col is min(256px,85vw) and does not shrink at %ipx', width => {
    expect(effective(['.col'], 'width', width)).toBe('min(256px,85vw)')
    expect(effective(['.col'], 'flex-shrink', width)).toBe('0')
  })
  it.each(PHONE_WIDTHS)('phone overrides keep drawer <=100% and .col <=85vw at %ipx', width => {
    expect(effective(['.drawer'], 'width', width)).toMatch(/^(100%|min\(400px,100%\))$/)
    const col = effective(['.col'], 'width', width) ?? ''
    expect(col === 'min(256px,85vw)' || (/^\d+vw$/.test(col) && Number.parseFloat(col) <= 85), col).toBe(true)
  })
})

describe('AC7: large screens cap content width', () => {
  const PAD_KIDS = '.pad>:not(.tbl-wrap):not(.narrow)'
  it.each([1920, 2560])('.pad children (except .tbl-wrap) are capped at 1600px and centred at %ipx', width => {
    expect(effective([PAD_KIDS], 'max-width', width)).toBe('1600px')
    expect(effective([PAD_KIDS], 'margin-inline', width)).toBe('auto')
  })
  it('the cap selector excludes .tbl-wrap so wide tables keep the full width', () => {
    expect(PAD_KIDS).toContain(':not(.tbl-wrap)')
    expect(rulesFor(PAD_KIDS).every(rule => rule.media === null)).toBe(true)
  })
  it('.pad.narrow stays 720px and its children are not re-capped/centred', () => {
    expect(effective(['.pad', '.pad.narrow'], 'max-width', 2560)).toBe('720px')
    expect(effective(['.pad.narrow>*'], 'max-width', 2560)).toBe('none')
    expect(effective(['.pad.narrow>*'], 'margin-inline', 2560)).toBe('0')
  })
  it('.inv children are capped at 1600px and centred', () => {
    expect(effective(['.inv>*'], 'max-width', 2560)).toBe('1600px')
    expect(effective(['.inv>*'], 'margin-inline', 2560)).toBe('auto')
  })
})

describe('AC8: HR grids cannot overflow at 768-1100px', () => {
  const fr = (cols: string) => cols.replace(/minmax\([^()]*(\([^()]*\))?[^()]*\)/g, ' ').match(/[\d.]+fr/g) ?? []
  const safe = (grid: string[], kids: string, width: number) => {
    const cols = effective(grid, 'grid-template-columns', width)
    if (!cols) return true
    return fr(cols).length === 0 || effective([kids], 'min-width', width) === '0'
  }
  it.each([768, 899, 900, 901, 1024, 1100])('.hr-line has no bare fr track (or min-width:0 children) at %ipx', width => {
    expect(safe(['.hr-line'], '.hr-line>*', width), `.hr-line = ${effective(['.hr-line'], 'grid-template-columns', width)}`).toBe(true)
  })
  it.each([900, 1024, 1100])('.pr-colhead / .pr-head / .ex-head columns are minmax(0,...) at %ipx', width => {
    for (const sel of ['.pr-colhead', '.pr-head', '.ex-head']) {
      const cols = effective([sel], 'grid-template-columns', width) ?? ''
      expect(cols, sel).toMatch(/minmax\(0,/)
      expect(fr(cols), sel).toEqual([])
    }
  })
  it.each([768, 899])('.pr-head / .ex-head stay safe below 900px via min-width:0 children at %ipx', width => {
    expect(safe(['.pr-head'], '.pr-head>*', width)).toBe(true)
    expect(safe(['.ex-head'], '.ex-head>*', width)).toBe(true)
  })
  it('.hr-grid2 uses min(260px,100%) and no bare minmax(260px,...) remains', () => {
    expect(effective(['.hr-grid2'], 'grid-template-columns', 320)).toContain('minmax(min(260px,100%),1fr)')
    expect(RULES.filter(rule => rule.selectors.includes('.hr-grid2') && /minmax\(260px/.test(rule.decl['grid-template-columns'] ?? ''))).toEqual([])
  })
})
