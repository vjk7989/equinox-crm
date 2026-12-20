import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { belongsTo, changedGroups, computeHashes, computePlan, GROUP_NAMES, GROUPS, normalizeContent, planToEnv } from '../../../ci/affected.mjs'

const groupsOf = path => GROUP_NAMES.filter(group => belongsTo(path, group))

// Synthetic sterlitee-demo tree with one file per group.
const baseFiles = () => new Map([
  ['src/App.tsx', 'export const App = 1\n'],
  ['public/logo.svg', '<svg/>'],
  ['index.html', '<html></html>'],
  ['package.json', '{"name":"x"}'],
  ['functions/src/index.ts', 'export const fn = 1\n'],
  ['functions/package.json', '{"name":"f"}'],
  ['firestore.rules', 'rules_version = "2";'],
  ['firestore.indexes.json', '{"indexes":[]}'],
  ['storage.rules', 'rules_version = "2";'],
  ['tests/rules/a.test.mjs', 'test'],
  ['scripts/a.mjs', 'export {}'],
  ['firebase.json', '{}'],
])
const withChange = (path, content = 'changed') => new Map([...baseFiles(), [path, content]])
const planFor = (path, content) => computePlan(computeHashes(withChange(path, content)), computeHashes(baseFiles()))

describe('belongsTo: path → group', () => {
  it.each([
    'src/App.tsx', 'src/deep/nested/file.ts', 'public/favicon.ico', 'index.html', 'vite.config.ts', 'tsconfig.json',
    'vitest.config.mjs', 'package.json', 'package-lock.json',
  ])('%s → app only', path => {
    expect(groupsOf(path)).toEqual(['app'])
  })

  it.each(['functions/src/index.ts', 'functions/src/a/b.ts', 'functions/package.json', 'functions/package-lock.json', 'functions/tsconfig.json'])('%s → functions only', path => {
    expect(groupsOf(path)).toEqual(['functions'])
  })

  it.each([
    ['firestore.rules', 'firestoreRules'],
    ['firestore.indexes.json', 'firestoreIndexes'],
    ['storage.rules', 'storageRules'],
    ['tests/rules/firestore.rules.test.mjs', 'rulesTests'],
    ['vitest.rules.config.mjs', 'rulesTests'],
    ['scripts/regal-park-parse.mjs', 'scripts'],
    ['scripts/__tests__/ci-affected.test.mjs', 'scripts'],
  ])('%s → %s only', (path, group) => {
    expect(groupsOf(path)).toEqual([group])
  })

  it.each(['questionnaire/site/main.tsx', 'questionnaire/vite.config.ts', 'functions/src/qLib.ts'])('%s rebuilds the questionnaire site', path => {
    expect(groupsOf(path)).toContain('questionnaire')
  })

  it('questionnaire-only change → hosting:questionnaire, nothing else', () => {
    const plan = planFor('questionnaire/site/main.tsx')
    expect(plan.deploy).toEqual(['hosting:questionnaire'])
    expect(plan).toMatchObject({ buildQuestionnaire: true, buildApp: false, buildFunctions: false, openCallables: false, install: true })
  })

  it('questions.json also redeploys functions (bundled fallback)', () => {
    expect(planFor('questionnaire/questions.json').deploy).toEqual(['hosting:questionnaire', 'functions'])
  })

  it('firebase.json belongs to every group', () => {
    expect(groupsOf('firebase.json')).toEqual(GROUP_NAMES)
  })

  it.each([
    'README.md', 'functions/lib/index.js', 'functions/README.md', 'srcx/a.ts', 'src', 'tests/other.test.mjs',
    'scriptsx/a.mjs', 'firestore.rules.bak', 'sub/firebase.json', 'dist/index.html', '',
  ])('unknown or look-alike path %j → no group', path => {
    expect(groupsOf(path)).toEqual([])
  })

  it('functions/src is not swallowed by the app "src/" prefix', () => {
    expect(belongsTo('functions/src/index.ts', 'app')).toBe(false)
  })

  it('GROUP_NAMES lists every group', () => {
    expect(GROUP_NAMES).toEqual(Object.keys(GROUPS))
    expect(GROUP_NAMES).toEqual(['app', 'functions', 'questionnaire', 'progress', 'firestoreRules', 'firestoreIndexes', 'storageRules', 'rulesTests', 'scripts'])
  })
})

describe('normalizeContent / computeHashes', () => {
  it('CRLF and LF content hash the same', () => {
    const lf = new Map([['src/a.ts', 'a\nb\n'], ['firestore.rules', 'x\ny']])
    const crlf = new Map([['src/a.ts', 'a\r\nb\r\n'], ['firestore.rules', 'x\r\ny']])
    expect(computeHashes(crlf)).toEqual(computeHashes(lf))
    expect(normalizeContent('a\r\nb')).toBe('a\nb')
  })

  it('Buffer and string content hash the same', () => {
    expect(computeHashes(new Map([['src/a.ts', Buffer.from('a\r\nb')]]))).toEqual(computeHashes(new Map([['src/a.ts', 'a\nb']])))
  })

  it('insertion order does not matter', () => {
    const files = [...baseFiles()]
    expect(computeHashes(new Map([...files].reverse()))).toEqual(computeHashes(new Map(files)))
  })

  it('returns a sha256 hex per group, also for empty input', () => {
    const hashes = computeHashes(new Map())
    expect(Object.keys(hashes)).toEqual(GROUP_NAMES)
    for (const hash of Object.values(hashes)) expect(hash).toMatch(/^[0-9a-f]{64}$/)
  })

  it('content change only moves its own group hash', () => {
    const before = computeHashes(baseFiles())
    const after = computeHashes(withChange('src/App.tsx'))
    expect(GROUP_NAMES.filter(group => before[group] !== after[group])).toEqual(['app'])
  })

  it('adding, deleting or renaming a file changes the group hash', () => {
    const before = computeHashes(baseFiles()).scripts
    expect(computeHashes(withChange('scripts/new.mjs', 'x')).scripts).not.toBe(before)
    const deleted = baseFiles(); deleted.delete('scripts/a.mjs')
    expect(computeHashes(deleted).scripts).not.toBe(before)
    const renamed = baseFiles(); renamed.delete('scripts/a.mjs'); renamed.set('scripts/b.mjs', 'export {}')
    expect(computeHashes(renamed).scripts).not.toBe(before)
  })

  it('path/content boundary is unambiguous', () => {
    const one = computeHashes(new Map([['scripts/ab', 'c']])).scripts
    const two = computeHashes(new Map([['scripts/a', 'bc']])).scripts
    expect(one).not.toBe(two)
  })

  it('unknown files do not affect any hash', () => {
    expect(computeHashes(withChange('README.md', 'anything'))).toEqual(computeHashes(new Map([...baseFiles(), ['README.md', 'other']])))
  })

  it('a lone CR (old Mac line ending) is not normalised', () => {
    expect(normalizeContent('a\rb')).toBe('a\rb')
  })
})

describe('changedGroups', () => {
  const hashes = computeHashes(baseFiles())

  it('no deployed state → all groups', () => {
    expect([...changedGroups(hashes, null)]).toEqual(GROUP_NAMES)
    expect([...changedGroups(hashes, undefined)]).toEqual(GROUP_NAMES)
  })

  it('identical → none', () => {
    expect(changedGroups(hashes, { ...hashes }).size).toBe(0)
  })

  it('forceAll → all even when identical', () => {
    expect([...changedGroups(hashes, { ...hashes }, true)]).toEqual(GROUP_NAMES)
  })

  it('a group missing from older deployed state counts as changed', () => {
    const { scripts, ...older } = hashes
    expect([...changedGroups(hashes, older)]).toEqual(['scripts'])
  })

  it('empty deployed object → all groups', () => {
    expect([...changedGroups(hashes, {})]).toEqual(GROUP_NAMES)
  })
})

describe('computePlan', () => {
  it('app-only change → hosting only; no functions install, build or open-callables', () => {
    const plan = planFor('src/App.tsx')
    expect(plan.changed).toEqual(['app'])
    expect(plan.deploy).toEqual(['hosting:crm'])
    expect(plan).toMatchObject({ buildApp: true, testApp: true, install: true, installFunctions: false, buildFunctions: false, testFunctions: false, openCallables: false, testRules: false, testScripts: false, nothingToDo: false, firebaseOnly: 'hosting:crm' })
  })

  it('functions-only change → functions + open-callables, no hosting', () => {
    const plan = planFor('functions/src/index.ts')
    expect(plan.deploy).toEqual(['functions'])
    expect(plan).toMatchObject({ buildFunctions: true, installFunctions: true, testFunctions: true, openCallables: true, buildApp: false, testApp: false, install: true, firebaseOnly: 'functions' })
  })

  it.each([
    ['firestore.rules', 'firestore:rules', true],
    ['firestore.indexes.json', 'firestore:indexes', false],
    ['storage.rules', 'storage', true],
  ])('%s only → deploy only %s', (path, target, testRules) => {
    const plan = planFor(path)
    expect(plan.deploy).toEqual([target])
    expect(plan).toMatchObject({ buildApp: false, buildFunctions: false, installFunctions: false, openCallables: false, testRules, install: true })
  })

  it('rules-tests-only change → run rules tests, deploy nothing', () => {
    const plan = planFor('tests/rules/a.test.mjs')
    expect(plan.deploy).toEqual([])
    expect(plan).toMatchObject({ testRules: true, install: true, nothingToDo: false, firebaseOnly: '' })
  })

  it('scripts-only change → scripts tests, deploy nothing', () => {
    const plan = planFor('scripts/a.mjs')
    expect(plan).toMatchObject({ testScripts: true, deploy: [], buildApp: false, install: true })
    // scripts/migrate tests require functions/lib and its node_modules
    expect(plan).toMatchObject({ buildFunctions: true, installFunctions: true, openCallables: false, firebaseOnly: '' })
  })

  it('unknown-file change → nothingToDo', () => {
    const plan = computePlan(computeHashes(withChange('README.md')), computeHashes(baseFiles()))
    expect(plan).toMatchObject({ nothingToDo: true, install: false, deploy: [], changed: [], firebaseOnly: '' })
  })

  it('equal hashes → nothingToDo', () => {
    const hashes = computeHashes(baseFiles())
    expect(computePlan(hashes, { ...hashes }).nothingToDo).toBe(true)
  })

  it('CRLF-only change → nothingToDo', () => {
    const crlf = new Map([...baseFiles()].map(([path, content]) => [path, content.replace(/\n/g, '\r\n')]))
    expect(computePlan(computeHashes(crlf), computeHashes(baseFiles())).nothingToDo).toBe(true)
  })

  it('forceAll → everything, in deploy order', () => {
    const hashes = computeHashes(baseFiles())
    const plan = computePlan(hashes, { ...hashes }, { forceAll: true })
    expect(plan.deploy).toEqual(['hosting:crm', 'hosting:questionnaire', 'hosting:progress', 'firestore:rules', 'firestore:indexes', 'storage', 'functions'])
    expect(plan.firebaseOnly).toBe('hosting:crm,hosting:questionnaire,hosting:progress,firestore:rules,firestore:indexes,storage,functions')
    expect(plan).toMatchObject({ install: true, installFunctions: true, buildApp: true, buildFunctions: true, testApp: true, testFunctions: true, testScripts: true, testRules: true, openCallables: true, nothingToDo: false })
  })

  it('no deployed state behaves like forceAll', () => {
    const hashes = computeHashes(baseFiles())
    expect(computePlan(hashes, null)).toEqual(computePlan(hashes, { ...hashes }, { forceAll: true }))
  })

  it('firebase.json change → everything', () => {
    expect(planFor('firebase.json', '{"x":1}').deploy).toEqual(['hosting:crm', 'hosting:questionnaire', 'hosting:progress', 'firestore:rules', 'firestore:indexes', 'storage', 'functions'])
  })

  it('options argument is optional', () => {
    const hashes = computeHashes(baseFiles())
    expect(() => computePlan(hashes, hashes)).not.toThrow()
  })
})

describe('planToEnv', () => {
  it('emits PLAN_* 0/1 flags and the deploy list, newline-terminated', () => {
    expect(planToEnv(planFor('functions/src/index.ts'))).toBe([
      'PLAN_INSTALL=1',
      'PLAN_INSTALL_FUNCTIONS=1',
      'PLAN_BUILD_APP=0',
      'PLAN_BUILD_FUNCTIONS=1',
      'PLAN_BUILD_QUESTIONNAIRE=0',
      'PLAN_TEST_APP=0',
      'PLAN_TEST_FUNCTIONS=1',
      'PLAN_TEST_SCRIPTS=0',
      'PLAN_TEST_RULES=0',
      'PLAN_OPEN_CALLABLES=1',
      'PLAN_DEPLOY=functions',
      '',
    ].join('\n'))
  })

  it('nothing to do → all zeros and empty deploy', () => {
    const hashes = computeHashes(baseFiles())
    const env = planToEnv(computePlan(hashes, { ...hashes }))
    expect(env).toMatch(/^PLAN_DEPLOY=$/m)
    expect(env.split('\n').filter(line => /=1$/.test(line))).toEqual([])
  })

  it('every line is a shell-safe KEY=value with no spaces or quotes', () => {
    const hashes = computeHashes(baseFiles())
    const lines = planToEnv(computePlan(hashes, null)).split('\n').filter(Boolean)
    for (const line of lines) expect(line).toMatch(/^PLAN_[A-Z_]+=[a-z:,0-9]*$/)
  })

  it('every PLAN_* variable read by .github/workflows/ci.yml is emitted', () => {
    const yaml = readFileSync(new URL('../../../.github/workflows/ci.yml', import.meta.url), 'utf8')
    const used = new Set(yaml.match(/PLAN_[A-Z_]+/g))
    const hashes = computeHashes(baseFiles())
    const emitted = new Set(planToEnv(computePlan(hashes, null)).split('\n').filter(Boolean).map(line => line.split('=')[0]))
    // PLAN_CALLABLES is appended by ci/plan.mjs from functions/src (see ci-pipeline.test.mjs)
    expect([...used].filter(name => name !== 'PLAN_CALLABLES' && !emitted.has(name))).toEqual([])
    expect(readFileSync(new URL('../../../ci/plan.mjs', import.meta.url), 'utf8')).toContain('PLAN_CALLABLES=')
  })
})
