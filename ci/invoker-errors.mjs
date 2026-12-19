// Usage: node ci/invoker-errors.mjs <firebase deploy log>  -- exit 0 only when the failed deploy's errors are all
// "Failed to set invoker function X": firebase-tools always asks for an allUsers binding on a new callable, which the
// deployer may not set. The services exist at that point, so open-callables + a second deploy finish the job.
// Fails closed: any other error or failure wording, or a failed function not listed as an invoker failure, exits 1.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const INVOKER_ERROR = /^- Error Failed to set invoker function (\S+) in region \S+$/
// Lines that mention error/failed words but are known to be part of the invoker failure report or harmless.
const ALLOWED = [
  /^Error: There was an error deploying functions:$/,
  /^Failed to set the IAM Policy on the Service projects\/[\w-]+\/locations\/[\w-]+\/services\/[\w-]+$/,
  /^Functions deploy had errors with the following functions:$/,
  /^Unable to set the invoker for the IAM policy on the following functions:$/,
  /^\S*\s*functions: Deploys failed\. Skipping deletes\.$/,
  /checking firestore\.rules for compilation errors/,
]
const FAILURE_WORDS = /\b(error|errors|failed|failure|fatal|denied|timed out|timeout|unauthorized|forbidden)\b/i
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

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const path = process.argv[2]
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
