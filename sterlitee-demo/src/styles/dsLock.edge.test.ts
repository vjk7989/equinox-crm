// Edge tests for the design-system lock-down: baseline locked to the tree, renamed local handlers, token-only colours,
// EmptyState swaps, and DESIGN-SYSTEM.md naming only components that exist.
// The guard's rules are not exported, so they are lifted from its source (same approach as ds0.edge.test.ts).
import { execSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { transformSync } from 'esbuild'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AppearanceSettings } from '../pages/Appearance'
import { contrastRatio, DEFAULT_APPEARANCE, type AppearanceDoc } from '../theme'
import { EmptyState } from '../ui/EmptyState'

const SRC = fileURLToPath(new URL('..', import.meta.url))
const APP = join(SRC, '..')
const lf = (text: string) => text.replace(/\r\n/g, '\n')
const read = (file: string) => lf(readFileSync(join(SRC, file), 'utf8'))
// Pinned to the commit before the change; a shallow clone (CI) lacks it, so those tests skip.
const BASE = 'fe58f141'
const available = (() => { try { execSync(`git cat-file -e ${BASE}`, { cwd: APP, stdio: "ignore" }); execSync(`git cat-file -e f0b71ac9`, { cwd: APP, stdio: "ignore" }); return true } catch { return false } })()
// The design-system commit itself. The whole-file diff checks compare it with BASE, so later fixes to these pages don't trip them.
const LOCK = 'f0b71ac9'
const atLock = (file: string) => lf(execSync(`git show ${LOCK}:./${file}`, { cwd: APP, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }))
const atHead = (file: string) => lf(execSync(`git show ${BASE}:./${file}`, { cwd: APP, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }))

// ---------- guard lifted from designSystem.guard.test.ts ----------
type GuardRule = { id: string; kind: 'css' | 'tsx' | 'code' | 'all'; count: (text: string, file: string) => number }
const GUARD = read('styles/designSystem.guard.test.ts')
const lift = (start: string, end: string) => { const from = GUARD.indexOf(start); const to = GUARD.indexOf(end, from); if (from < 0 || to < 0) throw new Error(`guard source changed: ${start}`); return GUARD.slice(from, to) }
const guardCode = [lift('const HEX', '\n'), lift('const ALLOWED_WIDTHS', '\n'), lift('const matches', '\n'), lift('const withoutKioskTokens', 'const counts')].join('\n')
const { RULES, inScope } = new Function(`${transformSync(guardCode, { loader: 'ts' }).code}\nreturn { RULES, inScope }`)() as { RULES: GuardRule[]; inScope: (rule: GuardRule, name: string) => boolean }
const rule = (prefix: string) => RULES.find(candidate => candidate.id.startsWith(prefix))!
const count = (prefix: string, text: string, file = 'pages/Probe.tsx') => rule(prefix).count(text, file)
const overExpression = (GUARD.match(/const over = (Object\.entries\(counts\[rule\.id\]\)\.filter\(.*)$/m) ?? [])[1]
const over = new Function('counts', 'rule', 'allowed', `return ${overExpression}`) as (counts: Record<string, Record<string, number>>, rule: { id: string }, allowed: Record<string, number>) => [string, number][]
const overFor = (id: string, current: Record<string, number>, allowed: Record<string, number>) => over({ [id]: current }, { id }, allowed)

const walk = (dir: string): string[] => readdirSync(dir).flatMap(name => {
  const path = join(dir, name)
  return statSync(path).isDirectory() ? (name === 'node_modules' ? [] : walk(path)) : [path]
})
const treeCounts = () => {
  const files = walk(SRC).map(file => ({ file, name: relative(SRC, file).split('\\').join('/') })).filter(({ name }) => !/\.test\.tsx?$/.test(name))
  const result: Record<string, Record<string, number>> = {}
  for (const item of RULES) {
    result[item.id] = {}
    for (const { file, name } of files) {
      if (!inScope(item, name)) continue
      const found = item.count(readFileSync(file, 'utf8'), name)
      if (found > 0) result[item.id][name] = found
    }
  }
  return result
}
const BASELINE: Record<string, Record<string, number>> = JSON.parse(read('styles/ds-baseline.json'))
const HEAD_BASELINE: Record<string, Record<string, number>> = available ? JSON.parse(atHead('src/styles/ds-baseline.json')) : {}

describe('AC1 guard catches every kind of new exception', () => {
  it('lifted all eight rules', () => expect(RULES.map(item => item.id[0]).join('')).toBe('abcdefgh'))
  it('raw colour in tsx: a hex literal counts, a token does not', () => {
    expect(count('b', "const c = '#ddd'")).toBe(1)
    expect(count('b', "border: '1px solid var(--line)'")).toBe(0)
  })
  it('raw colour in tsx: the old Meta fallback var(--line, #ddd) counts', () => expect(count('b', "style={{ borderTop: '1px solid var(--line, #ddd)' }}", 'pages/Meta.tsx')).toBe(1))
  it('native dialog: bare confirm( and window.confirm( are flagged', () => {
    expect(count('c', "if (confirm('Delete?')) go()")).toBe(1)
    expect(count('c', "if (window.confirm('Delete?')) go()")).toBe(1)
    expect(count('c', "globalThis['confirm']('x')")).toBe(1)
    expect(count('c', "alert('x'); prompt('y')")).toBe(2)
  })
  it('native dialog: the renamed locals decide( and applyPending( are not flagged', () => {
    expect(count('c', "const decide = (decision: 'approve' | 'reduce' | 'reject') => {}\nonConfirm={() => decide(asking)}", 'pages/Approvals.tsx')).toBe(0)
    expect(count('c', 'const applyPending = async () => {}\nonConfirm={() => void applyPending()}', 'pages/MetaCampaigns.tsx')).toBe(0)
  })
  it('native dialog: a parameter named confirm (run: (confirm: boolean)) is not a call', () => expect(count('c', 'run: (confirm: boolean) => Promise<unknown>')).toBe(0))
  it.skipIf(!available)('native dialog: HEAD Approvals/MetaCampaigns each had one false positive from the shadowing local confirm()', () => {
    expect(count('c', atHead('src/pages/Approvals.tsx'), 'pages/Approvals.tsx')).toBe(1)
    expect(count('c', atHead('src/pages/MetaCampaigns.tsx'), 'pages/MetaCampaigns.tsx')).toBe(1)
  })
  it('native dialog: the current Approvals/MetaCampaigns count zero, and one injected window.confirm( or confirm( counts one', () => {
    for (const file of ['pages/Approvals.tsx', 'pages/MetaCampaigns.tsx']) {
      const text = read(file)
      expect(count('c', text, file), file).toBe(0)
      expect(count('c', `${text}\nif (window.confirm('Sure?')) void 0`, file), file).toBe(1)
      expect(count('c', `${text}\nif (confirm('Sure?')) void 0`, file), file).toBe(1)
    }
  })
  // BUG: optional chaining and a space before the paren are real native calls the regex misses
  // (designSystem.guard.test.ts:44, lookbehind excludes '.', prefix only allows `window.` / `globalThis.`).
  it('native dialog: window?.confirm( is flagged', () => expect(count('c', "if (window?.confirm('Sure?')) go()")).toBe(1))
  it('native dialog: confirm (\'x\') with a space is flagged', () => expect(count('c', "if (confirm ('Sure?')) go()")).toBe(1))
  it('hand-built overlay: className="ov" counts outside ui/, not inside', () => {
    expect(count('d', '<div className="ov" onClick={close}>')).toBe(1)
    expect(count('d', '<div className="ov" onClick={close}>', 'ui/Dialog.tsx')).toBe(0)
  })
  it('breakpoint: both sides of each token width', () => {
    const at = (query: string) => count('e', `@media (${query}){.x{color:red}}`, 'pages.css')
    expect([at('max-width:600px'), at('min-width:601px'), at('max-width:1100px'), at('min-width:1101px')]).toEqual([0, 0, 0, 0])
    expect([at('max-width:599px'), at('min-width:602px'), at('max-width:1099px'), at('min-width:1102px')]).toEqual([1, 1, 1, 1])
    expect(at('max-width:37.5em')).toBe(0)
    expect(at('max-width:899px')).toBe(1)
  })
  it('breakpoint: matchMedia in code counts too', () => expect(count('e', "matchMedia('(max-width: 640px)')")).toBe(1))
  it('px font size: 14px counts, rem and tokens do not', () => {
    expect(count('g', '.x{font-size:14px}', 'pages.css')).toBe(1)
    expect(count('g', '.x{font-size:.875rem}.y{font-size:var(--fs-sm)}', 'pages.css')).toBe(0)
  })
  it('inline style: style={{ counts, a style variable does not', () => {
    expect(count('h', '<i style={{ height: 4 }} />')).toBe(1)
    expect(count('h', '<i style={vars} />')).toBe(0)
  })
  it('empty input counts zero for every rule', () => { for (const item of RULES) expect(item.count('', 'pages/Probe.tsx'), item.id).toBe(0) })
  it('ratchet: a new file outside the baseline fails; equal passes; one over fails', () => {
    expect(overFor('c-native-dialog', { 'pages/Approvals.tsx': 1 }, BASELINE['c-native-dialog'] ?? {})).toHaveLength(1)
    expect(overFor('b-raw-colour-tsx', { 'pages/Appearance.tsx': 1 }, BASELINE['b-raw-colour-tsx'])).toHaveLength(0)
    expect(overFor('b-raw-colour-tsx', { 'pages/Appearance.tsx': 2 }, BASELINE['b-raw-colour-tsx'])).toHaveLength(1)
    expect(overFor('b-raw-colour-tsx', { 'pages/Meta.tsx': 1 }, BASELINE['b-raw-colour-tsx'])).toHaveLength(1)
  })
})

describe('AC2 baseline is locked to the tree and only shrinks', () => {
  it('lists every rule id, and nothing else', () => expect(Object.keys(BASELINE).sort()).toEqual(RULES.map(item => item.id).sort()))
  it('has no zero or negative entries (a file reaching zero drops out)', () => {
    for (const [id, entries] of Object.entries(BASELINE)) for (const [file, value] of Object.entries(entries)) expect(value, `${id} ${file}`).toBeGreaterThan(0)
  })
  it('matches the current tree exactly', () => expect(treeCounts()).toEqual(BASELINE))
  it.skipIf(!available)('never raises a count or adds a file compared with HEAD', () => {
    for (const [id, entries] of Object.entries(BASELINE)) for (const [file, value] of Object.entries(entries)) expect(value, `${id} ${file}`).toBeLessThanOrEqual(HEAD_BASELINE[id]?.[file] ?? 0)
  })
  it.skipIf(!available)('dropped the four cleared entries: Meta colour, Approvals and MetaCampaigns dialogs; Appearance went 2 -> 1', () => {
    expect(BASELINE['b-raw-colour-tsx']).toEqual({ 'pages/Appearance.tsx': 1 })
    expect(BASELINE['c-native-dialog']).toEqual({})
    expect(HEAD_BASELINE['b-raw-colour-tsx']['pages/Appearance.tsx']).toBe(2)
  })
})

describe('AC3 behaviour unchanged', () => {
  it.skipIf(!available)('Approvals: the only change is confirm -> decide (handler body and wiring identical)', () => {
    const expected = atHead('src/pages/Approvals.tsx').replace('const confirm = (decision', 'const decide = (decision').replace('onConfirm={() => confirm(asking)}', 'onConfirm={() => decide(asking)}')
    expect(atLock('src/pages/Approvals.tsx')).toBe(expected)
  })
  it('Approvals: no leftover call to an unbound confirm( (would now hit window.confirm)', () => expect(read('pages/Approvals.tsx')).not.toMatch(/(?<![\w$.])confirm\(/))
  it.skipIf(!available)('MetaCampaigns: the only change is confirm -> applyPending (handler body and wiring identical)', () => {
    const expected = atHead('src/pages/MetaCampaigns.tsx').replace('const confirm = async () =>', 'const applyPending = async () =>').replace('onConfirm={() => void confirm()}', 'onConfirm={() => void applyPending()}')
    expect(atLock('src/pages/MetaCampaigns.tsx')).toBe(expected)
  })
  it('MetaCampaigns: no leftover call to an unbound confirm(', () => expect(read('pages/MetaCampaigns.tsx')).not.toMatch(/(?<![\w$.])confirm\(/))

  const renderAppearance = (primary: string) => renderToStaticMarkup(createElement(AppearanceSettings, { appearance: { ...DEFAULT_APPEARANCE, presetId: 'custom', primary } as AppearanceDoc, onChange: () => {}, mode: 'light', onModeChange: () => {} }))
  const LOW = 'This primary colour is light, so buttons will use dark text to stay readable.'
  it('Appearance: contrast boundary greys sit either side of 3:1 (precondition)', () => {
    expect(contrastRatio('#949494', '#FFFFFF')).toBeGreaterThanOrEqual(3)
    expect(contrastRatio('#959595', '#FFFFFF')).toBeLessThan(3)
  })
  it('Appearance: shows the low-contrast sample note just under 3:1 and not at or above it', () => {
    expect(renderAppearance('#959595')).toContain(LOW)
    expect(renderAppearance('#949494')).not.toContain(LOW)
    expect(renderAppearance('#FFFFFF')).toContain(LOW)
    expect(renderAppearance('#181545')).not.toContain(LOW)
  })
  it('Appearance: the preview sample still renders with the draft colours', () => {
    const html = renderAppearance('#181545')
    expect(html).toContain('aria-label="Preview"')
    expect(html).toContain('New lead')
  })
  it('Appearance: an invalid hex still shows the format error', () => expect(renderAppearance('#12')).toContain('Use a 6-digit hex colour'))
  it('Appearance: the white comparison stays a raw value (the one documented exception)', () => expect(read('pages/Appearance.tsx')).toContain("contrastRatio(draft.primary, '#FFFFFF') < 3"))
  it.skipIf(!available)('Appearance: apart from the error copy and a comment, nothing else changed', () => {
    const current = read('pages/Appearance.tsx').replace(/\n\s*\/\/ White is the colour[^\n]*/, '').replace('Use a 6-digit hex colour (a # followed by six characters 0-9 or A-F)', 'Use a 6-digit hex colour like #181545')
    expect(current).toBe(atHead('src/pages/Appearance.tsx'))
  })

  it('Meta: no #ddd fallback; the border uses var(--line) only', () => {
    const meta = read('pages/Meta.tsx')
    expect(meta).not.toMatch(/#ddd\b/i)
    expect(read('styles/crm-core.css')).toContain('.meta-form{border-top:1px solid var(--line)')
    expect(count('b', meta, 'pages/Meta.tsx')).toBe(0)
  })
  it('Meta: --line is defined for light and dark modes in tokens.css, and tokens.css is loaded at start-up', () => {
    const tokens = read('styles/tokens.css')
    expect(tokens).toMatch(/:root\{[^}]*--line:#[0-9a-fA-F]{3,6}/)
    expect(tokens).toMatch(/\[data-mode=dark\]\{[^}]*--line:#[0-9a-fA-F]{3,6}/)
    expect(read('main.tsx')).toContain("import './styles/tokens.css'")
  })
  it.skipIf(!available)('Meta: the only change is dropping the #ddd fallback', () => expect(atLock('src/pages/Meta.tsx')).toBe(atHead('src/pages/Meta.tsx').replace('var(--line, #ddd)', 'var(--line)')))

  const EMPTY_DIV = /<div className="empty">([^<{]*)<\/div>/g
  const EMPTY_STATE = /<EmptyState message="([^"]*)" \/>/g
  const PAGES = ['pages/Homes.tsx', 'pages/SignInActivity.tsx', 'pages/Tasks.tsx', 'pages/Templates.tsx']
  it.skipIf(!available).each(PAGES)('%s: every old div.empty message is now an EmptyState message, word for word', file => {
    const before = [...atHead(`src/${file}`).matchAll(EMPTY_DIV)].map(found => found[1])
    const now = [...read(file).matchAll(EMPTY_STATE)].map(found => found[1])
    expect(before.length).toBeGreaterThan(0)
    expect(now).toEqual(before)
    expect(read(file)).not.toContain('className="empty"')
  })
  it.skipIf(!available).each(PAGES)('%s: apart from the swap and one import, the file is unchanged', file => {
    const current = atLock(`src/${file}`).replace("import { EmptyState } from '../ui/EmptyState'\n", '').replace(EMPTY_STATE, '<div className="empty">$1</div>')
    expect(current).toBe(atHead(`src/${file}`))
    expect(atLock(`src/${file}`).match(/import \{ EmptyState \} from '\.\.\/ui\/EmptyState'/g)).toHaveLength(1)
  })
  it('EmptyState renders the message text in .empty with role=status', () => {
    for (const message of ['Nothing overdue.', 'No activity recorded yet.', 'Nothing here.', 'No automatic sends yet.', 'No templates yet.']) {
      expect(renderToStaticMarkup(createElement(EmptyState, { message }))).toBe(`<div class="empty" role="status"><p>${message}</p></div>`)
    }
  })
  it('EmptyState with an empty message still renders the container (no crash)', () => expect(renderToStaticMarkup(createElement(EmptyState, { message: '' }))).toBe('<div class="empty" role="status"><p></p></div>'))
})

describe('AC4 DESIGN-SYSTEM.md documents the lock and real components', () => {
  const DOC = lf(readFileSync(join(APP, 'DESIGN-SYSTEM.md'), 'utf8'))
  const section3 = DOC.slice(DOC.indexOf('## 3. Components'), DOC.indexOf('## 4.'))
  const componentLines = section3.split('\n').filter(line => /^\*\*[A-Z]/.test(line))
  const named = componentLines.flatMap(line => [...line.matchAll(/\*\*([A-Z][A-Za-z]+)\*\*/g)].map(found => ({ name: found[1], line })))
  const uiFiles = readdirSync(join(SRC, 'ui')).filter(name => /\.tsx$/.test(name) && !/\.test\./.test(name))
  const exportsIn = (file: string) => existsSync(join(SRC, file)) ? read(file) : ''
  const exported = (name: string, file: string) => new RegExp(`export (?:function|const) ${name}\\b|export \\{[^}]*\\b${name}\\b`).test(exportsIn(file))
  const citedPaths = (line: string) => [...line.matchAll(/`([\w./]+\.tsx?)(?::(\d+))?`/g)].map(found => ({ path: found[1], line: found[2] ? Number(found[2]) : null }))

  it('documents the locked baseline and how to shrink it', () => {
    expect(DOC).toContain('src/styles/ds-baseline.json')
    expect(DOC).toMatch(/is locked/)
    expect(DOC).toMatch(/A new exception fails the test/)
    expect(DOC).toMatch(/Never raise a number or add a file to the baseline/)
    expect(DOC).toContain('DS_BASELINE=write')
  })
  it('names at least the core components', () => expect(named.map(item => item.name)).toEqual(expect.arrayContaining(['Button', 'Dialog', 'ConfirmDialog', 'EmptyState', 'LoadError', 'Tabs'])))
  it('every component the doc names exists: exported from src/ui/ or from the file the doc cites', () => {
    const missing = named.filter(({ name, line }) => {
      if (/exists as/.test(line)) return !citedPaths(line).every(cited => existsSync(join(SRC, cited.path)))
      return !uiFiles.some(file => exported(name, `ui/${file}`)) && !citedPaths(line).some(cited => exported(name, cited.path))
    }).map(item => item.name)
    expect(missing).toEqual([])
  })
  it('every component the rules section names (backticked) is exported from src/ui/', () => {
    const rules = DOC.slice(DOC.indexOf('## 1.'), DOC.indexOf('## 2.'))
    const names = [...new Set([...rules.matchAll(/`([A-Z][A-Za-z]+)`/g)].map(found => found[1]))]
    expect(names.length).toBeGreaterThan(0)
    expect(names.filter(name => !uiFiles.some(file => exported(name, `ui/${file}`)))).toEqual([])
  })
  it('every component exported from src/ui/*.tsx is documented', () => {
    const components = uiFiles.flatMap(file => [...read(`ui/${file}`).matchAll(/export function ([A-Z]\w*)/g)].map(found => found[1]))
    expect(components.filter(name => !named.some(item => item.name === name))).toEqual([])
  })
  // BUG: Chip cites `ui.tsx:6` and TopBar `ui.tsx:24`; both moved to ui/Chip.tsx and ui/TopBar.tsx
  // (ui.tsx is now 20 lines of re-exports). DESIGN-SYSTEM.md:147 and :151.
  it('every file:line the component section cites points at a line naming that component', () => {
    const stale = named.flatMap(({ name, line }) => citedPaths(line).filter(cited => cited.line !== null).filter(cited => !(exportsIn(cited.path).split('\n')[cited.line! - 1] ?? '').includes(name)).map(cited => `${name} -> ${cited.path}:${cited.line}`))
    expect(stale).toEqual([])
  })
  // BUG: the lock text gives a reason for every remaining exception but names only the kiosk and crm-settings
  // breakpoints; inventory.css and styles/mobile-admin.css also stay in e-breakpoint. DESIGN-SYSTEM.md:19.
  it('every remaining non-ratchet exception (rules a-f) has its file named in the doc', () => {
    const lock = DOC.split('\n').find(line => line.includes('ds-baseline.json') && /is locked/.test(line)) ?? ''
    const reasonsFor = (file: string) => {
      const base = file.split('/').pop()!.replace(/\.(css|tsx?)$/, '')
      return lock.includes(base) || (file === 'gre/greDesk.css' && /kiosk/.test(lock))
    }
    const undocumented = RULES.filter(item => /^[a-f]-/.test(item.id)).flatMap(item => Object.keys(BASELINE[item.id] ?? {}).filter(file => !reasonsFor(file)).map(file => `${item.id} ${file}`))
    expect(undocumented).toEqual([])
  })
})
