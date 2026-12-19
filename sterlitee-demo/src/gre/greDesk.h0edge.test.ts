import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// H0.1 CSS and H1.1 import rules, checked on the source text.
const dir = join(process.cwd(), 'src', 'gre')
const css = readFileSync(join(dir, 'greDesk.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/@import\s+url\([^)]*\)[^;]*;/g, '')

// Splits the stylesheet into [selector, body] rules, descending into @media and skipping @keyframes/@import/@font-face.
function rules(source: string): { selector: string; body: string; media: string }[] {
  const out: { selector: string; body: string; media: string }[] = []
  const walk = (text: string, media: string) => {
    let i = 0
    while (i < text.length) {
      const open = text.indexOf('{', i)
      const semi = text.indexOf(';', i)
      if (semi !== -1 && (open === -1 || semi < open) && text.slice(i, semi).trim().startsWith('@')) {
        i = semi + 1
        continue
      }
      if (open === -1) break
      const head = text.slice(i, open).trim()
      let depth = 1
      let j = open + 1
      while (j < text.length && depth) depth += text[j] === '{' ? 1 : text[j] === '}' ? -1 : 0, j++
      const body = text.slice(open + 1, j - 1)
      if (head.startsWith('@media')) walk(body, head)
      else if (!head.startsWith('@keyframes') && !head.startsWith('@font-face')) out.push({ selector: head, body, media })
      i = j
    }
  }
  walk(source, '')
  return out
}
const parsed = rules(css)
const selectors = parsed.flatMap(r => r.selector.split(',').map(s => s.trim()).filter(Boolean))

describe('greDesk.css scoping (all styles under .gre-desk)', () => {
  it('parses a non-trivial number of rules', () => {
    expect(selectors.length).toBeGreaterThan(50)
  })
  it('every selector starts with .gre-desk', () => {
    const bare = selectors.filter(s => !/^\.gre-desk(?![\w-])/.test(s))
    expect(bare).toEqual([])
  })
  it('no global element, :root, html, body or * rules', () => {
    expect(selectors.filter(s => /^(:root|html|body|\*|[a-z]+)(\s|$|[.:[>])/.test(s))).toEqual([])
  })
  it('custom properties are declared on .gre-desk, not :root', () => {
    expect(css).not.toMatch(/:root\s*\{/)
  })
  it('keyframe names are prefixed so they cannot clash with the CRM', () => {
    const names = [...css.matchAll(/@keyframes\s+([\w-]+)/g)].map(m => m[1])
    expect(names.length).toBeGreaterThan(0)
    for (const name of names) expect(name.startsWith('gd-')).toBe(true)
  })
})

describe('greDesk.css port (H0.1)', () => {
  it('has no PIN pad styles', () => {
    expect(selectors.filter(s => /pin|keypad|numpad/i.test(s))).toEqual([])
  })
  it.each([['.gd-rail'], ['.gd-steps'], ['.gd-chip'], ['.gd-overlay'], ['.gd-toast']])('styles %s', cls => {
    expect(selectors.some(s => s.includes(cls))).toBe(true)
  })
  it.each([['.gd-chip'], ['.gd-tab'], ['.gd-btn'], ['.gd-lock'], ['.gd-in']])('touch target %s is at least 48px', cls => {
    const sizes = parsed
      .filter(r => !r.media && r.selector.split(',').some(s => s.trim() === `.gre-desk ${cls}`))
      .flatMap(r => [...r.body.matchAll(/(?:^|;)\s*(?:min-)?height\s*:\s*(\d+)px/g)].map(m => Number(m[1])))
    expect(sizes.length).toBeGreaterThan(0)
    expect(Math.max(...sizes)).toBeGreaterThanOrEqual(48)
  })
  it('the rail layout holds from 900px (the collapse query stops below 900px)', () => {
    const collapse = parsed.filter(r => /\.gd-app\b/.test(r.selector) && /grid-template-columns\s*:\s*1fr/.test(r.body) && r.media)
    expect(collapse.length).toBeGreaterThan(0)
    for (const r of collapse) {
      const max = Number(/max-width\s*:\s*(\d+)px/.exec(r.media)?.[1])
      expect(max).toBeLessThan(900)
    }
  })
})

describe('src/gre imports (H1.1 verify)', () => {
  const sources = readdirSync(dir).filter(f => /\.(ts|tsx)$/.test(f) && !/\.test\.ts$/.test(f))
  it.each(sources)('%s does not import useSharedDocuments, crmCollections or App', file => {
    const text = readFileSync(join(dir, file), 'utf8')
    expect(text).not.toMatch(/useSharedDocuments|crmCollections|from '\.\.\/App'/)
  })
})
