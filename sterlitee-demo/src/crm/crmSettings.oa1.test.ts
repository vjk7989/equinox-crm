import { readFileSync, existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { DEFAULT_CRM_SETTINGS, sanitizeCrmSettings } from './crmSettings'
import { DEFAULT_FIELD_DEFS } from '../../functions/src/crm/customFieldsLib'
import { DEFAULT_TRACKED_FIELDS } from '../../functions/src/crm/leadTriggersLib'

// OA1: settings defaults for fields/history, and browser-safety of the modules the SPA imports.
const withoutTags = <TDef extends { id: string }>(defs: TDef[]): TDef[] => defs.filter(def => def.id !== 'tags') // built-in tag fields: tags.oa3.test.ts
const tagFields = <TDef extends { id: string }>(defs: TDef[]): TDef[] => defs.filter(def => def.id === 'tags')

describe('crm settings: fields and history', () => {
  it('fields absent gives the 3 seeded lead fields', () => {
    for (const raw of [undefined, null, {}, { fields: null }, { fields: 'x' }]) {
      const fields = withoutTags(sanitizeCrmSettings(raw).fields)
      expect(fields).toEqual(DEFAULT_FIELD_DEFS)
      expect(fields.every(field => field.entity === 'leads')).toBe(true)
    }
  })
  it('a saved empty fields array stays empty', () => {
    expect(withoutTags(sanitizeCrmSettings({ fields: [] }).fields)).toEqual([])
  })
  it('saved fields round-trip through the sanitiser', () => {
    const once = sanitizeCrmSettings({ fields: [{ id: 'vip', entity: 'customers', label: 'VIP', type: 'checkbox', builtIn: true }] })
    expect(sanitizeCrmSettings(once).fields).toEqual(once.fields)
  })
  it('defaults are fresh copies (editing one does not leak into the next read)', () => {
    const first = sanitizeCrmSettings({})
    first.fields[0].label = 'mutated'
    first.history.trackedFields.push('mutated')
    expect(sanitizeCrmSettings({}).fields[0].label).not.toBe('mutated')
    expect(sanitizeCrmSettings({}).history.trackedFields).toEqual(DEFAULT_TRACKED_FIELDS)
    expect(DEFAULT_CRM_SETTINGS.history.trackedFields).toEqual(DEFAULT_TRACKED_FIELDS)
  })
  it('history absent gives defaults; saved empty stays empty', () => {
    expect(sanitizeCrmSettings({}).history.trackedFields).toEqual(DEFAULT_TRACKED_FIELDS)
    expect(sanitizeCrmSettings({ history: { trackedFields: [] } }).history.trackedFields).toEqual([])
  })
})

describe('browser safety', () => {
  const here = dirname(fileURLToPath(import.meta.url))
  const NODE_ONLY = /^(node:|fs$|path$|crypto$|os$|child_process$|net$|tls$|http$|https$|stream$|zlib$|firebase-admin|firebase-functions|pdf-lib)/
  const IMPORT = /(?:^|\n)\s*(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]|(?:^|\n)\s*import\s+['"]([^'"]+)['"]|(?<![:<|,]\s*)import\(\s*['"]([^'"]+)['"]\s*\)|require\(\s*['"]([^'"]+)['"]\s*\)/g

  const resolveLocal = (from: string, spec: string) => {
    const base = resolve(dirname(from), spec)
    for (const candidate of [base, `${base}.ts`, `${base}.tsx`, resolve(base, 'index.ts')]) if (existsSync(candidate) && candidate.match(/\.tsx?$/)) return candidate
    throw new Error(`cannot resolve ${spec} from ${from}`)
  }
  const walk = (entry: string) => {
    const seen = new Set<string>()
    const offenders: string[] = []
    const visit = (file: string) => {
      if (seen.has(file)) return
      seen.add(file)
      const source = readFileSync(file, 'utf8')
      for (const match of source.matchAll(IMPORT)) {
        const spec = match[1] ?? match[2] ?? match[3] ?? match[4]
        if (spec.startsWith('.')) visit(resolveLocal(file, spec))
        else if (NODE_ONLY.test(spec)) offenders.push(`${file}: ${spec}`)
      }
    }
    visit(entry)
    return { seen, offenders }
  }

  it('customFieldsLib pulls no node-only module', () => {
    expect(walk(resolve(here, '../../functions/src/crm/customFieldsLib.ts')).offenders).toEqual([])
  })
  it('leadTriggersLib pulls no node-only module', () => {
    expect(walk(resolve(here, '../../functions/src/crm/leadTriggersLib.ts')).offenders).toEqual([])
  })
  it('crmSettings (and everything it imports) pulls no node-only module', () => {
    const { seen, offenders } = walk(resolve(here, 'crmSettings.ts'))
    expect(seen.size).toBeGreaterThan(5)
    expect(offenders).toEqual([])
  })
  it('the scanner itself detects a node-only import', () => {
    expect(NODE_ONLY.test('firebase-admin/firestore')).toBe(true)
    expect([..."import { x } from 'firebase-admin/firestore'".matchAll(IMPORT)].map(match => match[1])).toEqual(['firebase-admin/firestore'])
    // dynamic import is runtime, a type-position import() is erased
    expect([..."const m = await import('fs')".matchAll(IMPORT)].map(match => match[3])).toEqual(['fs'])
    expect([..."function f(db: import('firebase-admin/firestore').Firestore) {}".matchAll(IMPORT)]).toEqual([])
  })
})
