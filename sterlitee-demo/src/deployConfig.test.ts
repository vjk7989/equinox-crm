import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
// @ts-expect-error plain ESM module without types
import { publicFunctionNames } from '../../ci/callables.mjs'

const APP = fileURLToPath(new URL('..', import.meta.url))
const REPO = join(APP, '..')
const read = (path: string) => readFileSync(path, 'utf8')
type HostingSite = { target: string; public: string; rewrites: unknown[]; headers?: { source: string; headers: { key: string; value: string }[] }[] }
type FirebaseConfig = { hosting: HostingSite[]; firestore: { rules: string; indexes: string }; storage: { rules: string }; emulators: { firestore: { port: number }; singleProjectMode: boolean } }
const json = <TData,>(path: string) => JSON.parse(read(path)) as TData

// Lower-cased names of functions exported from functions/src/index.ts, directly or re-exported from a sibling module.
const exportedFunctions = (): string[] => publicFunctionNames(join(APP, 'functions', 'src'))

describe('firebase.json (C1)', () => {
  const config = json<FirebaseConfig>(join(APP, 'firebase.json'))
  const crm = config.hosting.find(site => site.target === 'crm')!
  const questionnaire = config.hosting.find(site => site.target === 'questionnaire')!

  it('hosting has exactly the crm, progress (read-only client status site) and questionnaire targets', () => {
    expect(config.hosting.map(site => site.target).sort()).toEqual(['crm', 'progress', 'questionnaire'])
  })

  it('crm serves dist with an SPA rewrite to /index.html', () => {
    expect(crm.public).toBe('dist')
    expect(crm.rewrites).toContainEqual({ source: '**', destination: '/index.html' })
  })

  it('questionnaire serves questionnaire/dist with an SPA rewrite to /index.html', () => {
    expect(questionnaire.public).toBe('questionnaire/dist')
    expect(questionnaire.rewrites).toContainEqual({ source: '**', destination: '/index.html' })
  })

  it('sends Cross-Origin-Opener-Policy same-origin-allow-popups on all paths', () => {
    expect(crm.headers).toContainEqual({ source: '**', headers: [{ key: 'Cross-Origin-Opener-Policy', value: 'same-origin-allow-popups' }] })
  })

  it('points at firestore rules, indexes and storage rules that exist', () => {
    for (const path of [config.firestore.rules, config.firestore.indexes, config.storage.rules]) {
      expect(typeof path).toBe('string')
      expect(existsSync(join(APP, path)), path).toBe(true)
    }
  })

  it('firestore.indexes.json parses and covers the A3 composite queries', () => {
    const { indexes } = json<{ indexes: Array<{ collectionGroup: string; fields: Array<{ fieldPath: string; order: string }> }> }>(join(APP, config.firestore.indexes))
    const shapes = indexes.map(index => `${index.collectionGroup}:${index.fields.map(item => `${item.fieldPath} ${item.order}`).join(',')}`)
    expect(shapes).toContain('lead_activities:lead_id ASCENDING,at DESCENDING')
    expect(shapes).toContain('lead_activities:kind ASCENDING,meta.automatic ASCENDING,at DESCENDING')
  })

  it('runs the firestore emulator on 8080 in single project mode', () => {
    expect(config.emulators.firestore.port).toBe(8080)
    expect(config.emulators.singleProjectMode).toBe(true)
  })

  it('.firebaserc defaults to regal-park-crm', () => {
    expect(json<{ projects: { default: string } }>(join(APP, '.firebaserc')).projects.default).toBe('regal-park-crm')
  })
})


describe('.github/workflows/ci.yml (GitHub Actions pipeline)', () => {
  const ci = read(join(REPO, '.github', 'workflows', 'ci.yml'))

  it('no Cloud Build pipeline files remain at the repo root', () => {
    expect(readdirSync(REPO).filter(name => /^cloudbuild.*\.ya?ml$/.test(name))).toEqual([])
  })

  it('targets regal-park-crm in asia-south1', () => {
    expect(ci).toMatch(/FIREBASE_PROJECT:\s*regal-park-crm/)
    expect(ci).toContain('--region asia-south1')
  })

  it('deploys through ci/deploy-functions.mjs, then converges', () => {
    expect(ci).toContain('node ../ci/deploy-functions.mjs deploy --plan "$PLAN_DEPLOY" --project "$FIREBASE_PROJECT"')
    expect(ci).toContain('node ../ci/deploy-functions.mjs converge --project "$FIREBASE_PROJECT"')
    expect(ci.indexOf('name: deploy-converge')).toBeGreaterThan(ci.indexOf('name: open-callables'))
    expect(ci.indexOf('name: smoke')).toBeGreaterThan(ci.indexOf('name: deploy-converge'))
  })

  it('the rules tests run as three shards and the deploy job waits for them', () => {
    expect(ci).toContain('rules-shard.sh ${{ matrix.shard }} 3')
    expect(ci).toMatch(/shard:\s*\[1, 2, 3\]/)
    expect(ci).toMatch(/deploy:[\s\S]*?needs:\s*\[[^\]]*test-rules/)
  })

  it('open-callables uses the list derived from index.ts, verifies and retries, with no hand-typed names', () => {
    expect(ci).toContain('for s in $PLAN_CALLABLES;')
    expect(ci).toContain('invoker-iam-disabled')
    expect(ci).toMatch(/attempt -le 2/)
    expect(read(join(REPO, 'ci', 'plan.mjs'))).toMatch(/publicFunctionNames\(/)
  })

  it('the derived list holds every public onCall/onRequest function, including ones reached through `export *`', () => {
    const names = exportedFunctions()
    expect(names.length).toBeGreaterThan(0)
    for (const name of ['qconfig', 'websitelead']) expect(names).toContain(name)
  })

  it('deploy-functions.mjs tolerates only invoker-only failures', () => {
    const runner = read(join(REPO, 'ci', 'deploy-functions.mjs'))
    expect(runner).toContain('classifyDeployFailure')
    expect(runner).toContain("'invoker-retry'")
  })

  it('smoke-checks both sites and the public endpoints after deploy', () => {
    const smoke = ci.slice(ci.indexOf('name: smoke'))
    for (const needle of ['regal-park-crm.web.app', 'sterlitee-questionnaire.web.app', 'qconfig', 'websitelead', '404']) expect(smoke).toContain(needle)
  })

  // Scheduled jobs must stay private (only Cloud Scheduler may invoke them).
  it.each([['calendarSync', './calendarSync'], ['hrDaily', './hr/daily']])('%s is exported but never opened to the public', (name, file) => {
    expect(read(join(APP, 'functions', 'src', 'index.ts'))).toContain(`export { ${name} } from '${file}'`)
    expect(ci.toLowerCase()).not.toContain(name.toLowerCase())
    expect(exportedFunctions()).not.toContain(name.toLowerCase())
  })
})

describe('functions global options (ADR-007)'
, () => {
  const SRC = join(APP, 'functions', 'src')
  const firstImport = (file: string) => /^import\s+(?:[^'\n]*\s+from\s+)?'([^']+)'/m.exec(read(join(SRC, file)))?.[1]
  const definers = ['index.ts', 'calendarSync.ts', 'googleAdsLead.ts', 'websiteLead.ts', 'metaLead.ts', 'mcubeCall.ts', 'mcubeEvent.ts', 'hr/daily.ts', 'hr/letters.ts', 'hr/offboard.ts', 'hr/payroll.ts', 'hr/requests.ts']

  it('options.ts sets invoker private in setGlobalOptions', () => {
    const options = /setGlobalOptions\(\{([^}]*)\}\)/.exec(read(join(SRC, 'options.ts')))?.[1] ?? ''
    expect(options).toMatch(/invoker:\s*'private'/)
    expect(options).toMatch(/region:\s*'asia-south1'/)
  })

  it("index.ts's first import is './options'", () => {
    expect(firstImport('index.ts')).toBe('./options')
  })

  // Global options only apply to functions declared after they are set, and CommonJS runs imports in order.
  it.each(definers)('%s imports options before anything else', file => {
    expect(firstImport(file)).toMatch(/^\.{1,2}\/options$/)
  })

  it('every module that defines a function is in the checked list', () => {
    const modules = ['index.ts', 'calendarSync.ts', 'googleAdsLead.ts', 'websiteLead.ts', 'metaLead.ts', 'mcubeCall.ts', 'mcubeEvent.ts', ...['daily', 'letters', 'offboard', 'payroll', 'requests', 'auth', 'store', 'pdf'].map(name => `hr/${name}.ts`)]
    const defining = modules.filter(file => existsSync(join(SRC, file)) && /= on(?:Call|Request|Schedule)\(/.test(read(join(SRC, file))))
    expect(defining.sort()).toEqual([...definers].sort())
  })

  it('setGlobalOptions is called only in options.ts', () => {
    for (const file of definers) expect(read(join(SRC, file)), file).not.toMatch(/setGlobalOptions\(/)
  })
})

describe('repo hygiene (C1)', () => {
  it('the GitHub Pages workflow is deleted', () => {
    expect(existsSync(join(REPO, '.github', 'workflows', 'pages.yml'))).toBe(false)
  })

  it.each(['*.xlsx', '*.xls', 'regal-park-*.json', '.firebase/'])('.gitignore lists %s', pattern => {
    expect(read(join(APP, '.gitignore')).split(/\r?\n/).map(line => line.trim())).toContain(pattern)
  })
})
