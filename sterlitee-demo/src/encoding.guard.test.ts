import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

// Source files must be valid UTF-8: a stray Windows-1252 byte (e.g. 0x97 for an em dash)
// reaches customers as a broken character in letters and error messages.
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'lib' || name.startsWith('zz-')) continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (/\.(ts|tsx|css|rules)$/.test(name)) out.push(p)
  }
  return out
}

describe('source encoding', () => {
  it('every source file is valid UTF-8', () => {
    const dec = new TextDecoder('utf-8', { fatal: true })
    const bad = [...walk('src'), ...walk('functions/src')].filter(p => {
      try { dec.decode(readFileSync(p)); return false } catch { return true }
    })
    expect(bad).toEqual([])
  })
})
