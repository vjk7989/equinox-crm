import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const APP = fileURLToPath(new URL('..', import.meta.url))
const REPO = join(APP, '..')
const read = (path: string) => readFileSync(path, 'utf8')
type FirebaseConfig = { hosting: { public: string; rewrites: unknown[] }; firestore: { rules: string; indexes: string }; storage: { rules: string }; emulators: { firestore: { port: number }; singleProjectMode: boolean } }
const json = <TData,>(path: string) => JSON.parse(read(path)) as TData

// Cloud Build steps keyed by id, in file order; the body stops at the top-level options block. CRLF tolerant.
const parseSteps = (text: string) =>
  text.split(/\r?\n[ \t]*- id:[ \t]*/).slice(1).map(chunk => {
    const [id, ...rest] = chunk.split(/\r?\n/)
    return { id: id.trim(), body: rest.join('\n').split(/\noptions:/)[0] }
  })

// Lower-cased names of functions exported from functions/src/index.ts, directly or re-exported from a sibling module.
function exportedFunctions(): string[] {
  const dir = join(APP, 'functions', 'src')
  const index = read(join(dir, 'index.ts'))
  const direct = [...index.matchAll(/export const (\w+) = on(?:Call|Request)\(/g)].map(match => match[1])
  const reexported = [...index.matchAll(/export \{ (\w+) \} from '\.\/(\w+)'/g)].filter(([, name, file]) => new RegExp(`export const ${name} = on(?:Call|Request)\\(`).test(read(join(dir, `${file}.ts`)))).map(match => match[1])
  return [...direct, ...reexported].map(name => name.toLowerCase())
}

describe('firebase.json (C1)', () => {
  const config = json<FirebaseConfig>(join(APP, 'firebase.json'))

  it('serves dist with an SPA rewrite to /index.html', () => {
    expect(config.hosting.public).toBe('dist')
    expect(config.hosting.rewrites).toContainEqual({ source: '**', destination: '/index.html' })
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

describe('cloudbuild.yaml (C1)', () => {
  const path = join(REPO, 'cloudbuild.yaml')
  const text = existsSync(path) ? read(path) : ''

  it('exists at the repo root', () => {
    expect(existsSync(path)).toBe(true)
  })

  it('runs npm ci, build, test, then firebase deploy in that order', () => {
    const order = [/args:\s*\[\s*'ci'\s*\]/, /args:\s*\[\s*'run',\s*'build'\s*\]/, /args:\s*\[\s*'test'\s*\]/, /'firebase',\s*'deploy'/].map(pattern => text.search(pattern))
    expect(order.every(index => index >= 0), String(order)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
  })

  it('deploys hosting and firestore rules/indexes to regal-park-crm non-interactively', () => {
    const deploy = text.slice(text.search(/'firebase',\s*'deploy'/))
    expect(deploy).toMatch(/'--only',\s*'[^']*hosting[^']*'/)
    expect(deploy).toMatch(/firestore:rules/)
    expect(deploy).toMatch(/firestore:indexes/)
    expect(deploy).toMatch(/'--project',\s*'regal-park-crm'/)
    expect(deploy).toContain('--non-interactive')
  })

  const steps = parseSteps(text)
  const ids = steps.map(step => step.id)
  const OPEN = 'open-callables'
  const CALLABLES = ['admincreateuser', 'adminresetpassword', 'adminsetdisabled', 'admindeleteuser', 'signinwithusername', 'changeownpassword', 'googleadslead']

  it('uses node:22 in sterlitee-demo for every step except open-callables', () => {
    const nodeSteps = steps.filter(step => step.id !== OPEN)
    expect(nodeSteps.length).toBeGreaterThanOrEqual(4)
    for (const step of nodeSteps) {
      expect(step.body, step.id).toMatch(/name:\s*node:22\s*$/m)
      expect(step.body, step.id).toMatch(/dir:\s*sterlitee-demo(\/functions)?\s*$/m)
    }
  })

  it('open-callables is the last step, after deploy, on the cloud-sdk image', () => {
    expect(ids).toContain('deploy')
    expect(ids[ids.length - 1]).toBe(OPEN)
    expect(ids.indexOf(OPEN)).toBeGreaterThan(ids.indexOf('deploy'))
    expect(ids.filter(id => id === OPEN)).toHaveLength(1)
    expect(steps[steps.length - 1].body).toMatch(/name:\s*gcr\.io\/google\.com\/cloudsdktool\/cloud-sdk(:[\w.-]+)?\s*$/m)
  })

  it('open-callables opens exactly the exported functions in asia-south1 with --no-invoker-iam-check', () => {
    const script = steps.find(step => step.id === OPEN)?.body ?? ''
    const listed = /for\s+\w+\s+in\s+([^;\n]+);/.exec(script)?.[1].trim().split(/\s+/) ?? []
    expect([...listed].sort()).toEqual([...CALLABLES].sort())
    expect(script).toMatch(/gcloud run services update/)
    expect(script).toContain('--no-invoker-iam-check')
    expect(script).toMatch(/--region[ =]asia-south1/)
    expect(script).toMatch(/--project[ =]regal-park-crm/)
  })

  // Service names are the lower-cased export names; a renamed or added function would silently stay closed.
  it('the opened services match the exported onCall/onRequest functions', () => {
    expect([...exportedFunctions()].sort()).toEqual([...CALLABLES].sort())
  })

  it('logs to Cloud Logging only', () => {
    expect(text).toMatch(/options:[ \t]*\r?\n[ \t]*logging:[ \t]*CLOUD_LOGGING_ONLY/)
  })
})

describe('cloudbuild-functions.yaml (functions-only pipeline)', () => {
  const path = join(REPO, 'cloudbuild-functions.yaml')
  const text = existsSync(path) ? read(path) : ''
  const steps = parseSteps(text)
  const ids = steps.map(step => step.id)
  const body = (id: string) => steps.find(step => step.id === id)?.body ?? ''

  it('exists at the repo root', () => {
    expect(existsSync(path)).toBe(true)
  })

  it('runs only the functions tests with vitest', () => {
    const test = steps.find(step => /'vitest'/.test(step.body))
    expect(test?.body).toMatch(/args:\s*\[\s*'vitest',\s*'run',\s*'functions\/src'\s*\]/)
    expect(test?.body).toMatch(/dir:\s*sterlitee-demo\s*$/m)
  })

  it('deploys only functions to regal-park-crm, after the tests', () => {
    const deploy = body('deploy')
    expect(deploy).toMatch(/'--only',\s*'functions'/)
    expect(deploy).toMatch(/'--project',\s*'regal-park-crm'/)
    expect(deploy).toContain('--non-interactive')
    expect(ids.indexOf('deploy')).toBeGreaterThan(ids.findIndex(id => body(id).includes("'vitest'")))
    expect(ids.indexOf('deploy')).toBeGreaterThan(ids.indexOf('build-functions'))
  })

  it('does not build or deploy the web app', () => {
    const builds = steps.filter(step => /args:\s*\[\s*'run',\s*'build'\s*\]/.test(step.body))
    expect(builds.length).toBeGreaterThan(0)
    for (const step of builds) expect(step.body, step.id).toMatch(/dir:\s*sterlitee-demo\/functions\s*$/m)
    expect(text).not.toMatch(/hosting|firestore:rules|storage/)
  })

  it('open-callables is last, after deploy, on the cloud-sdk image, opening exactly the exported functions', () => {
    expect(ids[ids.length - 1]).toBe('open-callables')
    expect(ids.indexOf('open-callables')).toBeGreaterThan(ids.indexOf('deploy'))
    const script = body('open-callables')
    expect(script).toMatch(/name:\s*gcr\.io\/google\.com\/cloudsdktool\/cloud-sdk(:[\w.-]+)?\s*$/m)
    const listed = /for\s+\w+\s+in\s+([^;\n]+);/.exec(script)?.[1].trim().split(/\s+/) ?? []
    expect([...listed].sort()).toEqual([...exportedFunctions()].sort())
    expect(script).toContain('--no-invoker-iam-check')
    expect(script).toMatch(/--region[ =]asia-south1/)
  })

  it('every other step is node:22 in sterlitee-demo', () => {
    for (const step of steps.filter(item => item.id !== 'open-callables')) {
      expect(step.body, step.id).toMatch(/name:\s*node:22\s*$/m)
      expect(step.body, step.id).toMatch(/dir:\s*sterlitee-demo(\/functions)?\s*$/m)
    }
  })

  it('logs to Cloud Logging only', () => {
    expect(text).toMatch(/options:[ \t]*\r?\n[ \t]*logging:[ \t]*CLOUD_LOGGING_ONLY/)
  })
})

describe('functions global options (ADR-007)'
, () => {
  it('sets invoker private in setGlobalOptions', () => {
    const options = /setGlobalOptions\(\{([^}]*)\}\)/.exec(read(join(APP, 'functions', 'src', 'index.ts')))?.[1] ?? ''
    expect(options).toMatch(/invoker:\s*'private'/)
    expect(options).toMatch(/region:\s*'asia-south1'/)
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
