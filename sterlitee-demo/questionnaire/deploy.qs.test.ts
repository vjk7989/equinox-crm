import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
// @ts-expect-error plain ESM module without types
import { computeHashes, computePlan } from '../../ci/affected.mjs'
// @ts-expect-error plain ESM module without types
import { publicFunctionNames } from '../../ci/callables.mjs'

const read = (relative: string) => readFileSync(new URL(relative, import.meta.url), 'utf8')
type Site = { target: string; public: string; ignore: string[]; rewrites: unknown[]; headers?: unknown[] }
const firebase = JSON.parse(read('../firebase.json')) as { hosting: Site[] }
const firebaserc = JSON.parse(read('../.firebaserc')) as { projects: { default: string }; targets: Record<string, { hosting: Record<string, string[]> }> }
const ci = read('../../.github/workflows/ci.yml')

const PREVIOUS_CRM_HOSTING = {
  public: 'dist',
  ignore: ['firebase.json', '**/.*', '**/node_modules/**'],
  // A missing chunk answers 404 instead of the app page.
  rewrites: [{ source: '/assets/**', destination: '/__missing_asset__' }, { source: '**', destination: '/index.html' }],
  headers: [
    { source: '**', headers: [{ key: 'Cross-Origin-Opener-Policy', value: 'same-origin-allow-popups' }] },
    { source: '**', headers: [{ key: 'Cache-Control', value: 'no-cache' }] },
    { source: '/assets/**', headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }] },
  ],
}
const Q_ENDPOINTS = ['qconfig', 'qload', 'qsave', 'quploadurl', 'qsubmit']

describe('hosting', () => {
  it('the crm site is byte-for-byte the previous single-site config plus its target', () => {
    const { target, ...rest } = firebase.hosting.find(site => site.target === 'crm')!
    expect(target).toBe('crm')
    expect(rest).toEqual(PREVIOUS_CRM_HOSTING)
  })
  it('the questionnaire site serves the vite outDir of the questionnaire config', () => {
    const site = firebase.hosting.find(site => site.target === 'questionnaire')!
    expect(read('./vite.config.ts')).toMatch(/outDir:\s*'dist'/)
    expect(site.public).toBe('questionnaire/dist')
    expect(site.public).not.toBe('dist')
  })
  it('every hosting target is mapped in .firebaserc for the default project, crm to the existing site', () => {
    const mapped = firebaserc.targets[firebaserc.projects.default].hosting
    for (const site of firebase.hosting) expect(mapped[site.target], site.target).toHaveLength(1)
    expect(mapped.crm).toEqual(['regal-park-crm'])
    expect(mapped.questionnaire[0]).not.toBe('regal-park-crm')
  })
})

describe('open callables', () => {
  const list: string[] = publicFunctionNames(fileURLToPath(new URL('../functions/src', import.meta.url)))
  it('opens the list derived from index.ts, which includes the five q* endpoints once each', () => {
    expect(ci).toContain('for s in $PLAN_CALLABLES;')
    expect(list.filter(name => Q_ENDPOINTS.includes(name)).sort()).toEqual([...Q_ENDPOINTS].sort())
    expect(new Set(list).size).toBe(list.length)
  })
  it('each q* service name is the lower-cased name of an exported function', () => {
    const exported = (read('../functions/src/index.ts').match(/export \{([^}]*)\} from '\.\/questionnaire'/) ?? [])[1]?.split(',').map(name => name.trim().toLowerCase()) ?? []
    expect(exported.sort()).toEqual([...Q_ENDPOINTS].sort())
  })
  it('the build-questionnaire job is gated on its plan flag', () => {
    expect(ci).toMatch(/build-questionnaire:[\s\S]*?if:[^\n]*buildQuestionnaire[\s\S]*?run: npm run q:build/)
  })
})

describe('affected plan for questionnaire paths', () => {
  const base = () => new Map<string, string>([
    ['firebase.json', '{}'], ['src/App.tsx', 'a'], ['functions/src/index.ts', 'f'], ['functions/src/qLib.ts', 'l'],
    ['questionnaire/site/App.tsx', 'q'], ['questionnaire/questions.json', '{}'], ['scripts/questionnaire/make-pdf.mjs', 's'],
  ])
  const planFor = (path: string) => computePlan(computeHashes(new Map([...base(), [path, 'changed']])), computeHashes(base()))
  it('a site-only change deploys only hosting:questionnaire', () => {
    const plan = planFor('questionnaire/site/App.tsx')
    expect(plan.deploy).toEqual(['hosting:questionnaire'])
    expect(plan.buildQuestionnaire).toBe(true)
    expect(plan.buildFunctions).toBe(false)
    expect(plan.openCallables).toBe(false)
  })
  it('qLib and the question bank rebuild both the functions and the site', () => {
    for (const path of ['functions/src/qLib.ts', 'questionnaire/questions.json']) {
      const plan = planFor(path)
      expect(plan.deploy, path).toEqual(expect.arrayContaining(['hosting:questionnaire', 'functions']))
      expect(plan.deploy, path).not.toContain('hosting:crm')
    }
  })
  it('the PDF script does not redeploy the site', () => {
    expect(planFor('scripts/questionnaire/make-pdf.mjs').deploy).toEqual([])
  })
  it('a site-only change runs the site unit tests', () => {
    const plan = planFor('questionnaire/site/helpers.ts')
    expect(plan.testApp).toBe(true)
  })
})

describe('copy-bank.cjs', () => {
  const script = fileURLToPath(new URL('../functions/copy-bank.cjs', import.meta.url))
  const run = (withReal: boolean) => {
    const root = mkdtempSync(join(tmpdir(), 'qbank-'))
    try {
      mkdirSync(join(root, 'functions', 'lib'), { recursive: true })
      mkdirSync(join(root, 'questionnaire'))
      writeFileSync(join(root, 'questionnaire', 'sample.json'), '{"title":"sample"}')
      if (withReal) writeFileSync(join(root, 'questionnaire', 'questions.json'), '{"title":"real"}')
      execFileSync(process.execPath, [script], { cwd: join(root, 'functions'), stdio: 'pipe' })
      return JSON.parse(readFileSync(join(root, 'functions', 'lib', 'questions.json'), 'utf8')).title
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
  it('bundles questions.json when present', () => { expect(run(true)).toBe('real') })
  it('falls back to sample.json when questions.json is absent', () => { expect(run(false)).toBe('sample') })
})
