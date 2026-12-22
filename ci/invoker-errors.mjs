// Usage: node ci/invoker-errors.mjs <firebase deploy log> [--retryable]
// Default: exit 0 only when the failed deploy's errors are all "Failed to set invoker function X": firebase-tools always
// asks for an allUsers binding on a new callable, which the deployer may not set. The services exist at that point, so
// open-callables + a second deploy finish the job. Fails closed. classifyDeployFailure also accepts transient quota failures.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const INVOKER_ERROR = /^- Error Failed to set invoker function (\S+) in region \S+$/
// Lines that mention error/failed words but are known to be part of the invoker failure report or harmless.
const ALLOWED = [
  /^Error: There was an error deploying functions:?$/,
  /^Failed to set the IAM Policy on the Service projects\/[\w-]+\/locations\/[\w-]+\/services\/[\w-]+$/,
  /^Functions deploy had errors with the following functions:$/,
  /^Unable to set the invoker for the IAM policy on the following functions:$/,
  /^\S*\s*functions: Deploys failed\. Skipping deletes\.$/,
  /checking firestore\.rules for compilation errors/,
]
const FAILURE_WORDS = /\b(error|errors|failed|failure|fatal|denied|timed out|timeout|unauthorized|forbidden)\b/i
const IAM_FAILURE = /^Failed to set the IAM Policy on the Service projects\/[\w-]+\/locations\/[\w-]+\/services\/([\w-]+)$/
const LISTED_FUNCTION = /^\t(\w+)\([\w-]+\)$/

export function classifyDeployLog(text) {
  const lines = text.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/).map((line) => line.trimEnd())
  const invoker = new Set()
  const reasons = []
  let listBlock = false
  for (const line of lines) {
    const match = INVOKER_ERROR.exec(line)
    if (match) {
      invoker.add(match[1])
      continue
    }
    if (/^(Functions deploy had errors|Unable to set the invoker)/.test(line)) listBlock = true
    else if (listBlock && line === '') listBlock = false
    if (listBlock && LISTED_FUNCTION.test(line)) {
      const name = LISTED_FUNCTION.exec(line)[1]
      if (!invoker.has(name) && !lines.some((l) => INVOKER_ERROR.exec(l)?.[1] === name)) reasons.push(`failed function not an invoker failure: ${name}`)
      continue
    }
    if (ALLOWED.some((re) => re.test(line))) continue
    if (FAILURE_WORDS.test(line)) reasons.push(`other error: ${line.trim().slice(0, 160)}`)
  }
  if (invoker.size === 0) reasons.push('no "Failed to set invoker function" line found')
  return { ok: reasons.length === 0, functions: [...invoker], reasons }
}

// Transient Google quota failures: Cloud Functions mutation-rate 429s and the Cloud Run per-region CPU quota.
const QUOTA_RETRY = /^\S*\s*functions: Got "Quota Exceeded" error while trying to (?:update|create) \S*\/functions\/(\w+)\./
const QUOTA_CPU = /^Could not create or update Cloud Run service (\w+), Container Healthcheck failed\. (?:Revision '[\w-]+' is not ready and cannot serve traffic\. )?Quota exceeded for total allowable CPU per project per region/
const QUOTA_NOISE = [
  /^\S*\s*functions: Request to https:\/\/cloudfunctions\.googleapis\.com\/\S+ had HTTP Error: 429, .*Quota exceeded for quota metric/,
  QUOTA_RETRY,
  /^Logs URL: https:\/\/console\.cloud\.google\.com\/logs\/viewer\?/,
  /^For more troubleshooting guidance, see https:\/\/docs\.cloud\.google\.com\/run\/docs\/troubleshooting#container-failed-to-start/,
]
const FAILED_UPDATE = /^\S*\s*functions:\s+failed to (?:update|create) function \S*\/functions\/(\w+)$/
const GENERIC_FAILURE = /^- Error Failed to (?:update|create) function (\w+) in region \S+$/

// Retryable = every failed function is an invoker failure (open-callables fixes it) or a quota failure (`retry` lists
// those, to redeploy later). Anything else fails closed.
export function classifyDeployFailure(text) {
  const lines = text.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/).map((line) => line.trimEnd())
  const invoker = new Set()
  const quota = new Set()
  const failed = new Set()
  // Cloud Run service names are lowercased function names
  const iamServices = new Set()
  let invokerBlock = false
  for (const line of lines) {
    const inv = INVOKER_ERROR.exec(line)
    if (inv) invoker.add(inv[1])
    const iam = IAM_FAILURE.exec(line)
    if (iam) iamServices.add(iam[1].toLowerCase())
    if (/^Unable to set the invoker/.test(line)) invokerBlock = true
    else if (invokerBlock && line === '') invokerBlock = false
    else if (invokerBlock && LISTED_FUNCTION.test(line)) invoker.add(LISTED_FUNCTION.exec(line)[1])
    const retried = QUOTA_RETRY.exec(line)
    if (retried) quota.add(retried[1].toLowerCase())
    const cpu = QUOTA_CPU.exec(line)
    if (cpu) quota.add(cpu[1].toLowerCase())
  }
  const reasons = []
  let listBlock = false
  for (const line of lines) {
    if (/^(Functions deploy had errors|Unable to set the invoker)/.test(line)) listBlock = true
    else if (listBlock && line === '') listBlock = false
    if (listBlock && LISTED_FUNCTION.test(line)) {
      failed.add(LISTED_FUNCTION.exec(line)[1])
      continue
    }
    const generic = GENERIC_FAILURE.exec(line)
    if (generic) {
      failed.add(generic[1])
      continue
    }
    const updateFailed = FAILED_UPDATE.exec(line)
    if (updateFailed) {
      if (!quota.has(updateFailed[1].toLowerCase())) reasons.push(`function failed without a quota error: ${updateFailed[1]}`)
      continue
    }
    if (INVOKER_ERROR.test(line) || QUOTA_CPU.test(line) || QUOTA_NOISE.some((re) => re.test(line))) continue
    if (ALLOWED.some((re) => re.test(line))) continue
    if (FAILURE_WORDS.test(line)) reasons.push(`other error: ${line.trim().slice(0, 160)}`)
  }
  const retry = []
  for (const name of failed) {
    if (invoker.has(name)) continue
    if (iamServices.has(name.toLowerCase())) {
      invoker.add(name)
      continue
    }
    if (quota.has(name.toLowerCase())) retry.push(name)
    else reasons.push(`failed function neither invoker nor quota failure: ${name}`)
  }
  for (const name of invoker) failed.add(name)
  if (failed.size === 0) reasons.push('no failed function found in the deploy log')
  return { ok: reasons.length === 0, invoker: [...invoker], retry, reasons }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const path = process.argv[2]
  if (path && process.argv[3] === '--retryable') {
    let result
    try {
      result = classifyDeployFailure(readFileSync(path, 'utf8'))
    } catch (error) {
      console.error(`cannot read deploy log: ${error.message}`)
      process.exit(1)
    }
    console.log(JSON.stringify(result))
    process.exit(result.ok ? 0 : 1)
  }
  if (!path) {
    console.error('usage: node ci/invoker-errors.mjs <deploy log>')
    process.exit(2)
  }
  let result
  try {
    result = classifyDeployLog(readFileSync(path, 'utf8'))
  } catch (error) {
    console.error(`cannot read deploy log: ${error.message}`)
    process.exit(1)
  }
  if (result.ok) console.log(`invoker-only deploy failure for: ${result.functions.join(', ')}`)
  else console.log(`deploy failure is not invoker-only: ${result.reasons.join('; ')}`)
  process.exit(result.ok ? 0 : 1)
}
