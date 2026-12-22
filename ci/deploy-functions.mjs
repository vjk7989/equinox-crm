// Usage (from sterlitee-demo/): node ../ci/deploy-functions.mjs deploy|converge [--plan <firebase --only list>] [--project <id>] [--dry-run]
// Deploys functions in batches with a pause between them (firebase-tools has no deploy concurrency setting: its
// executors are hard-coded to 40 function / 2 Cloud Run operations), then redeploys quota-failed functions after a wait.
// Invoker-only failures are tolerated and recorded in the marker file for open-callables + `converge`.
// Env: DEPLOY_BATCH_SIZE (20), DEPLOY_BATCH_PAUSE_S (30), DEPLOY_QUOTA_ROUNDS (3), DEPLOY_QUOTA_WAIT_S (75),
// DEPLOY_LOG_DIR (default: a temp dir). Fails closed: any other error exits non-zero.
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { classifyDeployFailure } from './invoker-errors.mjs'

const FUNCTION_ID = /^[A-Za-z][\w-]*$/

export function chunk(items, size) {
  if (!(size >= 1)) throw new Error(`batch size must be at least 1, got ${size}`)
  const out = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

// Splits a firebase --only list into function ids (null = every function) and the other targets.
export function splitTargets(plan) {
  const targets = plan.split(',').map((t) => t.trim()).filter(Boolean)
  const others = [...new Set(targets.filter((t) => t !== 'functions' && !t.startsWith('functions:')))]
  const explicit = [...new Set(targets.filter((t) => t.startsWith('functions:')).map((t) => t.slice(10).trim()).filter(Boolean))]
  return { all: targets.includes('functions'), explicit, others }
}

export function planDeploy(plan, manifestNames, batchSize) {
  const { all, explicit, others } = splitTargets(plan)
  const names = all ? [...new Set([...manifestNames, ...explicit])] : explicit
  // ids reach a command line: reject anything that is not a plain function id
  for (const name of names) if (!FUNCTION_ID.test(name)) throw new Error(`invalid function name: ${JSON.stringify(name)}`)
  if (all && manifestNames.length === 0) throw new Error('plan deploys all functions but the function manifest is empty')
  return { batches: chunk(names, batchSize), others }
}

const onlyArg = (names) => names.map((n) => `functions:${n}`).join(',')

// `deploy` is injectable so tests can fake firebase: (onlyList) => { rc, log }.
// firebase-tools refuses, before changing anything, to turn on `retry` for a function without --force. --force also skips its
// cost and trigger-change checks, so it is used only for the functions named in that refusal.
export function retryPolicyNames(rawLog, names) {
  const log = rawLog.replace(/\x1b\[[0-9;]*m/g, '')
  if (!/^Error: Pass the --force option to deploy functions with a failure policy\s*$/m.test(log)) return []
  const listed = /The following functions will newly be retried in case of failure: (.+?)\. Retried executions/.exec(log)?.[1] ?? ''
  const found = listed.split(',').map((item) => item.trim().replace(/\(.*$/, ''))
  return names.filter((name) => found.includes(name))
}

export async function runDeploy({ plan, manifestNames, deploy, sleep, say, markInvoker, batchSize = 20, pauseS = 30, rounds = 3, waitS = 75 }) {
  // an invalid number would loop forever or deploy an empty --only: fall back to the defaults
  if (!(Number.isInteger(batchSize) && batchSize >= 1)) batchSize = 20
  if (!(Number.isInteger(rounds) && rounds >= 0)) rounds = 3
  const { batches, others } = planDeploy(plan, manifestNames, batchSize)
  const invoker = new Set()
  const pending = []
  const attempt = async (names, label, force = false) => {
    say(`${label}: deploying ${names.length} function(s)${force ? ' with --force' : ''}: ${names.join(', ')}`)
    const { rc, log } = await deploy(onlyArg(names), { force })
    if (rc === 0) return []
    const policy = force ? [] : retryPolicyNames(log, names)
    if (policy.length > 0) {
      say(`${label}: newly retried on failure: ${policy.join(', ')}`)
      const rest = names.filter((name) => !policy.includes(name))
      return [...(rest.length > 0 ? await attempt(rest, `${label} (rest)`) : []), ...(await attempt(policy, `${label} (retry policy)`, true))]
    }
    const result = classifyDeployFailure(log)
    if (!result.ok) {
      say(`${label}: not retryable (rc=${rc}): ${result.reasons.join('; ')}`)
      throw Object.assign(new Error('deploy failed'), { rc })
    }
    result.invoker.forEach((n) => invoker.add(n))
    return result.retry
  }
  for (const [i, names] of batches.entries()) {
    if (i > 0) {
      say(`pausing ${pauseS}s before batch ${i + 1}/${batches.length}`)
      await sleep(pauseS)
    }
    pending.push(...(await attempt(names, `batch ${i + 1}/${batches.length}`)))
  }
  let retry = pending
  for (let round = 1; retry.length > 0; round++) {
    if (round > rounds) {
      say(`quota failures persist after ${rounds} retry rounds: ${retry.join(', ')}`)
      throw Object.assign(new Error('quota retries exhausted'), { rc: 1 })
    }
    say(`quota failures: ${retry.join(', ')}; waiting ${waitS}s (retry round ${round}/${rounds})`)
    await sleep(waitS)
    retry = await attempt(retry, `retry ${round}`)
  }
  if (others.length > 0) {
    say(`deploying other targets: ${others.join(', ')}`)
    const { rc } = await deploy(others.join(','))
    if (rc !== 0) throw Object.assign(new Error('deploy failed'), { rc })
  }
  if (invoker.size > 0) {
    markInvoker([...invoker])
    say(`invoker-only failures tolerated for: ${[...invoker].join(', ')}; open-callables and converge follow`)
  }
}

const bin = (name) => (process.platform === 'win32' ? `${name}.cmd` : name)

export function loadManifestNames(relativeDir) {
  const functionsDir = resolve(relativeDir)
  const dir = mkdtempSync(join(tmpdir(), 'manifest-'))
  const out = join(dir, 'functions.json')
  try {
    if (!existsSync(join(functionsDir, 'lib', 'index.js'))) {
      const build = spawnSync(bin('npm'), ['--prefix', functionsDir, 'run', 'build'], { stdio: 'inherit' })
      if (build.status !== 0) throw new Error('functions build failed')
    }
    const run = spawnSync(process.execPath, [join(functionsDir, 'node_modules', 'firebase-functions', 'lib', 'bin', 'firebase-functions.js'), '.'], {
      cwd: functionsDir,
      env: { ...process.env, FUNCTIONS_MANIFEST_OUTPUT_PATH: out },
      encoding: 'utf8',
    })
    if (run.status !== 0) throw new Error(`cannot read the function manifest: ${run.stderr}`)
    return Object.keys(JSON.parse(readFileSync(out, 'utf8')).endpoints).sort()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function firebaseDeploy(only, project, logFile, force) {
  const result = spawnSync(bin('npx'), ['firebase', 'deploy', '--only', only, '--project', project, '--non-interactive', ...(force ? ['--force'] : [])], { encoding: 'utf8', maxBuffer: 1 << 28 })
  const log = `${result.stdout ?? ''}${result.stderr ?? ''}`
  process.stdout.write(log)
  appendFileSync(logFile, log)
  return { rc: result.status ?? 1, log }
}

async function main(argv) {
  const [mode, ...rest] = argv
  const opt = (name, fallback) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : fallback)
  const dryRun = rest.includes('--dry-run')
  const project = opt('--project', 'regal-park-crm')
  const logDir = process.env.DEPLOY_LOG_DIR ?? join(tmpdir(), 'deploy-ci')
  const marker = join(logDir, 'invoker-retry')
  const num = (name, fallback, min) => {
    const value = Number(process.env[name])
    return process.env[name] !== undefined && process.env[name] !== '' && Number.isInteger(value) && value >= min ? value : fallback
  }
  const sleep = (seconds) => (dryRun ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, seconds * 1000)))
  const say = (message) => console.log(`${dryRun ? '[dry-run] ' : ''}${message}`)
  if (!dryRun) mkdirSync(logDir, { recursive: true })
  const logFile = join(logDir, 'deploy.log')
  let plan
  let manifestNames = []
  if (mode === 'deploy') {
    plan = opt('--plan')
    if (!plan) throw new Error('--plan is required')
    if (splitTargets(plan).all) manifestNames = loadManifestNames('functions')
  } else if (mode === 'converge') {
    if (!existsSync(marker)) return say('skip: first deploy was clean')
    plan = readFileSync(marker, 'utf8').trim().split(/\s+/).map((n) => `functions:${n}`).join(',')
  } else {
    throw new Error('usage: deploy-functions.mjs deploy|converge [--plan <list>] [--project <id>] [--dry-run]')
  }
  const deploy = dryRun
    ? async (only) => (say(`firebase deploy --only ${only} --project ${project} --non-interactive`), { rc: 0, log: '' })
    : async (only, options) => firebaseDeploy(only, project, logFile, options?.force === true)
  await runDeploy({
    plan,
    manifestNames,
    deploy,
    sleep,
    say,
    markInvoker: (names) => {
      // converge runs after open-callables, so a new invoker failure there is a real failure
      if (mode === 'converge') throw Object.assign(new Error(`invoker failures remain after open-callables: ${names.join(', ')}`), { rc: 1 })
      if (!dryRun) writeFileSync(marker, names.join(' '))
    },
    batchSize: num('DEPLOY_BATCH_SIZE', 20, 1),
    pauseS: num('DEPLOY_BATCH_PAUSE_S', 30, 0),
    rounds: num('DEPLOY_QUOTA_ROUNDS', 3, 0),
    waitS: num('DEPLOY_QUOTA_WAIT_S', 75, 0),
  })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message)
    process.exit(error.rc ?? 1)
  })
}
