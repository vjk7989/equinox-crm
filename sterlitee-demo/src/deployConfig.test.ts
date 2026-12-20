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

// Cloud Build steps keyed by id, in file order; the body stops at the top-level options block. CRLF tolerant.
const parseSteps = (text: string) =>
  text.split(/\r?\n[ \t]*- id:[ \t]*/).slice(1).map(chunk => {
    const [id, ...rest] = chunk.split(/\r?\n/)
    return { id: id.trim(), body: rest.join('\n').split(/\noptions:/)[0] }
  })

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


describe('cloudbuild-smart.yaml (change-aware pipeline)', () => {
  const path = join(REPO, 'cloudbuild-smart.yaml')
  const text = existsSync(path) ? read(path) : ''
  const steps = parseSteps(text)
  const ids = steps.map(step => step.id)
  const body = (id: string) => steps.find(step => step.id === id)?.body ?? ''
  const SDK = /name:\s*gcr\.io\/google\.com\/cloudsdktool\/cloud-sdk(:[\w.-]+)?\s*$/m

  it('exists at the repo root and the old pipelines are gone', () => {
    expect(existsSync(path)).toBe(true)
    expect(existsSync(join(REPO, 'cloudbuild.yaml'))).toBe(false)
    expect(existsSync(join(REPO, 'cloudbuild-functions.yaml'))).toBe(false)
  })

  it('every step runs on node:22 or the cloud-sdk image; node steps (except plan) run in sterlitee-demo', () => {
    expect(steps.length).toBeGreaterThanOrEqual(8)
    for (const step of steps) {
      const node = /name:\s*node:22\s*$/m.test(step.body)
      expect(node || SDK.test(step.body), step.id).toBe(true)
      if (node && step.id !== 'plan') expect(step.body, step.id).toMatch(/dir:\s*sterlitee-demo(\/functions)?\s*$/m)
    }
  })

  it('plans first (after fetching state) and records the deployed hashes last', () => {
    expect(ids.slice(0, 2)).toEqual(['fetch-state', 'plan'])
    expect(body('plan')).toMatch(/ci\/plan\.mjs/)
    expect(ids[ids.length - 1]).toBe('record-deployed')
  })

  it('builds and tests the app, functions and scripts before deploying', () => {
    const deploy = ids.indexOf('deploy')
    for (const id of ['build-functions', 'build', 'test-app', 'test-functions', 'test-scripts']) {
      expect(ids, id).toContain(id)
      expect(ids.indexOf(id), id).toBeLessThan(deploy)
    }
    expect(body('test-functions')).toMatch(/'vitest',\s*'run',\s*'functions\/src'/)
    expect(body('test-scripts')).toMatch(/'vitest',\s*'run',\s*'scripts'/)
  })

  // vitest positional filters are substring matches, so a bare 'src' filter also ran functions/src tests twice.
  const vitestArgs = (id: string) => {
    const args = /args:\s*\[([^\]]*)\]/.exec(body(id))?.[1] ?? ''
    const list = [...args.matchAll(/'([^']*)'/g)].map(match => match[1])
    return list.slice(list.indexOf('run') + 1)
  }
  const testFiles = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir, { recursive: true, encoding: 'utf8' }) : [])
    .map(file => file.replace(/\\/g, '/'))
    .filter(file => /\.test\.(ts|mjs)$/.test(file) && !file.includes('node_modules/'))
  const ALL_TESTS = [...testFiles(join(APP, 'src')).map(file => `src/${file}`), ...testFiles(join(APP, 'functions', 'src')).map(file => `functions/src/${file}`), ...testFiles(join(APP, 'scripts')).map(file => `scripts/${file}`)]

  it('test-app excludes functions, scripts and rules tests and has no positional substring filter', () => {
    const args = vitestArgs('test-app')
    const excludes = args.flatMap((arg, index) => (args[index - 1] === '--exclude' ? [arg] : []))
    expect(excludes).toEqual(expect.arrayContaining(['functions/**', 'scripts/**', 'tests/**']))
    const positional = args.filter((arg, index) => !arg.startsWith('-') && args[index - 1] !== '--exclude' && args[index - 1] !== '--dir')
    expect(positional).toEqual([])
    expect(body('test-app')).not.toMatch(/'run',\s*'src'\s*\]/)
  })

  // Replays the three steps' selection over the real test files: nothing missed, nothing run by two steps.
  it('the app, functions and scripts steps cover every test file exactly once', () => {
    const app = (file: string) => !/^(functions|scripts|tests)\//.test(file)
    const byFilter = (id: string) => (file: string) => vitestArgs(id).filter(arg => !arg.startsWith('-')).some(filter => file.includes(filter))
    const steps = [app, byFilter('test-functions'), byFilter('test-scripts')]
    expect(ALL_TESTS.length).toBeGreaterThan(20)
    for (const file of ALL_TESTS) expect(steps.filter(select => select(file)).length, file).toBe(1)
  })

  it('test-scripts waits for build-functions, which a scripts-only change also triggers (scripts/migrate requires functions/lib)', () => {
    expect(body('test-scripts')).toMatch(/waitFor:[^\n]*build-functions/)
    expect(read(join(REPO, 'ci', 'affected.mjs'))).toMatch(/buildFunctions: has\('functions'\) \|\| has\('scripts'\)/)
  })

  it('deploys with a computed --only to regal-park-crm non-interactively', () => {
    const deploy = body('deploy')
    expect(deploy).toMatch(/deploy-functions\.mjs deploy --plan "\$\$PLAN_DEPLOY"/)
    expect(deploy).toContain('--project regal-park-crm')
    const runner = readFileSync(join(REPO, 'ci', 'deploy-functions.mjs'), 'utf8')
    expect(runner).toContain("'--non-interactive'")
    expect(runner).toContain("'--only'")
  })

  it('open-callables runs after deploy on the cloud-sdk image in asia-south1 with --no-invoker-iam-check', () => {
    expect(ids.indexOf('open-callables')).toBeGreaterThan(ids.indexOf('deploy'))
    const script = body('open-callables')
    expect(script).toMatch(SDK)
    expect(script).toMatch(/gcloud run services update/)
    expect(script).toContain('--no-invoker-iam-check')
    expect(script).toMatch(/--region[ =]asia-south1/)
    expect(script).toMatch(/--project[ =]regal-park-crm/)
  })

  // Service names are the lower-cased export names; a renamed or added public function would silently stay closed.
  it('open-callables opens the list derived from index.ts (PLAN_CALLABLES), with no hand-typed names', () => {
    const script = body('open-callables')
    expect(script).toMatch(/for\s+s\s+in\s+\$\$PLAN_CALLABLES;/)
    expect(script).not.toMatch(/for\s+s\s+in\s+[a-z]+ [a-z]+/)
    expect(read(join(REPO, 'ci', 'plan.mjs'))).toMatch(/PLAN_CALLABLES=/)
    expect(read(join(REPO, 'ci', 'plan.mjs'))).toMatch(/publicFunctionNames\(/)
  })

  it('the derived list holds every public onCall/onRequest function, including ones reached through `export *`', () => {
    const names = exportedFunctions()
    expect(new Set(names).size).toBe(names.length)
    expect(names.length).toBeGreaterThanOrEqual(37)
    for (const name of ['admincreateuser', 'metaadmin', 'metaadssyncnow', 'mcubeevent', 'qsubmit', 'hrsubmit', 'crmapprovalsubmit', 'unitcontrol', 'issuecostsheet', 'greconfig', 'gresubmit']) {
      expect(names, name).toContain(name)
    }
  })

  it('deploy tolerates only invoker-only failures, then open-callables and deploy-converge finish the deploy', () => {
    const deploy = body('deploy')
    expect(deploy).toContain('ci/deploy-functions.mjs')
    const runner = readFileSync(join(REPO, 'ci', 'deploy-functions.mjs'), 'utf8')
    expect(runner).toContain('classifyDeployFailure')
    expect(runner).toContain("'invoker-retry'")
    const converge = body('deploy-converge')
    expect(converge).toMatch(/deploy-functions\.mjs converge/)
    expect(ids.indexOf('deploy-converge')).toBeGreaterThan(ids.indexOf('open-callables'))
    expect(ids.indexOf('smoke')).toBeGreaterThan(ids.indexOf('deploy-converge'))
    expect(body('smoke')).toMatch(/waitFor:\s*\[deploy-converge\]/)
    expect(body('record-deployed')).toMatch(/waitFor:[^\n]*deploy-converge/)
  })

  it('the rules tests run as three shards: deploy and record wait for all, only shard 1 saves the emulator cache', () => {
    for (const shard of [1, 2, 3]) {
      expect(body(`test-rules-${shard}`)).toContain(`rules-shard.sh ${shard} 3`)
      expect(body('deploy')).toMatch(new RegExp(`waitFor:[^\\n]*test-rules-${shard}\\b`))
      expect(body('record-deployed')).toMatch(new RegExp(`waitFor:[^\\n]*test-rules-${shard}\\b`))
    }
    expect(body('save-emulators')).toMatch(/waitFor:\s*\[test-rules-1\]/)
    expect(body('save-emulators')).toContain('/workspace/home-1/.cache/firebase/emulators')
  })

  // Scheduled jobs must stay private (only Cloud Scheduler may invoke them).
  it.each([['calendarSync', './calendarSync'], ['hrDaily', './hr/daily']])('%s is exported but never opened to the public', (name, file) => {
    expect(read(join(APP, 'functions', 'src', 'index.ts'))).toContain(`export { ${name} } from '${file}'`)
    expect(body('open-callables').toLowerCase()).not.toContain(name.toLowerCase())
    expect(exportedFunctions()).not.toContain(name.toLowerCase())
  })

  it('logs to Cloud Logging only', () => {
    expect(text).toMatch(/options:[ \t]*\r?\n[ \t]*logging:[ \t]*CLOUD_LOGGING_ONLY/)
  })
})

describe('ci/gcloudignore (Cloud Build upload filter)', () => {
  const path = join(REPO, 'ci', 'gcloudignore')
  const lines = existsSync(path) ? read(path).split(/\r?\n/).map(line => line.trim()).filter(Boolean) : []

  it('exists', () => {
    expect(existsSync(path)).toBe(true)
  })

  it('ignores everything except the pipeline, ci/ and sterlitee-demo', () => {
    expect(lines[0]).toBe('/*')
    expect(lines).toEqual(expect.arrayContaining(['!/cloudbuild-smart.yaml', '!/ci/', '!/sterlitee-demo/']))
  })

  it.each([
    ['root node_modules', '/sterlitee-demo/node_modules/'],
    ['dist', '/sterlitee-demo/dist/'],
    ['functions node_modules', '/sterlitee-demo/functions/node_modules/'],
    ['functions lib', '/sterlitee-demo/functions/lib/'],
    ['spreadsheets', '*.xlsx'],
    ['logs', '*.log'],
    ['import exports', 'regal-park-*.json'],
  ])('excludes %s', (_label, pattern) => {
    expect(lines).toContain(pattern)
  })

  it('does not reference the deleted pipelines', () => {
    expect(lines.join('\n')).not.toMatch(/cloudbuild\.yaml|cloudbuild-functions\.yaml/)
  })
})

describe('ci/deploy-main-trigger.yaml (Cloud Build webhook trigger)', () => {
  const path = join(REPO, 'ci', 'deploy-main-trigger.yaml')
  const text = existsSync(path) ? read(path).replace(/\r\n/g, '\n') : ''
  const steps = parseSteps(text)
  const body = (id: string) => steps.find(step => step.id === id)?.body ?? ''
  // GitHub's published ed25519 host key (docs.github.com, "GitHub's SSH key fingerprints").
  const GITHUB_HOST_KEY = 'github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl'

  it('exists and the GitHub Actions workflow is gone', () => {
    expect(existsSync(path)).toBe(true)
    expect(existsSync(join(REPO, '.github', 'workflows', 'deploy.yml'))).toBe(false)
  })

  it('has a clone step then the smart-pipeline submit', () => {
    expect(steps.map(step => step.id)).toEqual(['clone', 'run-smart-pipeline'])
  })

  it('clones vjk7989/equinox-crm main over SSH with the deploy key from Secret Manager', () => {
    const clone = body('clone')
    expect(clone).toMatch(/name:\s*gcr\.io\/cloud-builders\/git\s*$/m)
    expect(clone).toMatch(/secretEnv:\s*\[\s*'DEPLOY_KEY'\s*\]/)
    expect(clone).toContain('"$$DEPLOY_KEY"')
    expect(clone).not.toMatch(/[^$]\$DEPLOY_KEY|^\$DEPLOY_KEY/m)
    expect(clone).toMatch(/git clone [^\n]*--branch main [^\n]*git@github\.com:vjk7989\/equinox-crm\.git/)
    expect(text).toMatch(/versionName:\s*projects\/regal-park-crm\/secrets\/github-deploy-key\/versions\/[\w]+\s*\n\s*env:\s*DEPLOY_KEY/)
  })

  it("pins github.com's ed25519 host key instead of trusting ssh-keyscan", () => {
    expect(body('clone')).toContain(GITHUB_HOST_KEY)
    expect(text).not.toContain('ssh-keyscan')
    expect(text).not.toMatch(/StrictHostKeyChecking\s*=?\s*no/)
  })

  it('submits cloudbuild-smart.yaml with the upload filter, deployer SA and asia-south1', () => {
    const submit = body('run-smart-pipeline')
    expect(submit).toMatch(/entrypoint:\s*gcloud/)
    for (const flag of ["'builds', 'submit'", "'--config=cloudbuild-smart.yaml'", "'--ignore-file=ci/gcloudignore'", "'--project=regal-park-crm'", "'--region=asia-south1'", "'--service-account=projects/regal-park-crm/serviceAccounts/cloudbuild-deployer@regal-park-crm.iam.gserviceaccount.com'", "'--substitutions=_FORCE_ALL=${_FORCE_ALL}'"]) {
      expect(submit, flag).toContain(flag)
    }
    expect(submit).toMatch(/dir:\s*src\s*$/m)
    expect(submit).not.toContain('--async')
  })

  it("defaults _FORCE_ALL to 'false'", () => {
    expect(text).toMatch(/substitutions:\s*\n\s*_FORCE_ALL:\s*'false'/)
  })

  it('logs to Cloud Logging only', () => {
    expect(text).toMatch(/options:[ \t]*\n[ \t]*logging:[ \t]*CLOUD_LOGGING_ONLY/)
  })

  it('contains no plaintext keys or secrets', () => {
    expect(text).not.toMatch(/BEGIN [A-Z ]*PRIVATE KEY|BEGIN OPENSSH/)
    expect(text).not.toMatch(/[?&]key=/)
    expect(text).not.toMatch(/AIza[0-9A-Za-z_-]{20,}/)
    expect(text).not.toMatch(/ghp_|github_pat_/)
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

describe('pipeline speed and safety (cloudbuild-smart.yaml, cloudbuild-gate.yaml)', () => {
  const smart = parseSteps(read(join(REPO, 'cloudbuild-smart.yaml')))
  const gate = read(join(REPO, 'cloudbuild-gate.yaml'))
  const smartBody = (id: string) => smart.find(step => step.id === id)?.body ?? ''

  it('runs the rules tests on deploy by default, behind the tests that guard the deploy', () => {
    expect(read(join(REPO, 'cloudbuild-smart.yaml'))).toMatch(/_RULES_TESTS:\s*run\s*$/m)
    expect(smartBody('deploy')).toMatch(/waitFor:[^\n]*test-rules/)
  })

  it('verifies --no-invoker-iam-check stuck and retries', () => {
    const body = smartBody('open-callables')
    expect(body).toContain('invoker-iam-disabled')
    expect(body).toMatch(/attempt -le 2/)
  })

  it('smoke-checks both sites and the public endpoints after deploy, before recording state', () => {
    const body = smartBody('smoke')
    for (const needle of ['regal-park-crm.web.app', 'sterlitee-questionnaire.web.app', 'qconfig', 'websitelead', '404']) expect(body).toContain(needle)
    expect(smart.map(step => step.id).indexOf('smoke')).toBeGreaterThan(smart.map(step => step.id).indexOf('open-callables'))
  })

  it('the gate runs every test and build the deploy pipeline guards, read-only on the cache', () => {
    for (const needle of ["'npm', 'run', 'build'", "'q:build'", "'functions/src'", "'scripts'", "'test-rules-1'", "'test-rules-2'", "'test-rules-3'", 'rules-shard.sh', 'restore', 'E2_HIGHCPU']) expect(gate).toContain(needle)
    expect(gate).toMatch(/waitFor: \[[^\]]*g-test-rules-1, g-test-rules-2, g-test-rules-3/)
    expect(gate).not.toMatch(/cache\.sh save/)
  })
})
