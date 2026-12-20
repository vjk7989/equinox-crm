import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

// Counts rule breaks per file and fails when a count rises above styles/ds-baseline.json (DESIGN-SYSTEM.md section 1).
type Rule = { id: string; what: string; spec: string; kind: 'css' | 'tsx' | 'code' | 'all'; count: (text: string, file: string) => number }

const SRC = join(__dirname, '..')
const BASELINE = join(__dirname, 'ds-baseline.json')
const HEX = /#[0-9a-fA-F]{3,8}\b/g
const ALLOWED_WIDTHS = new Set([600, 601, 1100, 1101])

const walk = (dir: string): string[] => readdirSync(dir).flatMap(name => {
  const path = join(dir, name)
  return statSync(path).isDirectory() ? (name === 'node_modules' ? [] : walk(path)) : [path]
})
const rel = (file: string) => relative(SRC, file).split('\\').join('/')
const files = walk(SRC).map(file => ({ file, name: rel(file) })).filter(({ name }) => !/\.test\.tsx?$/.test(name))
const matches = (text: string, pattern: RegExp) => (text.match(pattern) ?? []).length

// The kiosk token block is the first `.gre-desk{…}` rule of greDesk.css.
const withoutKioskTokens = (text: string, name: string) => name === 'gre/greDesk.css' ? text.replace(/\.gre-desk\{[^}]*\}/, '') : text

// Whole `<button …>` opening tags, tracking braces so `=>` inside handlers does not end the tag.
const buttonTags = (text: string) => {
  const tags: string[] = []
  for (let at = text.indexOf('<button'); at >= 0; at = text.indexOf('<button', at + 1)) {
    let depth = 0
    let end = at
    for (; end < text.length; end++) {
      const char = text[end]
      if (char === '{') depth++
      else if (char === '}') depth--
      else if (char === '>' && depth <= 0 && text[end - 1] !== '=') break
    }
    tags.push(text.slice(at, end + 1))
  }
  return tags
}

const RULES: Rule[] = [
  { id: 'a-raw-colour-css', what: 'hex or rgb() colour in CSS outside tokens.css', spec: 'section 1, rule 1', kind: 'css', count: (text, file) => file === 'styles/tokens.css' ? 0 : matches(withoutKioskTokens(text, file), HEX) + matches(withoutKioskTokens(text, file), /(?:rgba?|hsla?)\(/g) },
  { id: 'b-raw-colour-tsx', what: 'hex colour in TSX or TS (theme.ts and siteMapSvg.ts are exempt)', spec: 'section 1, rule 1', kind: 'code', count: (text, file) => file === 'theme.ts' || file === 'pages/siteMapSvg.ts' ? 0 : matches(text, HEX) },
  { id: 'c-native-dialog', what: 'native confirm(), prompt() or alert() outside src/ui/', spec: 'section 1, rule 3', kind: 'code', count: (text, file) => file.startsWith('ui/') ? 0 : matches(text, /(?<![A-Za-z0-9_$.])(?:(?:window|globalThis)(?:\??\.|\[['"]))?(?:confirm|prompt|alert)(?:['"]\])?\s*\(/g) },
  { id: 'd-hand-built-overlay', what: 'className="ov…" outside src/ui/', spec: 'section 1, rule 3', kind: 'code', count: (text, file) => file.startsWith('ui/') ? 0 : matches(text, /className="ov/g) },
  { id: 'e-breakpoint', what: 'media-query width other than 600, 601, 1100, 1101 (CSS @media and matchMedia in code)', spec: 'section 2.6 and section 1, rule 5', kind: 'all', count: text => [...(text.match(/@media[^{]*/g) ?? []), ...(text.match(/matchMedia\(\s*['"`][^'"`]*/g) ?? [])].flatMap(query => [...query.matchAll(/(?:min|max)-width:\s*(\d+(?:\.\d+)?)(px|em|rem)/g)]).filter(found => !ALLOWED_WIDTHS.has(Number(found[1]) * (found[2] === 'px' ? 1 : 16))).length },
  { id: 'f-icon-button-label', what: '<button className="ico…"> without an accessible name (aria-label, aria-labelledby or title)', spec: 'section 5', kind: 'tsx', count: text => buttonTags(text).filter(tag => /className=\{?["'`][^"'`]*\bico\b/.test(tag) && !/\b(?:aria-label|aria-labelledby|title)=/.test(tag)).length },
  { id: 'g-font-size-px', what: 'font-size in px in CSS (use --fs-*); ratchet', spec: 'section 2.4 and section 1, rule 6', kind: 'css', count: (text, file) => file === 'styles/tokens.css' ? 0 : matches(text, /font-size:\s*\d+(?:\.\d+)?px/g) },
  { id: 'h-inline-style', what: 'style={{ in TSX; ratchet', spec: 'section 1, rule 4', kind: 'tsx', count: text => matches(text, /style=\{\{/g) },
]

const inScope = (rule: Rule, name: string) => rule.kind === 'all' ? /\.(css|tsx?)$/.test(name) : rule.kind === 'css' ? name.endsWith('.css') : rule.kind === 'tsx' ? name.endsWith('.tsx') : /\.tsx?$/.test(name)
const counts: Record<string, Record<string, number>> = {}
for (const rule of RULES) {
  counts[rule.id] = {}
  for (const { file, name } of files) {
    if (!inScope(rule, name)) continue
    const count = rule.count(readFileSync(file, 'utf8'), name)
    if (count > 0) counts[rule.id][name] = count
  }
}

if (process.env.DS_BASELINE === 'write') writeFileSync(BASELINE, JSON.stringify(counts, null, 2) + '\n')
const baseline: Record<string, Record<string, number>> = JSON.parse(readFileSync(BASELINE, 'utf8'))

describe('design system guard', () => {
  for (const rule of RULES) {
    it(`${rule.id}: ${rule.what}`, () => {
      const allowed = baseline[rule.id] ?? {}
      const over = Object.entries(counts[rule.id]).filter(([name, count]) => count > (allowed[name] ?? 0))
        .map(([name, count]) => `${name}: ${count} (allowed ${allowed[name] ?? 0}) breaks "${rule.what}", DESIGN-SYSTEM.md ${rule.spec}`)
      expect(over, over.join('\n')).toEqual([])
    })
  }
})
