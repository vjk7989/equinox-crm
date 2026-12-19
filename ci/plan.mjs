// Usage: node ci/plan.mjs <sterlitee-demo dir> <out dir> [deployed-hashes.json]
// Env: FORCE_ALL=true forces every group. Writes plan.json, plan.env, next-hashes.json.
import { readdirSync, readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { computeHashes, computePlan, planToEnv } from './affected.mjs'
import { publicFunctionNames } from './callables.mjs'

const SKIP_DIRS = new Set(['node_modules', 'dist', 'lib', '.firebase'])

function walk(root, dir = root, out = new Map()) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(root, join(dir, entry.name), out)
    } else {
      out.set(relative(root, join(dir, entry.name)).split('\\').join('/'), readFileSync(join(dir, entry.name)))
    }
  }
  return out
}

const [appDir, outDir, statePath] = process.argv.slice(2)
if (!appDir || !outDir) {
  console.error('usage: node ci/plan.mjs <app dir> <out dir> [deployed-hashes.json]')
  process.exit(2)
}
const current = computeHashes(walk(appDir))
const deployed = statePath && existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : null
const forceAll = ['1', 'true'].includes(String(process.env.FORCE_ALL).toLowerCase())
const plan = computePlan(current, deployed, { forceAll })

mkdirSync(outDir, { recursive: true })
writeFileSync(join(outDir, 'plan.json'), JSON.stringify(plan, null, 2))
// derived from functions/src/index.ts so a new callable needs no list edit; open-callables and smoke read it
const callables = publicFunctionNames(join(appDir, 'functions', 'src'))
writeFileSync(join(outDir, 'plan.env'), `${planToEnv(plan)}PLAN_CALLABLES="${callables.join(' ')}"\n`)
writeFileSync(join(outDir, 'next-hashes.json'), JSON.stringify(current, null, 2))
console.log(deployed ? 'deployed state found' : 'no deployed state: full run')
console.log(JSON.stringify(plan, null, 2))
