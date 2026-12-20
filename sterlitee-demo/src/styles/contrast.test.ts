import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8')
const tokens = readFileSync(new URL('./tokens.css', import.meta.url), 'utf8')
const lum = (hex: string) => { const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }
const block = (start: string) => tokens.split('\n').find(line => line.startsWith(start)) ?? ''
const pick = (line: string, name: string) => { const hex = (line.match(new RegExp(`--${name}:(#[0-9a-fA-F]{3,6})\\b`)) ?? [])[1] ?? ''; return hex.length === 4 ? '#' + [...hex.slice(1)].map(c => c + c).join('') : hex }

describe('muted text contrast (UX2-A2)', () => {
  for (const [mode, line] of [['light', block(':root{')], ['dark', block('[data-mode=dark]{')]] as const) {
    for (const surface of ['surface', 'side', 'canvas']) {
      it(`--mut on --${surface} is at least 4.5:1 in ${mode}`, () => expect(ratio(pick(line, 'mut'), pick(line, surface))).toBeGreaterThanOrEqual(4.5))
    }
  }
  for (const [mode, line] of [['light', block(':root{--good')], ['dark', block('[data-mode=dark]{--good')]] as const) {
    const base = block(mode === 'light' ? ':root{' : '[data-mode=dark]{')
    for (const tone of ['good', 'warn', 'bad', 'info', 'mute']) {
      it(`--${tone} is at least 4.5:1 on --${tone}-bg and --surface in ${mode}`, () => {
        expect(ratio(pick(line, tone), pick(line, `${tone}-bg`))).toBeGreaterThanOrEqual(4.5)
        expect(ratio(pick(line, tone), pick(base, 'surface'))).toBeGreaterThanOrEqual(4.5)
      })
    }
    for (const name of ['blue', 'purple', 'orange', 'turquoise', 'yellow', 'green', 'red', 'pink', 'gray']) {
      it(`--cat-${name} is at least 4.5:1 on its background in ${mode}`, () => expect(ratio(pick(line, `cat-${name}`), pick(line, `cat-${name}-bg`))).toBeGreaterThanOrEqual(4.5))
    }
  }
  it('has a focus ring rule and a reduced-motion rule', () => {
    expect(css).toMatch(/:focus-visible\{outline:2px solid var\(--focus\)/)
    expect(css).toContain('prefers-reduced-motion:reduce')
  })
})
