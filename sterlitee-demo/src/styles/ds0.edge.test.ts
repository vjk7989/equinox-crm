// Edge tests for design-system Phase 0 (plan-design-system.md DS-01 to DS-04, DESIGN-SYSTEM.md sections 1-2).
// The guard's rule functions are not exported, so they are lifted from its source and run on fixture strings.
import { execSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { transformSync } from 'esbuild'
import { describe, expect, it } from 'vitest'

const SRC = fileURLToPath(new URL('..', import.meta.url))
const APP = join(SRC, '..')
const read = (file: string) => readFileSync(join(SRC, file), 'utf8')
const walk = (dir: string): string[] => readdirSync(dir).flatMap(name => {
  const path = join(dir, name)
  return statSync(path).isDirectory() ? (name === 'node_modules' ? [] : walk(path)) : [path]
})
const SOURCE_FILES = walk(SRC).map(file => relative(SRC, file).split('\\').join('/')).filter(name => /\.(css|tsx?)$/.test(name) && !/\.test\.tsx?$/.test(name))
const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '')
const TOKENISED = ['styles.css', 'styles/dialog.css', 'styles/mobile-shell.css']

// ---------- minimal CSS parser (same approach as layout.resp.test.ts) ----------
type CssRule = { file: string; order: number; media: string | null; selectors: string[]; decl: Record<string, string> }
const splitTop = (text: string) => {
  const out: string[] = []
  let depth = 0
  let current = ''
  for (const char of text) {
    if (char === '(') depth++
    else if (char === ')') depth--
    if (char === ',' && depth === 0) { out.push(current.trim()); current = '' } else current += char
  }
  if (current.trim()) out.push(current.trim())
  return out
}
let order = 0
const parseCss = (css: string, file: string): CssRule[] => {
  const rules: CssRule[] = []
  const visit = (text: string, media: string | null) => {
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
      if (prelude.startsWith('@media')) visit(inner, [media, prelude.slice(6).replace(/\s+/g, '')].filter(Boolean).join(' && '))
      else if (prelude.startsWith('@supports')) visit(inner, media)
      else if (!prelude.startsWith('@')) {
        const decl: Record<string, string> = {}
        for (const part of inner.split(';')) {
          const colon = part.indexOf(':')
          if (colon > 0) decl[part.slice(0, colon).trim()] = part.slice(colon + 1).trim()
        }
        rules.push({ file, order: order++, media, selectors: splitTop(prelude.replace(/\s+/g, ' ')), decl })
      }
      index = close
    }
  }
  visit(stripComments(css), null)
  return rules
}
const mediaMatches = (media: string | null, width: number, coarse = false) => !media || media.split(' && ').every(group => group.split(',').some(query =>
  [...query.matchAll(/\(([\w-]+):([^)]+)\)/g)].every(([, feature, value]) => {
    if (feature === 'max-width') return width <= Number.parseFloat(value)
    if (feature === 'min-width') return width >= Number.parseFloat(value)
    if (feature === 'pointer') return coarse ? value === 'coarse' : value === 'fine'
    if (feature === 'hover') return coarse ? value === 'none' : value === 'hover'
    return true
  })))
const specificity = (selector: string) => {
  const s = selector.replace(/::[\w-]+/g, ' ')
  const ids = (s.match(/#[\w-]+/g) ?? []).length
  const classes = (s.match(/\.[\w-]+|\[[^\]]*\]|:(?!not|has|is|where)[\w-]+/g) ?? []).length
  const elements = (s.replace(/\[[^\]]*\]/g, '').replace(/[.#:][\w-]+/g, '').match(/[a-z][\w-]*/gi) ?? []).length
  return ids * 10000 + classes * 100 + elements
}

// ---------- tokens ----------
const TOKENS = read('styles/tokens.css')
const MOBILE_SHELL = read('styles/mobile-shell.css')
const tokenRules = parseCss(TOKENS, 'styles/tokens.css')
const declared = (predicate: (rule: CssRule) => boolean) => Object.assign({}, ...tokenRules.filter(predicate).map(rule => Object.fromEntries(Object.entries(rule.decl).filter(([name]) => name.startsWith('--')))))
const isRoot = (rule: CssRule) => rule.selectors.includes(':root')
const isDark = (rule: CssRule) => rule.selectors.includes('[data-mode=dark]') || rule.selectors.includes('[data-mode]')
const LIGHT: Record<string, string> = declared(rule => rule.media === null && isRoot(rule))
const DARK_OWN: Record<string, string> = declared(rule => rule.media === null && isDark(rule))
const DARK: Record<string, string> = { ...LIGHT, ...DARK_OWN }
const DEFINED = new Set([...tokenRules.flatMap(rule => Object.keys(rule.decl)), ...parseCss(MOBILE_SHELL, 'mobile-shell').flatMap(rule => Object.keys(rule.decl))].filter(name => name.startsWith('--')))
const TONES = ['good', 'warn', 'bad', 'info', 'mute']
const CATS = ['blue', 'purple', 'orange', 'turquoise', 'yellow', 'green', 'red', 'pink', 'gray']

const fullHex = (hex: string) => hex.length === 4 ? '#' + [...hex.slice(1)].map(c => c + c).join('') : hex
const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(fullHex(hex).slice(i, i + 2), 16) / 255).map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: string, b: string) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }
// Follows var() chains to a literal hex in the given mode.
const resolve = (mode: Record<string, string>, name: string, seen = 0): string => {
  const value = mode[name]
  if (!value || seen > 5) throw new Error(`${name} has no value`)
  const ref = value.match(/^var\((--[\w-]+)\)$/)
  if (ref) return resolve(mode, ref[1], seen + 1)
  if (!/^#[0-9a-fA-F]{3}$|^#[0-9a-fA-F]{6}$/.test(value)) throw new Error(`${name} is not a plain hex (${value})`)
  return value
}

describe('DS-01 tokens: every var(--x) used resolves to a definition', () => {
  // Local, per-component custom properties (e.g. --k in hr.css) and the kiosk block are defined in their own file.
  const localDefinitions = (text: string) => new Set([...text.matchAll(/(?<![\w-])(--[a-zA-Z][\w-]*)\s*['"]?\s*:/g)].map(found => found[1]))
  const usages = SOURCE_FILES.flatMap(name => {
    const text = name.endsWith('.css') ? stripComments(read(name)) : read(name)
    const local = localDefinitions(text)
    return [...text.matchAll(/var\(\s*(--[\w-]+)\s*([,)])/g)].map(found => ({ name, token: found[1], fallback: found[2] === ',', local: local.has(found[1]) }))
  })

  it('finds token usages at all (scan is live)', () => expect(usages.length).toBeGreaterThan(200))
  it('no usage without a fallback points at an undefined token (typo or missing token)', () => {
    const missing = usages.filter(use => !use.fallback && !use.local && !DEFINED.has(use.token)).map(use => `${use.name}: ${use.token}`)
    expect(missing).toEqual([])
  })
  it('usages with a fallback such as var(--tabbar-h,0px) are not reported even where the token is unset', () => {
    expect(usages.some(use => use.token === '--tabbar-h' && use.fallback)).toBe(true)
  })
  it('the scanner itself catches a typo (negative control)', () => {
    const text = '.x{color:var(--tx-22);margin:var(--sp-9, 0px)}'
    const found = [...text.matchAll(/var\(\s*(--[\w-]+)\s*([,)])/g)].filter(match => match[2] === ')' && !DEFINED.has(match[1])).map(match => match[1])
    expect(found).toEqual(['--tx-22'])
  })
  it('--tabbar-h (set only at <=600px) is never used without a fallback outside a max-width:600px block', () => {
    const rules = SOURCE_FILES.filter(name => name.endsWith('.css')).flatMap(name => parseCss(read(name), name))
    const bad = rules.filter(rule => Object.values(rule.decl).some(value => /var\(--tabbar-h\)/.test(value)) && !(rule.media ?? '').includes('max-width:600px'))
      .map(rule => `${rule.file}: ${rule.selectors.join(',')}`)
    expect(bad).toEqual([])
  })
})

describe('DS-01 tokens: spec section 2 exists in both modes', () => {
  const spec = readFileSync(join(APP, 'DESIGN-SYSTEM.md'), 'utf8')
  const section2 = spec.slice(spec.indexOf('## 2. Tokens'), spec.indexOf('### 2.7'))
  const section21 = spec.slice(spec.indexOf('### 2.1'), spec.indexOf('### 2.2'))
  const specTokens = [...new Set([...section2.matchAll(/`(--[a-z][\w-]*[a-z0-9])(?![\w<-])/g)].map(found => found[1]))]
    .concat(TONES.flatMap(tone => [`--${tone}`, `--${tone}-bg`, `--${tone}-solid`]), CATS.flatMap(cat => [`--cat-${cat}`, `--cat-${cat}-bg`]))

  it('reads a non-trivial token list from the spec', () => expect(specTokens.length).toBeGreaterThan(50))
  it.each([...new Set(specTokens)])('%s is defined (tokens.css or mobile-shell.css)', token => expect(DEFINED.has(token)).toBe(true))

  // Rows of the 2.1 table whose dark column is a value (not "same"/"computed") must be re-declared in dark.
  const darkRows = [...section21.matchAll(/^\| `(--[\w-]+)`(?:, `(--[\w-]+)`)? \|[^|]*\| ([^|]*) \|/gm)].filter(row => !/^(same|computed)/.test(row[3].trim())).flatMap(row => [row[1], row[2]].filter(Boolean))
  const mustDiffer = [...darkRows, ...TONES.flatMap(tone => [`--${tone}`, `--${tone}-bg`]), ...CATS.flatMap(cat => [`--cat-${cat}`, `--cat-${cat}-bg`]), '--sh-1', '--sh-2', '--sh-3']
  it.each([...new Set(mustDiffer)])('%s has its own dark value', token => expect(DARK_OWN[token], token).toBeDefined())

  // Deliberately mode-independent (spec gives one value): brand pair, solids, destructive fill, toast, preview swatches, dot marks, scales.
  const INHERITED = /^--(primary|accent|on-primary|on-accent|[a-z]+-solid|on-bad|bad-strong|bad-fill|toast-[a-z]+|prev-[a-z-]+|cat-[a-z]+-mark|fs-[\w]+|sp-[\w]+|r-[\w]+|z-[\w-]+|h-[\w-]+)$/
  it('every light token holding a colour is re-declared in dark or is on the deliberate inherit list', () => {
    const orphans = Object.entries(LIGHT).filter(([name, value]) => /#|rgba?\(/.test(value) && !(name in DARK_OWN) && !INHERITED.test(name)).map(([name]) => name)
    expect(orphans).toEqual([])
  })
  it('dark mode introduces no token that light mode lacks (no dark-only names)', () => {
    expect(Object.keys(DARK_OWN).filter(name => !(name in LIGHT))).toEqual([])
  })
  it('--fs-input is 16px and is not changed by any media block or by dark mode', () => {
    expect(LIGHT['--fs-input']).toBe('16px')
    expect(tokenRules.filter(rule => '--fs-input' in rule.decl).map(rule => [rule.media, rule.decl['--fs-input']])).toEqual([[null, '16px']])
  })
  it('the phone type scale matches spec 2.4 (13/15/24/34 desktop, 14/16/22/28 phone)', () => {
    const phone = declared(rule => rule.media === '(max-width:600px)' && isRoot(rule))
    expect([LIGHT['--fs-md'], LIGHT['--fs-lg'], LIGHT['--fs-2xl'], LIGHT['--fs-3xl']]).toEqual(['13px', '15px', '24px', '34px'])
    expect([phone['--fs-md'], phone['--fs-lg'], phone['--fs-2xl'], phone['--fs-3xl']]).toEqual(['14px', '16px', '22px', '28px'])
  })
  it('mobile-admin.css no longer redeclares --mut (DS-01 duplicate removed)', () => {
    expect(read('styles/mobile-admin.css')).not.toMatch(/--mut\s*:/)
  })
  it('styles.css no longer holds a :root or dark token block', () => {
    expect(read('styles.css')).not.toMatch(/^:root|^\[data-mode=dark\]\{--/m)
  })
})

describe('DS-01 contrast: every text/background pair is at least 4.5:1 in both modes', () => {
  for (const [mode, values] of [['light', LIGHT], ['dark', DARK]] as const) {
    for (const tone of TONES) {
      it(`${mode}: --${tone} on --${tone}-bg`, () => expect(contrast(resolve(values, `--${tone}`), resolve(values, `--${tone}-bg`))).toBeGreaterThanOrEqual(4.5))
      it(`${mode}: --${tone} on --surface`, () => expect(contrast(resolve(values, `--${tone}`), resolve(values, '--surface'))).toBeGreaterThanOrEqual(4.5))
    }
    for (const cat of CATS) {
      it(`${mode}: --cat-${cat} on --cat-${cat}-bg`, () => expect(contrast(resolve(values, `--cat-${cat}`), resolve(values, `--cat-${cat}-bg`))).toBeGreaterThanOrEqual(4.5))
    }
    it(`${mode}: --on-bad (white) on --bad-fill`, () => {
      expect(resolve(values, '--on-bad').toLowerCase()).toMatch(/^#fff(fff)?$/)
      expect(contrast(resolve(values, '--on-bad'), resolve(values, '--bad-fill'))).toBeGreaterThanOrEqual(4.5)
    })
    it(`${mode}: --on-bad on --bad-strong (danger hover)`, () => expect(contrast(resolve(values, '--on-bad'), resolve(values, '--bad-strong'))).toBeGreaterThanOrEqual(4.5))
    it(`${mode}: --toast-tx and --toast-act on --toast-bg`, () => {
      expect(contrast(resolve(values, '--toast-tx'), resolve(values, '--toast-bg'))).toBeGreaterThanOrEqual(4.5)
      expect(contrast(resolve(values, '--toast-act'), resolve(values, '--toast-bg'))).toBeGreaterThanOrEqual(4.5)
    })
  }
  it('boundary: the ratio helper agrees with the spec figures (yellow #8a6a00 fails at 4.43, #7a5d00 passes at 5.41)', () => {
    expect(contrast('#8a6a00', '#faf0c8')).toBeLessThan(4.5)
    expect(contrast('#7a5d00', '#faf0c8')).toBeCloseTo(5.41, 1)
    expect(contrast('#fff', '#fff')).toBe(1)
  })
})

describe('DS-01 import order', () => {
  const main = read('main.tsx')
  const cssImports = [...main.matchAll(/^import\s+['"]([^'"]+\.css)['"]/gm)].map(found => found[1])
  it('main.tsx imports tokens.css before any other stylesheet', () => {
    expect(cssImports[0]).toBe('./styles/tokens.css')
    expect(cssImports.filter(file => file.endsWith('tokens.css'))).toHaveLength(1)
  })
  it('tokens.css is imported exactly once in the whole app (no second import re-ordering it)', () => {
    const importers = SOURCE_FILES.filter(name => /\.tsx?$/.test(name) && /import\s+['"][^'"]*tokens\.css['"]/.test(read(name)))
    expect(importers).toEqual(['main.tsx'])
  })
  it('no other stylesheet declares tokens on :root that tokens.css would have to win against', () => {
    const others = SOURCE_FILES.filter(name => name.endsWith('.css') && name !== 'styles/tokens.css')
      .flatMap(name => parseCss(read(name), name).filter(rule => rule.selectors.some(sel => sel === ':root' || sel === '[data-mode=dark]')).flatMap(rule => Object.keys(rule.decl).filter(key => key.startsWith('--') && key !== '--tabbar-h').map(key => `${name}: ${key}`)))
    expect(others).toEqual([])
  })
})

describe('DS-02 ui.tsx re-exports every name it exported before the split', () => {
  const BEFORE = ['chipColor', 'Chip', 'TopBar', 'EmptyState', 'SkeletonRows', 'SkeletonCards', 'initials', 'Logo', 'Wordmark', 'RegalParkLogo']
  it.each(BEFORE)('%s is still exported from ./ui', async name => {
    const ui = await import('../ui')
    expect(typeof (ui as Record<string, unknown>)[name]).toBe('function')
  })
  it('every name any file imports from ./ui is exported (importers found by scan)', async () => {
    const ui = await import('../ui') as Record<string, unknown>
    const imported = SOURCE_FILES.filter(name => /\.tsx?$/.test(name)).flatMap(name =>
      [...read(name).matchAll(/import\s*\{([^}]*)\}\s*from\s*['"](?:\.\.\/)*(?:\.\/)?ui['"]/g)].flatMap(found => found[1].split(',').map(part => part.trim().split(/\s+as\s+/)[0]).filter(Boolean).map(symbol => ({ name, symbol }))))
    expect(imported.length).toBeGreaterThan(20)
    expect(imported.filter(({ symbol }) => !/^type\s/.test(symbol) && typeof ui[symbol] === 'undefined').map(({ name, symbol }) => `${name}: ${symbol}`)).toEqual([])
  })
  it('the split modules export the same objects ui.tsx re-exports (no duplicate copy)', async () => {
    const [ui, chip, top, empty, skeleton] = await Promise.all([import('../ui'), import('../ui/Chip'), import('../ui/TopBar'), import('../ui/EmptyState'), import('../ui/Skeleton')])
    expect([ui.Chip, ui.chipColor, ui.TopBar, ui.EmptyState, ui.SkeletonRows, ui.SkeletonCards]).toEqual([chip.Chip, chip.chipColor, top.TopBar, empty.EmptyState, skeleton.SkeletonRows, skeleton.SkeletonCards])
  })
  it('initials: empty name, one word, three words', async () => {
    const { initials } = await import('../ui')
    expect(initials('')).toBe('')
    expect(initials('Asha')).toBe('A')
    expect(initials('Asha Rani Kumar')).toBe('AR')
  })
  it('chipColor is stable for the same value and handles an empty string', async () => {
    const { chipColor } = await import('../ui')
    expect(chipColor('Hot')).toBe(chipColor('Hot'))
    expect(typeof chipColor('')).toBe('string')
  })
})

// ---------- guard rules lifted from designSystem.guard.test.ts ----------
type GuardRule = { id: string; kind: 'css' | 'tsx' | 'code'; count: (text: string, file: string) => number }
const GUARD = read('styles/designSystem.guard.test.ts')
const lift = (start: string, end: string) => { const from = GUARD.indexOf(start); const to = GUARD.indexOf(end, from); if (from < 0 || to < 0) throw new Error(`guard source changed: ${start}`); return GUARD.slice(from, to) }
const guardCode = [
  "type Rule = { id: string; what: string; spec: string; kind: 'css' | 'tsx' | 'code'; count: (text: string, file: string) => number }",
  lift('const HEX', '\n'), lift('const ALLOWED_WIDTHS', '\n'), lift('const matches', '\n'),
  lift('const withoutKioskTokens', 'const counts'),
].join('\n')
const { RULES: GUARD_RULES, inScope } = new Function(`${transformSync(guardCode, { loader: 'ts' }).code}\nreturn { RULES, inScope }`)() as { RULES: GuardRule[]; inScope: (rule: GuardRule, name: string) => boolean }
const rule = (prefix: string) => GUARD_RULES.find(candidate => candidate.id.startsWith(prefix))!
const count = (prefix: string, text: string, file = 'pages/Probe.tsx') => rule(prefix).count(text, file)
const TEST_FILE_FILTER = new RegExp((GUARD.match(/filter\(\(\{ name \}\) => !\/(.+?)\/\.test\(name\)\)/) ?? [])[1] ?? 'unmatched')
const overExpression = (GUARD.match(/const over = (Object\.entries\(counts\[rule\.id\]\)\.filter\(.*)$/m) ?? [])[1]
const over = new Function('counts', 'rule', 'allowed', `return ${overExpression}`) as (counts: Record<string, Record<string, number>>, rule: { id: string }, allowed: Record<string, number>) => [string, number][]

describe('DS-03 guard (a): raw colour in CSS', () => {
  it('lifted all eight rules a-h', () => expect(GUARD_RULES.map(item => item.id[0])).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']))
  it.each([['#abc', 3], ['#abcd', 4], ['#aabbcc', 6], ['#aabbccdd', 8]])('counts %s (%i digits)', hex => expect(count('a', `.x{color:${hex}}`, 'pages.css')).toBe(1))
  it('ignores an empty file', () => expect(count('a', '', 'pages.css')).toBe(0))
  it('does not count a 9-digit run (not a colour)', () => expect(count('a', '.x{color:#aabbccdde}', 'pages.css')).toBe(0))
  it('counts rgb() and rgba()', () => expect(count('a', '.x{color:rgb(0,0,0);background:rgba(0,0,0,.5)}', 'pages.css')).toBe(2))
  it('counts hex inside a comment (literal rule 1: no hex outside token files)', () => expect(count('a', '/* was #8a6a00 */.x{color:var(--warn)}', 'pages.css')).toBe(1))
  it('counts a raw colour inside a url() data URI', () => expect(count('a', ".x{background:url(\"data:image/svg+xml;utf8,<svg fill='#ff0000'/>\")}", 'pages.css')).toBe(1))
  it('does not count a %23-encoded colour in a data URI (documents the blind spot)', () => expect(count('a', '.x{background:url("data:image/svg+xml,%3Csvg fill=%23ff0000/%3E")}', 'pages.css')).toBe(0))
  it('exempts styles/tokens.css only', () => {
    expect(count('a', ':root{--x:#123456}', 'styles/tokens.css')).toBe(0)
    expect(count('a', ':root{--x:#123456}', 'styles/tokens2.css')).toBe(1)
  })
  it('exempts only the first .gre-desk{} block of greDesk.css', () => {
    expect(count('a', '.gre-desk{--navy:#181545}.gd-x{color:#fff}', 'gre/greDesk.css')).toBe(1)
    expect(count('a', '.gre-desk{--navy:#181545}', 'other/greDesk.css')).toBe(1)
  })
  // BUG: guard a only matches /rgba?\(/. Spec rule 1 forbids raw colours; hsl()/hsla() slip through.
  // designSystem.guard.test.ts:42 -> add `+ matches(..., /hsla?\(/g)` (and rewrite the baseline).
  it('counts hsl() and hsla() as raw colours', () => expect(count('a', '.x{color:hsl(0 0% 0%);background:hsla(0,0%,0%,.5)}', 'pages.css')).toBe(2))
})

describe('DS-03 guard (b): hex in TSX/TS', () => {
  it('counts hex in a .tsx page', () => expect(count('b', "const c = '#123456'", 'pages/Probe.tsx')).toBe(1))
  it('the guard walks .tsx files for rule b', () => expect(inScope(rule('b'), 'pages/Probe.tsx')).toBe(true))
  // BUG: rule b has kind 'tsx', and inScope('tsx') only accepts .tsx, so plain .ts files are never scanned.
  // The theme.ts / pages/siteMapSvg.ts exemptions at designSystem.guard.test.ts:43 are dead code, and a hex
  // added to e.g. data/colours.ts passes. Fix: make rule b kind 'code' (designSystem.guard.test.ts:43).
  it('a plain .ts file with a hex is in scope for rule b (exemptions for theme.ts imply .ts is covered)', () => expect(inScope(rule('b'), 'data/colours.ts')).toBe(true))
  it('theme.ts and pages/siteMapSvg.ts are exempt when counted', () => {
    expect(count('b', "'#123456'", 'theme.ts')).toBe(0)
    expect(count('b', "'#123456'", 'pages/siteMapSvg.ts')).toBe(0)
  })
})

describe('DS-03 guard (c): native dialogs', () => {
  it('counts confirm(), prompt() and alert()', () => expect(count('c', "confirm('x'); prompt('y'); alert('z')")).toBe(3))
  it('counts window.confirm() once (not twice)', () => expect(count('c', "if (window.confirm('Delete?')) go()")).toBe(1))
  it('counts window.alert()', () => expect(count('c', "window.alert('x')")).toBe(1))
  it('does not count confirm( inside an identifier: reconfirm(, onConfirm(, useConfirm(', () => expect(count('c', 'reconfirm(a); onConfirm(b); useConfirm(c); askConfirm(d)')).toBe(0))
  it('does not count a method on another object: dialog.confirm(', () => expect(count('c', 'dialog.confirm(x)')).toBe(0))
  it('does not count the bare word without a call', () => expect(count('c', "const label = 'confirm'")).toBe(0))
  it('exempts src/ui/', () => expect(count('c', "confirm('x')", 'ui/Dialog.tsx')).toBe(0))
  it('applies to .ts as well as .tsx', () => {
    expect(inScope(rule('c'), 'data/actions.ts')).toBe(true)
    expect(inScope(rule('c'), 'styles.css')).toBe(false)
  })
})

describe('DS-03 guard (d): hand-built overlay', () => {
  it('counts className="ov" outside ui/ and not inside ui/', () => {
    expect(count('d', '<div className="ov">')).toBe(1)
    expect(count('d', '<div className="ov">', 'ui/Dialog.tsx')).toBe(0)
  })
})

describe('DS-03 guard (e): breakpoints', () => {
  it.each(['@media(max-width:600px)', '@media(min-width:601px)', '@media(max-width:1100px)', '@media(min-width:1101px)', '@media(min-width:601px) and (max-width:1100px)', '@media(max-width:600px),(pointer:coarse)', '@media(prefers-reduced-motion:reduce)'])('allows %s', query => expect(count('e', `${query}{.x{color:red}}`, 'pages.css')).toBe(0))
  it.each(['@media(max-width:900px)', '@media(max-width:700px)', '@media (max-width: 640px)', '@media(min-width:1099px)', '@media(min-width:1102px)', '@media(max-width:599px)'])('counts %s (both sides of each allowed limit)', query => expect(count('e', `${query}{.x{color:red}}`, 'pages.css')).toBe(1))
  it('counts each bad width in a compound query', () => expect(count('e', '@media(min-width:700px) and (max-width:900px){}', 'pages.css')).toBe(2))
  it('ignores max-width outside @media', () => expect(count('e', '.x{max-width:900px}', 'pages.css')).toBe(0))
  // BUG: the width regex only reads integer px, so em/rem and decimal px breakpoints bypass rule e.
  // designSystem.guard.test.ts:46 -> match `(\d+(?:\.\d+)?)(px|em|rem)` and convert em/rem at 16px before the ALLOWED_WIDTHS check.
  it('counts a breakpoint written in em (56.25em = 900px)', () => expect(count('e', '@media(max-width:56.25em){.x{color:red}}', 'pages.css')).toBe(1))
  it('counts a decimal px breakpoint (899.98px)', () => expect(count('e', '@media(max-width:899.98px){.x{color:red}}', 'pages.css')).toBe(1))
})

describe('DS-03 guard (f): icon buttons need an accessible name', () => {
  it('counts an icon button with no label', () => expect(count('f', '<button className="ico" onClick={() => go()}><X /></button>')).toBe(1))
  it('counts className={`ico ${active}`} and className={"btn ico"}', () => expect(count('f', '<button className={`ico ${on}`}>x</button><button className={"btn ico"}>y</button>')).toBe(2))
  it('does not flag an icon button with aria-label, even after an arrow handler', () => expect(count('f', '<button onClick={() => go()} className="ico" aria-label="Close"><X /></button>')).toBe(0))
  it('does not flag className="icon" (not the ico class)', () => expect(count('f', '<button className="icon">x</button>')).toBe(0))
  it('reads the whole tag across lines', () => expect(count('f', '<button\n  className="ico"\n  onClick={() => { a(); b() }}\n  aria-label="Edit"\n>')).toBe(0))
  // BUG: only `aria-label` is accepted; `title` also gives the button an accessible name. designSystem.guard.test.ts:47
  // -> `!/\b(aria-label|aria-labelledby|title)=/.test(tag)`.
  it('does not flag an icon button named by title', () => expect(count('f', '<button className="ico" title="Close"><X /></button>')).toBe(0))
})

describe('DS-03 guard (g) and (h): px font sizes and inline styles', () => {
  it('counts font-size in integer and decimal px', () => expect(count('g', '.x{font-size:12px}.y{font-size: 12.5px}', 'pages.css')).toBe(2))
  it('does not count font-size from a token', () => expect(count('g', '.x{font-size:var(--fs-sm)}', 'pages.css')).toBe(0))
  it('exempts tokens.css (scale definitions)', () => expect(count('g', '.x{font-size:12px}', 'styles/tokens.css')).toBe(0))
  it('counts each style={{ in TSX', () => expect(count('h', '<a style={{ width: 1 }} /><b style={{ height: 2 }} />')).toBe(2))
  it('rule h only applies to .tsx', () => expect(inScope(rule('h'), 'styles.css')).toBe(false))
})

describe('DS-03 guard: file selection and ratchet', () => {
  it('excludes .test.ts and .test.tsx files and keeps ordinary sources', () => {
    expect(TEST_FILE_FILTER.test('styles/x.test.ts')).toBe(true)
    expect(TEST_FILE_FILTER.test('ui/Button.test.tsx')).toBe(true)
    expect(TEST_FILE_FILTER.test('ui/Button.tsx')).toBe(false)
    expect(TEST_FILE_FILTER.test('data/testing.ts')).toBe(false)
  })
  it('an inline-style count rising by one above the baseline fails; equal passes', () => {
    expect(over({ h: { 'pages/A.tsx': 4 } }, { id: 'h' }, { 'pages/A.tsx': 3 })).toEqual([['pages/A.tsx', 4]])
    expect(over({ h: { 'pages/A.tsx': 3 } }, { id: 'h' }, { 'pages/A.tsx': 3 })).toEqual([])
  })
  it('a new file not in the baseline is allowed zero', () => expect(over({ a: { 'new.css': 1 } }, { id: 'a' }, {})).toEqual([['new.css', 1]]))
  it('one file cannot borrow another file\'s allowance', () => expect(over({ a: { 'b.css': 2 } }, { id: 'a' }, { 'a.css': 5, 'b.css': 1 })).toEqual([['b.css', 2]]))
  it('the shipped baseline never allows the tokenised core files any raw colour, off-scale breakpoint or px font size', () => {
    const baseline = JSON.parse(read('styles/ds-baseline.json')) as Record<string, Record<string, number>>
    for (const id of ['a-raw-colour-css', 'e-breakpoint', 'g-font-size-px']) for (const file of TOKENISED) expect(baseline[id]?.[file] ?? 0, `${id} ${file}`).toBe(0)
  })
  it('the shipped baseline holds no test files and no files that no longer exist', () => {
    const baseline = JSON.parse(read('styles/ds-baseline.json')) as Record<string, Record<string, number>>
    const names = Object.values(baseline).flatMap(entry => Object.keys(entry))
    expect(names.filter(name => TEST_FILE_FILTER.test(name) || !existsSync(join(SRC, name)))).toEqual([])
  })
  it('the real guard fails and names the file when a new CSS file adds color:#123456 and a page adds confirm(\'x\')', () => {
    const css = join(SRC, 'zz-ds0-probe.css')
    const page = join(SRC, 'zz-ds0-probe.tsx')
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^VITEST|^DS_BASELINE$/.test(key)))
    let output = ''
    try {
      writeFileSync(css, '.probe{color:#123456}\n')
      writeFileSync(page, "export const probe = () => confirm('x')\n")
      try { execSync('npx vitest run src/styles/designSystem.guard.test.ts --maxWorkers=1', { cwd: APP, env, encoding: 'utf8', stdio: 'pipe' }) } catch (error) { const failed = error as { stdout?: string; stderr?: string }; output = `${failed.stdout ?? ''}${failed.stderr ?? ''}` }
    } finally {
      for (const file of [css, page]) if (existsSync(file)) unlinkSync(file)
    }
    expect(output, 'guard should have failed').toContain('zz-ds0-probe.css: 1 (allowed 0)')
    expect(output).toContain('zz-ds0-probe.tsx: 1 (allowed 0)')
  }, 180_000)
})

describe('DS-04 tokenised files: no raw values left', () => {
  it.each(TOKENISED)('%s has no hex, rgb(), hsl() or px font size', file => {
    const css = read(file)
    expect(css.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).toEqual([])
    expect(css.match(/(?:rgba?|hsla?)\(/g) ?? []).toEqual([])
    expect(css.match(/font-size:\s*\d+(?:\.\d+)?px/g) ?? []).toEqual([])
    expect(css.match(/(?:^|[;{])\s*font:[^;}]*\d+px/g) ?? []).toEqual([])
  })
  it.each(TOKENISED)('%s has no 900px/700px (or any off-scale) breakpoint', file => {
    const queries = stripComments(read(file)).match(/@media[^{]*/g) ?? []
    expect(queries.filter(query => /\b(900|899|901|700|699|701)px/.test(query))).toEqual([])
    const widths = queries.flatMap(query => [...query.matchAll(/(?:min|max)-width:\s*([\d.]+)(px|em|rem)/g)].map(found => `${found[1]}${found[2]}`))
    expect(widths.filter(width => !['600px', '601px', '1100px', '1101px'].includes(width))).toEqual([])
  })
})

describe('DS-04 layout at the new breakpoints (spec 2.6)', () => {
  const CORE = ['styles.css', 'styles/mobile-shell.css', 'styles/mobile-record.css', 'styles/mobile-admin.css', 'styles/dialog.css'].flatMap(file => parseCss(read(file), file))
  const effective = (selector: string, prop: string, width: number) => {
    let best: { spec: number; order: number; value: string } | undefined
    for (const item of CORE) {
      if (!mediaMatches(item.media, width) || !item.selectors.includes(selector) || item.decl[prop] === undefined) continue
      const spec = specificity(selector)
      if (!best || spec > best.spec || (spec === best.spec && item.order > best.order)) best = { spec, order: item.order, value: item.decl[prop] }
    }
    return best?.value
  }
  it.each([601, 768, 900, 1024, 1100])('tablet %ipx: side nav is the 56px icon rail', width => expect(effective('.side', 'width', width)).toBe('56px'))
  it.each([1101, 1280, 1920])('desktop %ipx: full 220px side nav', width => expect(effective('.side', 'width', width)).toBe('220px'))
  it.each([360, 390, 600])('phone %ipx: bottom tab bar shown, side nav hidden', width => {
    expect(effective('.tabbar', 'display', width)).toBe('flex')
    expect(effective('.side', 'display', width)).toBe('none')
  })
  it.each([601, 1024, 1280])('%ipx: no bottom tab bar', width => expect(effective('.tabbar', 'display', width)).toBe('none'))
  it.each([[1100, '1fr'], [1101, '1fr 1fr']])('.grid2 at %ipx is %s', (width, columns) => expect(effective('.grid2', 'grid-template-columns', width as number)).toBe(columns))
  it.each([[1100, 'wrap'], [1101, undefined]])('.main .top wraps at %ipx only in the compact range', (width, wrap) => expect(effective('.main .top', 'flex-wrap', width as number)).toBe(wrap))
})

describe('DS-04 touch inputs stay at 16px at every width', () => {
  // Bundle order: component CSS (App, lazy pages, ui/) is treated as loading before the main.tsx stylesheets,
  // matching layout.resp.test.ts; order inside one file is exact.
  const MAIN = ['styles/tokens.css', 'styles.css', 'styles/mobile-shell.css', 'styles/mobile-record.css', 'styles/mobile-admin.css', 'styles/dialog.css']
  const files = [...SOURCE_FILES.filter(name => name.endsWith('.css') && !name.startsWith('gre/') && !MAIN.includes(name)), ...MAIN]
  const all = files.flatMap(name => parseCss(read(name), name))
  const touch = all.filter(item => item.file === 'styles/mobile-shell.css' && item.decl['font-size'] === 'var(--fs-input)')
  const FORM = /(?:^|[\s>+~])(?:input|select|textarea)(?![\w-])(?!\[type=(?:checkbox|radio|file|range|color)\])[^\s>+~]*$/
  const fontSize = (decl: Record<string, string>) => decl['font-size'] ?? (decl.font ? (decl.font.match(/(\d+(?:\.\d+)?px|var\(--fs-[\w-]+\))/) ?? [])[1] ?? decl.font : undefined)
  const is16 = (value: string | undefined) => value === 'var(--fs-input)' || value === '16px'
  // Effective font-size of an element matched by `selector` (plus the bare element and any touch selector it ends with).
  const effectiveFor = (selector: string, width: number, coarse: boolean) => {
    const element = (selector.match(/(input|select|textarea)(?![\w-])[^\s>+~]*$/) ?? [])[1] ?? ''
    const matching = new Set([selector, element, ...touch.flatMap(item => item.selectors).filter(sel => selector.endsWith(' ' + sel) || selector === sel)])
    let best: { spec: number; order: number; value: string } | undefined
    for (const item of all) {
      if (!mediaMatches(item.media, width, coarse)) continue
      const value = fontSize(item.decl)
      if (value === undefined) continue
      for (const sel of item.selectors) {
        if (!matching.has(sel)) continue
        const spec = specificity(sel)
        if (!best || spec > best.spec || (spec === best.spec && item.order > best.order)) best = { spec, order: item.order, value }
      }
    }
    return best?.value
  }
  const formSelectors = [...new Set(all.filter(item => fontSize(item.decl) !== undefined).flatMap(item => item.selectors.filter(sel => FORM.test(sel))))]
  const risks = [[320, false], [390, false], [600, false], [601, true], [768, true], [1024, true], [1440, true]].flatMap(([width, coarse]) =>
    formSelectors.map(sel => ({ sel, width, coarse, value: effectiveFor(sel, width as number, coarse as boolean) })).filter(found => !is16(found.value))
      .map(found => `${found.width}px${found.coarse ? ' coarse' : ''}: ${found.sel} -> ${found.value}`))
  const fileOf = (sel: string) => all.find(item => item.selectors.includes(sel) && fontSize(item.decl) !== undefined)?.file ?? ''

  it('--fs-input resolves to 16px', () => expect(LIGHT['--fs-input']).toBe('16px'))
  it('the touch rule covers input, select and textarea for (max-width:600px),(pointer:coarse)', () => {
    const base = touch.find(item => item.media === '(max-width:600px),(pointer:coarse)')
    expect(base?.selectors).toEqual(expect.arrayContaining(['input', 'select', 'textarea']))
  })
  it.each([[320, false], [390, false], [600, false], [601, true], [768, true], [1024, true], [1440, true], [2560, true]])('bare input/select/textarea are 16px at %ipx (coarse=%s)', (width, coarse) => {
    for (const element of ['input', 'select', 'textarea']) expect(effectiveFor(element, width as number, coarse as boolean), element).toBe('var(--fs-input)')
  })
  it('a fine pointer above 600px does not get the touch size (desktop keeps the body size)', () => expect(effectiveFor('input', 601, false)).not.toBe('var(--fs-input)'))
  it('scan sees form-control selectors from several files', () => expect(formSelectors.length).toBeGreaterThan(10))
  it('no form control in the tokenised core files or ui/ drops below 16px on touch at any width', () => {
    const own = risks.filter(line => { const sel = line.split(': ')[1].split(' -> ')[0]; return !fileOf(sel).startsWith('styles/hr') })
    expect(own).toEqual([])
  })
  // BUG (pre-existing, outside the 3 tokenised files): hr.css:77 `.hr-line select,.hr-line textarea,.hr-card textarea{font:inherit}`
  // (specificity 0,1,1) beats mobile-shell's bare `select`/`textarea` 16px rule; hr.css:85/87/97 restore 16px only at <=600px,
  // so a touch tablet (coarse pointer, 601-1440px) gets 13px HR fields and iOS zooms. Fix: move hr.css:85-87's
  // font-size:16px into a `@media(max-width:600px),(pointer:coarse)` block (or use var(--fs-input) there).
  it('HR form controls stay 16px on a coarse pointer above 600px', () => {
    expect(risks.filter(line => fileOf(line.split(': ')[1].split(' -> ')[0]).startsWith('styles/hr'))).toEqual([])
  })
})
