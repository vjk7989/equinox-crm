// Edge cases for the batched deploy (ci/deploy-functions.mjs), its log classifier (ci/invoker-errors.mjs) and the
// cloudbuild-smart.yaml deploy steps. `it` marks a known bug: flip it to `it` once the fix lands.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import { classifyDeployFailure, classifyDeployLog } from '../../../ci/invoker-errors.mjs'
import { chunk, planDeploy, runDeploy, splitTargets } from '../../../ci/deploy-functions.mjs'

vi.mock('node:child_process', () => ({ spawnSync: vi.fn() }))

const REPO = fileURLToPath(new URL('../../../', import.meta.url))
const DEPLOY_SCRIPT = fileURLToPath(new URL('../../../ci/deploy-functions.mjs', import.meta.url))
const INVOKER_SCRIPT = fileURLToPath(new URL('../../../ci/invoker-errors.mjs', import.meta.url))
const realChildProcess = await vi.importActual('node:child_process')

// Synthetic, trimmed logs in the exact line formats of the real failed deploys 2d46a4bc and 7f982ba9.
const W = '\u26a0'
const tab = (name) => `\t${name}(asia-south1)`
const quotaRetryLines = (name) => [
  `${W}  functions: Request to https://cloudfunctions.googleapis.com/v2/projects/p/locations/asia-south1/functions/${name}?updateMask=name had HTTP Error: 429, Quota exceeded for quota metric 'Per project mutation requests' and limit 'Per project mutation requests per minute per region' of service 'cloudfunctions.googleapis.com'.`,
  `${W}  functions: Got "Quota Exceeded" error while trying to update projects/p/locations/asia-south1/functions/${name}. Waiting to retry...`,
  `${W}  functions:  failed to update function projects/p/locations/asia-south1/functions/${name}`,
]
const cpuLines = (service) => [
  `Could not create or update Cloud Run service ${service}, Container Healthcheck failed. Quota exceeded for total allowable CPU per project per region.`,
  '',
  `Logs URL: https://console.cloud.google.com/logs/viewer?project=p&resource=cloud_run_revision/service_name/${service}`,
  'For more troubleshooting guidance, see https://docs.cloud.google.com/run/docs/troubleshooting#container-failed-to-start',
]
// quota: names hit by the mutation 429; cpu: names hit by the Cloud Run CPU quota (service = lower-cased name);
// invoker: names whose allUsers binding failed; extra: lines appended at the end.
const buildLog = ({ quota = [], cpu = [], invoker = [], succeeded = [], extra = [] } = {}) => {
  const failedQuota = [...quota, ...cpu]
  return [
    'i  functions: updating Node.js 22 (2nd Gen) function logClientError(asia-south1)...',
    ...quota.flatMap(quotaRetryLines),
    ...cpu.flatMap((name) => cpuLines(name.toLowerCase())),
    ...invoker.map((name) => `Failed to set the IAM Policy on the Service projects/p/locations/asia-south1/services/${name.toLowerCase()}`),
    ...succeeded.map((name) => `${W}  functions[${name}(asia-south1)] Successful update operation.`),
    `${W}  functions: Deploys failed. Skipping deletes.`,
    '',
    'Functions deploy had errors with the following functions:',
    ...[...failedQuota, ...invoker].sort().map(tab),
    '',
    ...(invoker.length > 0
      ? ['Unable to set the invoker for the IAM policy on the following functions:', ...invoker.map(tab), '', 'Some common causes of this:', '',
        '- You may not have the roles/functions.admin IAM role. Note that roles/functions.developer does not allow you to change IAM policies.', '',
        '- An organization policy that restricts Network Access on your project.']
      : []),
    'Error: There was an error deploying functions:',
    ...invoker.map((name) => `- Error Failed to set invoker function ${name} in region asia-south1`),
    ...failedQuota.map((name) => `- Error Failed to update function ${name} in region asia-south1`),
    ...extra,
  ].join('\n')
}

describe('classifyDeployFailure: mixed logs', () => {
  it('quota + invoker failures in one log: invoker names recorded, only quota names retried', () => {
    const result = classifyDeployFailure(buildLog({ quota: ['qSave'], cpu: ['crmApprovalSubmit'], invoker: ['waRetry', 'waSetup'] }))
    expect(result).toEqual({ ok: true, invoker: ['waRetry', 'waSetup'], retry: ['crmApprovalSubmit', 'qSave'], reasons: [] })
  })

  it('quota and invoker errors on the same function: tolerated as invoker (converge redeploys it), never retried here', () => {
    const log = buildLog({ quota: ['metaAdmin'], invoker: ['metaAdmin'] })
    const result = classifyDeployFailure(log)
    expect(result.ok).toBe(true)
    expect(result.invoker).toEqual(['metaAdmin'])
    expect(result.retry).toEqual([])
  })

  it('firebase retry noise: a quota line for a function that later succeeded is neither retried nor an error', () => {
    const log = buildLog({ invoker: ['metaCreate'], extra: [] }).replace(
      'i  functions: updating',
      [...quotaRetryLines('greRecords'), `${W}  functions[greRecords(asia-south1)] Successful update operation.`, 'i  functions: updating'].join('\n'),
    )
    const result = classifyDeployFailure(log)
    expect(result).toEqual({ ok: true, invoker: ['metaCreate'], retry: [], reasons: [] })
  })

  it('quota noise alone, with no failed function named, still fails closed', () => {
    const log = [...quotaRetryLines('greRecords'), `${W}  functions[greRecords(asia-south1)] Successful update operation.`].join('\n')
    expect(classifyDeployFailure(log).ok).toBe(false)
  })

  it('maps the lower-case Cloud Run service in the CPU quota line back to the camelCase function', () => {
    const result = classifyDeployFailure(buildLog({ cpu: ['issueCostSheet', 'crmApprovalSubmit'] }))
    expect(result.ok).toBe(true)
    expect(result.retry.sort()).toEqual(['crmApprovalSubmit', 'issueCostSheet'])
  })

  it('CPU quota with only the "- Error Failed to update function" line (no list block) still maps', () => {
    const log = [...cpuLines('crmapprovalsubmit'), 'Error: There was an error deploying functions:', '- Error Failed to update function crmApprovalSubmit in region asia-south1'].join('\n')
    expect(classifyDeployFailure(log)).toEqual({ ok: true, invoker: [], retry: ['crmApprovalSubmit'], reasons: [] })
  })

  it('prefix names (wa vs waRetry): a quota error for waRetry never covers wa', () => {
    const log = buildLog({ quota: ['waRetry'] }).replace(tab('waRetry'), `${tab('wa')}\n${tab('waRetry')}`)
    const result = classifyDeployFailure(log)
    expect(result.ok).toBe(false)
    expect(result.reasons.join(' ')).toMatch(/\bwa\b/)
    expect(result.reasons.join(' ')).not.toMatch(/waRetry/)
  })

  it('prefix names (wa vs waRetry): an invoker error for wa never covers waRetry, and vice versa', () => {
    expect(classifyDeployFailure(buildLog({ invoker: ['wa'] }).replace(tab('wa'), `${tab('wa')}\n${tab('waRetry')}`)).ok).toBe(false)
    const both = classifyDeployFailure(buildLog({ quota: ['waRetry'], invoker: ['wa'] }))
    expect(both).toEqual({ ok: true, invoker: ['wa'], retry: ['waRetry'], reasons: [] })
  })

  it('an empty or whitespace-only log fails closed', () => {
    for (const log of ['', '\n', '\r\n\r\n', '   ']) {
      const result = classifyDeployFailure(log)
      expect(result.ok).toBe(false)
      expect(result.reasons).toContain('no failed function found in the deploy log')
    }
  })

  it('"Deploys failed" with no named function fails closed', () => {
    const log = [`${W}  functions: Deploys failed. Skipping deletes.`, '', 'Functions deploy had errors with the following functions:', '', 'Error: There was an error deploying functions:'].join('\n')
    expect(classifyDeployFailure(log).ok).toBe(false)
  })

  it('tolerates Windows CRLF line endings', () => {
    const log = buildLog({ quota: ['qSave'], invoker: ['waRetry'] }).replace(/\n/g, '\r\n')
    expect(classifyDeployFailure(log)).toEqual({ ok: true, invoker: ['waRetry'], retry: ['qSave'], reasons: [] })
  })

  it('tolerates ANSI colour codes around every line', () => {
    const log = buildLog({ cpu: ['qSave'], invoker: ['waRetry'] }).split('\n').map((line) => `\u001b[1m\u001b[33m${line}\u001b[39m\u001b[22m`).join('\n')
    expect(classifyDeployFailure(log)).toEqual({ ok: true, invoker: ['waRetry'], retry: ['qSave'], reasons: [] })
  })

  it('non-colour escape codes (cursor moves) fail closed rather than open', () => {
    const log = buildLog({ quota: ['qSave'] }).replace(tab('qSave'), `\u001b[2K${tab('qSave')}`)
    const result = classifyDeployFailure(log)
    // the list entry is unreadable, but the "- Error Failed to update" line still names qSave: either way never ok-with-nothing
    expect(result.ok && result.retry.length === 0 && result.invoker.length === 0).toBe(false)
  })

  it.each([
    ['a permission error', 'HTTP Error: 403, Permission denied on resource project p'],
    ['a build failure', 'Build failed: npm ERR! code ELIFECYCLE'],
    ['a healthcheck failure that is not the CPU quota', 'Could not create or update Cloud Run service qsave, Container Healthcheck failed. Revision qsave-00012 is not ready.'],
    ['a hosting error', 'Error: HTTP Error: 404, Requested entity was not found.'],
    ['a timeout', 'Operation timed out while waiting for function deployment'],
  ])('fails closed on %s mixed into an otherwise retryable log', (_name, extra) => {
    expect(classifyDeployFailure(buildLog({ quota: ['qSave'], invoker: ['waRetry'], extra: [extra] })).ok).toBe(false)
  })

  it('a "failed to update" line for a function with no quota error of its own fails closed even next to quota errors', () => {
    const log = buildLog({ quota: ['qSave'], extra: [`${W}  functions:  failed to update function projects/p/locations/asia-south1/functions/qSaveV2`] })
    expect(classifyDeployFailure(log).ok).toBe(false)
  })

  // BUG (low): QUOTA_RETRY is unanchored and doubles as a noise filter, so ANY line that merely contains the quota
  // phrase is skipped, whatever else it says. Anchor it like the other noise patterns.
  it('a line that embeds the quota phrase after a real error is not swallowed as noise', () => {
    const extra = 'Error: HTTP Error: 403, Permission denied. Got "Quota Exceeded" error while trying to update projects/p/locations/asia-south1/functions/qSave. Waiting to retry...'
    expect(classifyDeployFailure(buildLog({ quota: ['qSave'], extra: [extra] })).ok).toBe(false)
  })
})

describe('classifyDeployLog is unchanged by the quota work', () => {
  it('keeps its {ok, functions, reasons} shape and still rejects quota failures', () => {
    const invokerOnly = classifyDeployLog(buildLog({ invoker: ['metaAdmin'] }))
    expect(Object.keys(invokerOnly).sort()).toEqual(['functions', 'ok', 'reasons'])
    expect(invokerOnly.ok).toBe(true)
    expect(classifyDeployLog(buildLog({ quota: ['qSave'], invoker: ['metaAdmin'] })).ok).toBe(false)
    expect(classifyDeployLog(buildLog({ cpu: ['qSave'] })).ok).toBe(false)
    expect(classifyDeployLog('').ok).toBe(false)
  })

  it('the CLI default mode uses classifyDeployLog; --retryable uses classifyDeployFailure', () => {
    const dir = mkdtempSync(join(tmpdir(), 'invoker-cli-'))
    try {
      const file = join(dir, 'deploy.log')
      writeFileSync(file, buildLog({ quota: ['qSave'], invoker: ['metaAdmin'] }))
      const strict = realChildProcess.spawnSync(process.execPath, [INVOKER_SCRIPT, file], { encoding: 'utf8' })
      expect(strict.status).toBe(1)
      expect(strict.stdout).toMatch(/not invoker-only/)
      const retryable = realChildProcess.spawnSync(process.execPath, [INVOKER_SCRIPT, file, '--retryable'], { encoding: 'utf8' })
      expect(retryable.status).toBe(0)
      expect(JSON.parse(retryable.stdout)).toEqual({ ok: true, invoker: ['metaAdmin'], retry: ['qSave'], reasons: [] })
      const missing = realChildProcess.spawnSync(process.execPath, [INVOKER_SCRIPT, join(dir, 'nope.log'), '--retryable'], { encoding: 'utf8' })
      expect(missing.status).toBe(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

// runDeploy with a fake firebase. `responses` maps a deploy call index to { rc, log }; default success.
const harness = async ({ plan = 'functions', manifestNames = [], responses = {}, maxCalls = 50, ...options }) => {
  const calls = []
  const sleeps = []
  const marked = []
  let error
  try {
    await runDeploy({
      plan,
      manifestNames,
      deploy: async (only) => {
        calls.push(only)
        if (calls.length > maxCalls) throw Object.assign(new Error('runaway deploy loop'), { runaway: true })
        const response = typeof responses === 'function' ? responses(only, calls.length - 1) : responses[calls.length - 1]
        return response ?? { rc: 0, log: '' }
      },
      sleep: async (s) => sleeps.push(s),
      say: () => {},
      markInvoker: (names) => marked.push(...names),
      ...options,
    })
  } catch (e) {
    error = e
  }
  return { calls, sleeps, marked, error }
}
const fns = (n, prefix = 'fn') => Array.from({ length: n }, (_, i) => `${prefix}${i}`)
const namesIn = (only) => only.split(',').filter((t) => t.startsWith('functions:')).map((t) => t.slice('functions:'.length))
const quotaFor = (names) => ({ rc: 1, log: buildLog({ quota: names }) })

describe('runDeploy: batching', () => {
  it.each([
    [1, [1]],
    [20, [20]],
    [21, [20, 1]],
    [77, [20, 20, 20, 17]],
  ])('%i functions -> batch sizes %j, a 30 s pause between batches, every function exactly once', async (n, sizes) => {
    const manifestNames = fns(n)
    const { calls, sleeps, error } = await harness({ manifestNames })
    expect(error).toBeUndefined()
    expect(calls.map((only) => namesIn(only).length)).toEqual(sizes)
    expect(sleeps).toEqual(sizes.slice(1).map(() => 30))
    expect(calls.flatMap(namesIn)).toEqual(manifestNames)
  })

  it('an empty manifest with a plan that deploys all functions fails with a clear error and deploys nothing', async () => {
    const { calls, error } = await harness({ plan: 'hosting:crm,firestore:rules,functions' })
    expect(error?.message).toMatch(/manifest is empty/)
    expect(calls).toEqual([])
  })

  it('a plan with only other targets deploys them once, with no pause', async () => {
    const { calls, sleeps } = await harness({ plan: 'hosting:crm,firestore:rules' })
    expect(calls).toEqual(['hosting:crm,firestore:rules'])
    expect(sleeps).toEqual([])
  })

  it('hosting and rules go after every function batch and after the quota retries', async () => {
    const { calls } = await harness({ plan: 'hosting:crm,firestore:rules,functions', manifestNames: fns(25), responses: { 1: quotaFor(['fn22']) } })
    expect(calls).toEqual([expect.stringMatching(/^functions:fn0,/), expect.stringMatching(/^functions:fn20,/), 'functions:fn22', 'hosting:crm,firestore:rules'])
  })

  it('a failing hosting/rules deploy fails the run with its rc', async () => {
    const { error } = await harness({ plan: 'hosting:crm,functions', manifestNames: fns(1), responses: { 1: { rc: 2, log: 'Error: HTTP Error: 404' } } })
    expect(error?.rc).toBe(2)
  })

  it('only the planned functions are deployed when the plan lists functions:x', async () => {
    const { calls } = await harness({ plan: 'functions:qSave,hosting:crm', manifestNames: fns(40) })
    expect(calls).toEqual(['functions:qSave', 'hosting:crm'])
  })

  it('chunk guards: size larger than the list, exact multiple', () => {
    expect(chunk(['a'], 20)).toEqual([['a']])
    expect(chunk(fns(40), 20).map((b) => b.length)).toEqual([20, 20])
    expect(chunk([], 20)).toEqual([])
  })

  // BUG: DEPLOY_BATCH_SIZE=abc -> Number('abc') = NaN -> chunk() returns [[]] -> firebase deploy --only '' (an empty
  // target; with shell:true the next flag becomes the --only value). A batch size must be a positive integer.
  it('a NaN batch size never deploys an empty --only list', async () => {
    const { calls } = await harness({ plan: 'functions:a,functions:b', batchSize: Number('abc') })
    expect(calls).not.toContain('')
    expect(calls.flatMap(namesIn)).toEqual(['a', 'b'])
  })
})

describe('runDeploy: quota retry', () => {
  it('retries only the quota-failed functions from every batch, in one combined call, never everything', async () => {
    const manifestNames = fns(22)
    const { calls, sleeps, error } = await harness({ manifestNames, responses: { 0: quotaFor(['fn3']), 1: quotaFor(['fn21']) } })
    expect(error).toBeUndefined()
    expect(calls).toHaveLength(3)
    expect(namesIn(calls[2]).sort()).toEqual(['fn21', 'fn3'])
    expect(sleeps).toEqual([30, 75])
  })

  it('a later round retries only what is still failing', async () => {
    const { calls, sleeps, error } = await harness({ plan: 'functions:a,functions:b,functions:c', responses: { 0: quotaFor(['a', 'b']), 1: quotaFor(['b']) } })
    expect(error).toBeUndefined()
    expect(calls).toEqual(['functions:a,functions:b,functions:c', 'functions:a,functions:b', 'functions:b'])
    expect(sleeps).toEqual([75, 75])
  })

  it('quota failures still present after the last round fail, and hosting is never deployed', async () => {
    const { calls, error } = await harness({ plan: 'hosting:crm,functions:a', responses: () => quotaFor(['a']) })
    expect(error?.message).toBe('quota retries exhausted')
    expect(error?.rc).toBe(1)
    expect(calls).toHaveLength(4)
    expect(calls).not.toContain('hosting:crm')
  })

  it('rounds = 0: a quota failure fails at once, with no wait and no retry', async () => {
    const { calls, sleeps, error } = await harness({ plan: 'functions:a', rounds: 0, responses: () => quotaFor(['a']) })
    expect(error?.rc).toBe(1)
    expect(calls).toHaveLength(1)
    expect(sleeps).toEqual([])
  })

  it('rounds = 0 with a clean deploy succeeds', async () => {
    const { error } = await harness({ plan: 'functions:a', rounds: 0 })
    expect(error).toBeUndefined()
  })

  it('a non-retryable error in a retry round fails at once', async () => {
    const { calls, error } = await harness({ plan: 'functions:a,hosting:crm', responses: { 0: quotaFor(['a']), 1: { rc: 1, log: 'Error: Build failed' } } })
    expect(error?.message).toBe('deploy failed')
    expect(calls).toHaveLength(2)
  })

  it('a non-zero rc with an empty log fails closed', async () => {
    const { error } = await harness({ plan: 'functions:a', responses: { 0: { rc: 1, log: '' } } })
    expect(error?.rc).toBe(1)
  })

  it('invoker failures found in a retry round are recorded too', async () => {
    const { marked, error } = await harness({ plan: 'functions:a,functions:b', responses: { 0: quotaFor(['a']), 1: { rc: 1, log: buildLog({ invoker: ['a'] }) } } })
    expect(error).toBeUndefined()
    expect(marked).toEqual(['a'])
  })

  it('quota + invoker on the same function: recorded for converge, no quota retry', async () => {
    const { calls, marked, error } = await harness({ plan: 'functions:metaAdmin', responses: { 0: { rc: 1, log: buildLog({ quota: ['metaAdmin'], invoker: ['metaAdmin'] }) } } })
    expect(error).toBeUndefined()
    expect(calls).toHaveLength(1)
    expect(marked).toEqual(['metaAdmin'])
  })

  // BUG: DEPLOY_QUOTA_ROUNDS=abc -> NaN; `round > NaN` is always false, so a persistent quota error retries forever
  // (75 s apart) until the Cloud Build timeout. Rounds must be a non-negative integer.
  it('a NaN rounds value never retries forever', async () => {
    const { calls, error } = await harness({ plan: 'functions:a', rounds: Number('abc'), maxCalls: 10, responses: () => quotaFor(['a']) })
    expect(error?.runaway).toBeUndefined()
    expect(calls.length).toBeLessThanOrEqual(4)
  })
})

describe('plan string parsing', () => {
  it('hosting:crm,firestore:rules,functions', () => {
    expect(splitTargets('hosting:crm,firestore:rules,functions')).toEqual({ all: true, explicit: [], others: ['hosting:crm', 'firestore:rules'] })
  })

  it('spaces around targets and empty entries are ignored', () => {
    expect(splitTargets(' hosting:crm , firestore:rules ,, functions ')).toEqual({ all: true, explicit: [], others: ['hosting:crm', 'firestore:rules'] })
    expect(splitTargets('')).toEqual({ all: false, explicit: [], others: [] })
  })

  it('functions plus explicit ones deploys the union once', () => {
    expect(planDeploy('functions,functions:a,functions', ['a', 'b'], 20).batches).toEqual([['a', 'b']])
  })

  // BUG (low): explicit and other targets are not de-duplicated, so a duplicated plan entry is deployed twice in one
  // --only list and counts twice against the batch size.
  it('duplicate targets are deployed once', () => {
    const plan = planDeploy('functions:a,functions:a,hosting:crm,hosting:crm', [], 20)
    expect(plan.batches).toEqual([['a']])
    expect(plan.others).toEqual(['hosting:crm'])
  })

  // BUG: "functions: a" keeps the space (" a") and "functions:" yields an empty id; both reach the --only list, which
  // is passed through a shell (shell:true), so the space splits the argument.
  it('a space after "functions:" is trimmed and an empty function id is dropped', () => {
    expect(splitTargets('functions: a,functions:').explicit).toEqual(['a'])
  })
})

describe('function names that would break or inject into --only', () => {
  // BUG: names are joined into --only unchecked. A comma splits one name into two targets (here: deploys hosting
  // inside a function batch); a space or `;` is interpreted by the shell (firebaseDeploy uses shell:true).
  it.each([
    ['a comma', 'bad,hosting'],
    ['a space', 'bad name'],
    ['a semicolon', 'bad;touch pwned'],
  ])('a manifest name with %s is rejected before any deploy', async (_kind, bad) => {
    const { calls, error } = await harness({ plan: 'functions', manifestNames: ['good', bad] })
    expect(error).toBeDefined()
    expect(calls).toEqual([])
  })
})

// Runs the CLI entry point in-process with child_process mocked: argv[1] must equal the module path for main() to run.
const runMain = async (argv, env = {}) => {
  const savedArgv = process.argv
  const savedEnv = { ...process.env }
  const exits = []
  const out = []
  const spies = [
    vi.spyOn(process, 'exit').mockImplementation((code) => (exits.push(code ?? 0), undefined)),
    vi.spyOn(console, 'log').mockImplementation((...args) => out.push(args.join(' '))),
    vi.spyOn(console, 'error').mockImplementation((...args) => out.push(args.join(' '))),
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true),
  ]
  const fetchSpy = vi.fn()
  vi.stubGlobal('fetch', fetchSpy)
  Object.assign(process.env, { DEPLOY_BATCH_PAUSE_S: '0', DEPLOY_QUOTA_WAIT_S: '0', ...env })
  process.argv = [process.argv[0], DEPLOY_SCRIPT, ...argv]
  try {
    vi.resetModules()
    await import('../../../ci/deploy-functions.mjs')
    await new Promise((resolve) => setTimeout(resolve, 300))
  } finally {
    process.argv = savedArgv
    for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key]
    Object.assign(process.env, savedEnv)
    spies.forEach((spy) => spy.mockRestore())
    vi.unstubAllGlobals()
  }
  return { exits, out, fetchCalls: fetchSpy.mock.calls.length }
}
const deployCalls = () => spawnSync.mock.calls.filter(([cmd, args]) => /^npx(\.cmd)?$/.test(cmd) && args.includes('deploy'))
const onlyOf = (call) => call[1][call[1].indexOf('--only') + 1]

describe('deploy-functions CLI (child_process mocked)', () => {
  let logDir
  beforeEach(() => {
    logDir = mkdtempSync(join(tmpdir(), 'deploy-ci-'))
    spawnSync.mockReset()
    spawnSync.mockImplementation((_cmd, _args, options) => {
      const manifest = options?.env?.FUNCTIONS_MANIFEST_OUTPUT_PATH
      if (manifest) writeFileSync(manifest, JSON.stringify({ endpoints: { qSave: {}, metaAdmin: {} } }))
      return { status: 0, stdout: '', stderr: '' }
    })
  })
  afterEach(() => rmSync(logDir, { recursive: true, force: true }))

  it('an unknown mode exits non-zero (proves the entry point runs under the mock)', async () => {
    const { exits } = await runMain(['bogus'], { DEPLOY_LOG_DIR: logDir })
    expect(exits).toEqual([1])
  })

  it('--dry-run with an explicit plan makes no child-process, firebase or network call and writes nothing', async () => {
    const dir = join(logDir, 'never')
    const { exits, out, fetchCalls } = await runMain(['deploy', '--plan', 'hosting:crm,firestore:rules,functions:qSave', '--dry-run'], { DEPLOY_LOG_DIR: dir })
    expect(exits).toEqual([])
    expect(spawnSync).not.toHaveBeenCalled()
    expect(fetchCalls).toBe(0)
    expect(existsSync(dir)).toBe(false)
    expect(out.filter((line) => line.includes('firebase deploy'))).toEqual([
      '[dry-run] firebase deploy --only functions:qSave --project regal-park-crm --non-interactive',
      '[dry-run] firebase deploy --only hosting:crm,firestore:rules --project regal-park-crm --non-interactive',
    ])
  })

  it('--dry-run with "functions" reads the manifest locally but never runs firebase deploy', async () => {
    const { exits } = await runMain(['deploy', '--plan', 'functions', '--dry-run'], { DEPLOY_LOG_DIR: logDir })
    expect(exits).toEqual([])
    expect(deployCalls()).toEqual([])
    expect(existsSync(join(logDir, 'invoker-retry'))).toBe(false)
  })

  it('deploy: only the planned function goes to firebase, then hosting; argv shape is fixed', async () => {
    const { exits } = await runMain(['deploy', '--plan', 'functions:qSave,hosting:crm', '--project', 'p1'], { DEPLOY_LOG_DIR: logDir })
    expect(exits).toEqual([])
    expect(deployCalls().map((call) => call[1])).toEqual([
      ['firebase', 'deploy', '--only', 'functions:qSave', '--project', 'p1', '--non-interactive'],
      ['firebase', 'deploy', '--only', 'hosting:crm', '--project', 'p1', '--non-interactive'],
    ])
  })

  it('deploy: an invoker-only failure is recorded in <DEPLOY_LOG_DIR>/invoker-retry and the run passes', async () => {
    spawnSync.mockReturnValueOnce({ status: 1, stdout: buildLog({ invoker: ['metaAdmin'] }), stderr: '' })
    const { exits } = await runMain(['deploy', '--plan', 'functions:metaAdmin,functions:qSave'], { DEPLOY_LOG_DIR: logDir })
    expect(exits).toEqual([])
    expect(readFileSync(join(logDir, 'invoker-retry'), 'utf8')).toBe('metaAdmin')
    expect(readFileSync(join(logDir, 'deploy.log'), 'utf8')).toMatch(/Failed to set invoker function metaAdmin/)
  })

  it('deploy: a non-quota, non-invoker error exits non-zero and writes no marker', async () => {
    spawnSync.mockReturnValueOnce({ status: 1, stdout: 'Error: Build failed', stderr: '' })
    const { exits } = await runMain(['deploy', '--plan', 'functions:qSave,hosting:crm'], { DEPLOY_LOG_DIR: logDir })
    expect(exits).toEqual([1])
    expect(existsSync(join(logDir, 'invoker-retry'))).toBe(false)
    expect(deployCalls()).toHaveLength(1)
  })

  it('deploy: a null spawn status (killed by signal) is a failure', async () => {
    spawnSync.mockReturnValueOnce({ status: null, stdout: '', stderr: '' })
    const { exits } = await runMain(['deploy', '--plan', 'functions:qSave'], { DEPLOY_LOG_DIR: logDir })
    expect(exits).toEqual([1])
  })

  it('deploy without --plan exits non-zero', async () => {
    const { exits } = await runMain(['deploy'], { DEPLOY_LOG_DIR: logDir })
    expect(exits).toEqual([1])
  })

  it('converge: no marker means skip, with no deploy', async () => {
    const { exits, out } = await runMain(['converge'], { DEPLOY_LOG_DIR: logDir })
    expect(exits).toEqual([])
    expect(spawnSync).not.toHaveBeenCalled()
    expect(out.join('\n')).toMatch(/skip: first deploy was clean/)
  })

  it('converge: redeploys exactly the marker functions (CRLF marker from Windows tolerated)', async () => {
    writeFileSync(join(logDir, 'invoker-retry'), 'metaAdmin\r\nqSave\r\n')
    const { exits } = await runMain(['converge'], { DEPLOY_LOG_DIR: logDir })
    expect(exits).toEqual([])
    expect(deployCalls().map(onlyOf)).toEqual(['functions:metaAdmin,functions:qSave'])
  })

  it('converge: an invoker error fails the build', async () => {
    writeFileSync(join(logDir, 'invoker-retry'), 'metaAdmin')
    spawnSync.mockReturnValueOnce({ status: 1, stdout: buildLog({ invoker: ['metaAdmin'] }), stderr: '' })
    const { exits, out } = await runMain(['converge'], { DEPLOY_LOG_DIR: logDir })
    expect(exits).toEqual([1])
    expect(out.join('\n')).toMatch(/invoker failures remain after open-callables: metaAdmin/)
  })

  it('converge: a quota failure is retried, then passes', async () => {
    writeFileSync(join(logDir, 'invoker-retry'), 'metaAdmin qSave')
    spawnSync.mockReturnValueOnce({ status: 1, stdout: buildLog({ quota: ['qSave'] }), stderr: '' })
    const { exits } = await runMain(['converge'], { DEPLOY_LOG_DIR: logDir })
    expect(exits).toEqual([])
    expect(deployCalls().map(onlyOf)).toEqual(['functions:metaAdmin,functions:qSave', 'functions:qSave'])
  })

  it('env overrides DEPLOY_BATCH_SIZE / DEPLOY_QUOTA_ROUNDS are honoured', async () => {
    spawnSync.mockImplementation((_cmd, args) =>
      onlyOf([null, args]).includes('functions:c') ? { status: 1, stdout: buildLog({ quota: ['c'] }), stderr: '' } : { status: 0, stdout: '', stderr: '' })
    const { exits } = await runMain(['deploy', '--plan', 'functions:a,functions:b,functions:c'], { DEPLOY_LOG_DIR: logDir, DEPLOY_BATCH_SIZE: '2', DEPLOY_QUOTA_ROUNDS: '1' })
    expect(exits).toEqual([1])
    expect(deployCalls().map(onlyOf)).toEqual(['functions:a,functions:b', 'functions:c', 'functions:c'])
  })

  // BUG: firebaseDeploy runs `npx firebase deploy --only <list>` with shell:true and no quoting, so a plan entry with
  // `;` or a space is executed by the shell. Use shell:false (npx.cmd on Windows) or validate ids against /^[A-Za-z][\w-]*$/.
  it('a plan entry with a shell metacharacter never reaches a shell', async () => {
    await runMain(['deploy', '--plan', 'functions:qSave,functions:x;touch pwned'], { DEPLOY_LOG_DIR: logDir })
    for (const [, args, options] of deployCalls()) {
      const injectable = options?.shell && args.some((arg) => /[;&|`$\s]/.test(arg))
      expect(injectable).toBeFalsy()
    }
  })
})

describe('deploy-functions CLI: unsafe env values never loop forever (real process, dry run)', () => {
  const runDry = (env) => {
    const logDir = mkdtempSync(join(tmpdir(), 'deploy-dry-'))
    try {
      return realChildProcess.spawnSync(process.execPath, [DEPLOY_SCRIPT, 'deploy', '--plan', 'functions:a,functions:b,functions:c', '--dry-run'], {
        cwd: join(REPO, 'sterlitee-demo'),
        env: { ...process.env, DEPLOY_LOG_DIR: logDir, ...env },
        encoding: 'utf8',
        timeout: 4000,
        maxBuffer: 1 << 20,
      })
    } finally {
      rmSync(logDir, { recursive: true, force: true })
    }
  }
  const deployedOnly = (stdout) => [...stdout.matchAll(/firebase deploy --only (\S*) /g)].map((m) => m[1])

  it('the default batch size deploys a, b, c in one batch', () => {
    const result = runDry({})
    expect(result.status).toBe(0)
    expect(deployedOnly(result.stdout)).toEqual(['functions:a,functions:b,functions:c'])
  })

  it('DEPLOY_QUOTA_ROUNDS=0 and DEPLOY_BATCH_PAUSE_S=0 are accepted', () => {
    const result = runDry({ DEPLOY_QUOTA_ROUNDS: '0', DEPLOY_BATCH_PAUSE_S: '0' })
    expect(result.status).toBe(0)
  })

  // BUG: Number('0') / Number('-5') / Number('') make chunk() loop forever (i += 0, or i walks negative); 'abc' gives
  // NaN and an empty --only. ci/deploy-functions.mjs:117 must fall back to the default for non-positive-integer values.
  for (const value of ['0', '-5', '', 'abc']) {
    it(`DEPLOY_BATCH_SIZE=${JSON.stringify(value)} falls back to a safe batch size and terminates`, () => {
      const result = runDry({ DEPLOY_BATCH_SIZE: value })
      expect(result.error).toBeUndefined()
      expect(result.status).toBe(0)
      expect(deployedOnly(result.stdout).flatMap((only) => only.split(',')).filter(Boolean)).toEqual(['functions:a', 'functions:b', 'functions:c'])
    }, 15000)
  }
})

describe('cloudbuild-smart.yaml deploy steps', () => {
  const text = readFileSync(join(REPO, 'cloudbuild-smart.yaml'), 'utf8')
  const steps = text.split(/\r?\n[ \t]*- id:[ \t]*/).slice(1).map((part) => {
    const [id, ...rest] = part.split(/\r?\n/)
    return { id: id.trim(), body: rest.join('\n').split(/\noptions:/)[0] }
  })
  const body = (id) => steps.find((step) => step.id === id)?.body ?? ''
  const waitFor = (id) => /waitFor:\s*\[([^\]]*)\]/.exec(body(id))?.[1].split(',').map((s) => s.trim()) ?? null

  it('keeps the step order', () => {
    expect(steps.map((step) => step.id)).toEqual([
      'fetch-state', 'plan', 'restore-cache', 'restore-emulators', 'install', 'save-cache', 'build-functions', 'build', 'build-questionnaire',
      'test-app', 'test-functions', 'test-scripts', 'test-rules-1', 'test-rules-2', 'test-rules-3', 'save-emulators', 'deploy', 'open-callables',
      'deploy-converge', 'smoke', 'record-deployed',
    ])
  })

  it('keeps waitFor of the deploy chain unchanged', () => {
    expect(waitFor('deploy')).toEqual(['build-functions', 'build', 'build-questionnaire', 'test-app', 'test-functions', 'test-scripts', 'test-rules-1', 'test-rules-2', 'test-rules-3'])
    expect(waitFor('open-callables')).toBeNull() // no waitFor = after every earlier step, i.e. after deploy
    expect(waitFor('deploy-converge')).toEqual(['open-callables'])
    expect(waitFor('smoke')).toEqual(['deploy-converge'])
    expect(waitFor('record-deployed')).toEqual(['deploy', 'open-callables', 'deploy-converge', 'smoke', 'save-cache', 'save-emulators', 'test-rules-1', 'test-rules-2', 'test-rules-3'])
  })

  it('deploy runs the batched deployer with the plan, its exit code unmasked, never a dry run', () => {
    const deploy = body('deploy')
    expect(deploy).toMatch(/dir: sterlitee-demo/)
    expect(deploy).toMatch(/^\s*node \.\.\/ci\/deploy-functions\.mjs deploy --plan "\$\$PLAN_DEPLOY" --project regal-park-crm\s*$/m)
    expect(deploy).toMatch(/\[ -n "\$\$PLAN_DEPLOY" \] \|\| \{ echo "skip: nothing to deploy"; exit 0; \}/)
    for (const step of ['deploy', 'deploy-converge']) {
      const script = body(step)
      expect(script).not.toMatch(/--dry-run/)
      expect(script).not.toMatch(/\|\|\s*true/)
      expect(script).not.toMatch(/deploy-functions\.mjs[^\n]*\|/) // no pipe (e.g. tee) swallowing the exit code
      expect(script).not.toMatch(/DEPLOY_LOG_DIR/) // both steps share the default marker dir /workspace/.ci
    }
  })

  it('deploy-converge runs converge from sterlitee-demo with the same project', () => {
    expect(body('deploy-converge')).toMatch(/dir: sterlitee-demo/)
    expect(body('deploy-converge')).toMatch(/^\s*node \.\.\/ci\/deploy-functions\.mjs converge --project regal-park-crm\s*$/m)
  })

  it('the deployer default marker dir is the one Cloud Build shares between steps', () => {
    const runner = readFileSync(DEPLOY_SCRIPT, 'utf8')
    expect(runner).toMatch(/DEPLOY_LOG_DIR \?\? '\/workspace\/\.ci'/)
    expect(runner).toMatch(/join\(logDir, 'invoker-retry'\)/)
  })
})
