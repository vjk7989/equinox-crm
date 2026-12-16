import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const SELF = fileURLToPath(import.meta.url)
const IMPORT = /(?:from\s*|import\s*\(\s*|import\s+|require\s*\(\s*)['"][^'"]*seedTimeline(?:\.[jt]sx?)?['"]/

function sourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sourceFiles(path)
    return /\.(?:[cm]?[jt]sx?)$/.test(name) && path !== SELF ? [path] : []
  })
}

describe('seed timeline removed (A6)', () => {
  it('seedTimeline module no longer exists', () => {
    for (const extension of ['ts', 'tsx', 'js']) expect(existsSync(join(ROOT, 'src', 'crm', `seedTimeline.${extension}`))).toBe(false)
  })

  it('no source file imports seedTimeline', () => {
    const files = [...sourceFiles(join(ROOT, 'src')), ...sourceFiles(join(ROOT, 'scripts'))]
    expect(files.length).toBeGreaterThan(0)
    const offenders = files.filter(path => IMPORT.test(readFileSync(path, 'utf8'))).map(path => relative(ROOT, path))
    expect(offenders).toEqual([])
  })
})
