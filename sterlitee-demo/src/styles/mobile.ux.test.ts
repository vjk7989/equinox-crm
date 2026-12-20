import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// Cascade resolver for the mobile UX pass (same model as layout.resp.test.ts: exact selector match, specificity, source order).
const SRC = fileURLToPath(new URL('..', import.meta.url))
const FILES = ['styles/crm-settings.css', 'inventory.css', 'styles/hr.css', 'styles/hr-payroll.css', 'styles/hr-exits.css', 'styles.css', 'styles/mobile-shell.css', 'styles/mobile-record.css', 'styles/mobile-admin.css']
type Rule = { file: string; order: number; media: string | null; selectors: string[]; decl: Record<string, string> }

const splitTop = (text: string) => {
  const out: string[] = []
  let depth = 0, cur = ''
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
      let depth = 1, close = open + 1
      while (depth && close < text.length) { if (text[close] === '{') depth++; else if (text[close] === '}') depth--; close++ }
      const inner = text.slice(open + 1, close - 1)
      if (prelude.startsWith('@media')) walk(inner, [media, prelude.slice(6).replace(/\s+/g, '')].filter(Boolean).join(' && '))
      else if (prelude.startsWith('@supports')) walk(inner, media)
      else if (!prelude.startsWith('@')) {
        const decl: Record<string, string> = {}
        for (const part of inner.split(';')) { const colon = part.indexOf(':'); if (colon > 0) decl[part.slice(0, colon).trim()] = part.slice(colon + 1).trim() }
        rules.push({ file, order: counter++, media, selectors: splitTop(prelude.replace(/\s+/g, ' ')), decl })
      }
      index = close
    }
  }
  walk(css.replace(/\/\*[\s\S]*?\*\//g, ''), null)
  return rules
}
const RULES = FILES.flatMap(file => parseCss(readFileSync(join(SRC, file), 'utf8'), file))
const mediaMatches = (media: string | null, width: number) => !media || media.split(' && ').every(group => group.split(',').some(query => {
  if (/print/.test(query)) return false
  return [...query.matchAll(/\(([\w-]+):([^)]+)\)/g)].every(([, feature, value]) => {
    if (feature === 'max-width') return width <= Number.parseFloat(value)
    if (feature === 'min-width') return width >= Number.parseFloat(value)
    if (feature === 'pointer') return value === 'fine'
    if (feature === 'hover') return value === 'hover'
    return true
  })
}))
const specificity = (selector: string) => {
  const s = selector.replace(/::[\w-]+/g, ' ')
  const ids = (s.match(/#[\w-]+/g) ?? []).length
  const classes = (s.match(/\.[\w-]+|\[[^\]]*\]|:(?!not|has|is|where)[\w-]+/g) ?? []).length
  const elements = (s.replace(/\[[^\]]*\]/g, '').replace(/[.#:][\w-]+/g, '').match(/[a-z][\w-]*/gi) ?? []).length
  return ids * 10000 + classes * 100 + elements
}
function effective(matching: string[], prop: string, width: number): string | undefined {
  let best: { important: boolean; spec: number; order: number; value: string } | undefined
  for (const rule of RULES) {
    if (!mediaMatches(rule.media, width)) continue
    for (const sel of rule.selectors) {
      if (!matching.includes(sel) || rule.decl[prop] === undefined) continue
      const important = /!important$/.test(rule.decl[prop])
      const cand = { important, spec: specificity(sel), order: rule.order, value: rule.decl[prop].replace(/\s*!important$/, '') }
      if (!best || (cand.important !== best.important ? cand.important : cand.spec !== best.spec ? cand.spec > best.spec : cand.order > best.order)) best = cand
    }
  }
  return best?.value
}
const px = (value: string | undefined) => (value && /^\d+(\.\d+)?px$/.test(value) ? Number.parseFloat(value) : Number.NaN)
const PHONE = [320, 360, 375, 414, 600]
const DESKTOP = [601, 768, 900, 1024, 1440]

describe('A: record page CSS on phones', () => {
  it.each(PHONE)('%ipx: drawer max-width none beats the <=900 calc rule', width => {
    expect(effective(['.drawer'], 'max-width', width)).toBe('none')
  })
  it.each([601, 768, 900])('%ipx: drawer keeps the <=900 rule', width => {
    expect(effective(['.drawer'], 'max-width', width)).toBe('calc(100% - 24px)')
  })
  it.each(PHONE)('%ipx: bottom bar never scrolls sideways', width => {
    const overflow = effective(['.lead-actions'], 'overflow-x', width) ?? effective(['.lead-actions'], 'overflow', width)
    expect(overflow === undefined || overflow === 'visible' || overflow === 'hidden', String(overflow)).toBe(true)
    for (const sel of ['.lead-actions .comm', '.more-wrap', '.lead-actions>.btn,.more-wrap'.split(',')[0]]) expect(effective([sel], 'min-width', width)).toBe('0')
  })
  it.each(PHONE)('%ipx: bar buttons and menu items are >=44px tall', width => {
    expect(px(effective(['.lead-actions>.btn,.more-wrap>.btn'.split(',')[1]], 'height', width))).toBeGreaterThanOrEqual(44)
    expect(px(effective(['.comm .btn'], 'height', width))).toBeGreaterThanOrEqual(44)
    expect(px(effective(['.more-wrap .menu-i'], 'min-height', width))).toBeGreaterThanOrEqual(44)
  })
  it('More menu opens upward from the bottom bar (base .menu bottom:100%, not overridden)', () => {
    expect(effective(['.menu'], 'bottom', 375)).toBe('100%')
    expect(effective(['.more-wrap .menu'], 'top', 375)).toBeUndefined()
  })
  it.each(PHONE)('%ipx: header status select full width, >=44px', width => {
    expect(effective(['.lead-head .lead-status select'], 'width', width)).toBe('100%')
    expect(px(effective(['.lead-head .lead-status select'], 'height', width))).toBeGreaterThanOrEqual(44)
    expect(effective(['.lead-head .lead-status'], 'flex', width)).toBe('1 1 100%')
    expect(px(effective(['.lead-tel'], 'min-height', width))).toBeGreaterThanOrEqual(44)
  })
  it.each(PHONE)('%ipx: .lead-grid align-content:start', width => expect(effective(['.lead-grid'], 'align-content', width)).toBe('start'))
  it.each(PHONE)('%ipx: Log call outcome buttons >=44px and wrap', width => {
    expect(px(effective(['.out-seg button'], 'height', width))).toBeGreaterThanOrEqual(44)
    expect(effective(['.out-seg'], 'flex-wrap', width)).toBe('wrap')
  })
  it('Email and Merge (comm-email/comm-merge) is hidden only inside the record bottom bar, not in the RecordDrawer comm row', () => {
    const hiding = RULES.filter(rule => mediaMatches(rule.media, 375) && rule.decl.display === 'none' && rule.selectors.some(sel => /\.comm \.comm-email/.test(sel)))
    expect(hiding.length).toBeGreaterThan(0)
    for (const rule of hiding) for (const sel of rule.selectors.filter(s => /\.comm \.comm-email/.test(s))) expect(sel, 'unscoped rule also hides Email in .dr-comm').toMatch(/\.lead-actions/)
  })
})

describe('C: shell and inventory CSS', () => {
  it.each(PHONE)('%ipx: .views is one scrolling row', width => {
    expect(effective(['.views'], 'flex-wrap', width)).toBe('nowrap')
    expect(effective(['.views'], 'overflow-x', width)).toBe('auto')
    expect(effective(['.views>.btn'], 'flex', width)).toBe('0 0 auto')
  })
  it.each(DESKTOP)('%ipx: .views rules do not apply', width => {
    expect(effective(['.views'], 'flex-wrap', width)).not.toBe('nowrap')
  })
  it.each([320, 375, 399, 400])('%ipx: inventory grid is 2 columns', width => {
    expect(effective(['.inv-grid'], 'grid-template-columns', width)).toBe('repeat(2,minmax(0,1fr))')
  })
  it.each([401, 414, 600, 1024])('%ipx: inventory grid keeps auto-fill', width => {
    expect(effective(['.inv-grid'], 'grid-template-columns', width)).toMatch(/auto-fill/)
  })
  it('overdue colour set for light and dark', () => {
    expect(effective(['.rc-over'], 'color', 375)).toBe('var(--bad)')
    const tokens = readFileSync(join(SRC, 'styles/tokens.css'), 'utf8')
    expect(tokens).toContain('--bad:#b32d2d')
    expect(tokens).toContain('--bad:#ff9a9a')
  })
  it.each(PHONE)('%ipx: My Day task checkbox hit area >=44px (24 + 2x10 margin)', width => {
    const size = px(effective(['.task input[type=checkbox]'], 'width', width)) + 2 * px(effective(['.task input[type=checkbox]'], 'margin', width))
    expect(size).toBeGreaterThanOrEqual(44)
  })
})

// Compares against the committed CSS; once committed there are no new rules and this passes trivially.
describe('desktop-safe: every new/changed rule sits in a phone media query', () => {
  const CHANGED = ['src/inventory.css', 'src/styles/mobile-shell.css', 'src/styles/mobile-record.css', 'src/styles/mobile-admin.css']
  // .rc-* cards only render in the phone card list, so a global rule there cannot reach desktop.
  const PHONE_ONLY_SELECTOR = /^\.rc(-|$)/
  // Reviewed every-width rules (DS-B4 moved the inventory status tiles, filters and badges onto shared components; their rules apply at every width by design): the status tiles are buttons now (reset keeps the desktop look, .on marks the active filter), the phone-only Filters toggle is hidden by default, and the price badge exists at every width.
  const REVIEWED_ALL_WIDTHS = new Set(['.stat-tile.on', '.inv-head', '.inv-kpis', '.inv-ic', '.t-total', '.t-avail', '.t-hold', '.t-book', '.t-sold', '.inv-svg', '.inv-map', '.inv-svg g[role=button]', '.inv-card', '.ds-filters', '.inv-tile', '.inv-tile.sel', '.inv-w34', '.inv-bar-tight', '.inv-bar-mb2', '.inv-bar-mb3', '.inv-bar-my', '.inv-push', '.inv-grow', '.inv-wrapany', '.inv-track', '.rt-h.sm', '.rt-note.mid', '.rt-row.wrap', '.rt-h', '.rt-note', '.rt-sum', '.cs-h', '.cs-mb', '.cs-lines', '.cs-check', '.inv-block', '.inv-fixed', '.inv-mb', '.inv-w18', '.inv-bar', '.inv-bar-mb', '.inv-tap', '.inv-list', '.inv-row', '.inv-pick', '.inv-pick input', '.inv-share', '.inv-svg-label', '.inv-wrap', '.inv-fit', '.inv-card', '.inv-controls'])
  const key = (rule: Rule) => `${rule.media}|${rule.selectors.join(',')}|${JSON.stringify(rule.decl)}`
  let head: Record<string, string> = {}
  try {
    const root = fileURLToPath(new URL('../..', import.meta.url))
    head = Object.fromEntries(CHANGED.map(file => [file, execFileSync('git', ['show', `HEAD:./${file}`], { cwd: root, encoding: 'utf8' })]))
  } catch { head = {} }
  it.skipIf(!Object.keys(head).length).each(CHANGED)('%s', file => {
    const before = new Set(parseCss(head[file], file).map(key))
    const after = parseCss(readFileSync(join(SRC, file.replace(/^src\//, '')), 'utf8'), file)
    const offenders = after.filter(rule => !before.has(key(rule)))
      .filter(rule => !(rule.media && [...rule.media.matchAll(/max-width:(\d+)px/g)].some(m => Number(m[1]) <= 600) && !/min-width|pointer/.test(rule.media)))
      .filter(rule => !rule.selectors.every(sel => PHONE_ONLY_SELECTOR.test(sel)))
      // DS-04: the touch 16px rule only swapped its value for var(--fs-input) (still 16px, same block).
      .filter(rule => !(rule.media === '(max-width:600px),(pointer:coarse)' && rule.decl['font-size'] === 'var(--fs-input)'))
      .filter(rule => !(file === 'src/inventory.css' && !rule.media && rule.selectors.every(sel => REVIEWED_ALL_WIDTHS.has(sel))))
    expect(offenders.map(rule => `${rule.media ?? '(no media)'} ${rule.selectors.join(',')}`)).toEqual([])
  })
})
