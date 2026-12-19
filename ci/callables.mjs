// Usage: node ci/callables.mjs <functions/src dir>  -- prints the lower-cased Cloud Run service names of every public
// (onCall / onRequest) function exported from index.ts, following `export { a } from` and `export * from` chains.
// Scheduled and trigger functions are never listed. Fails closed: an export form it cannot read throws instead of
// silently leaving a function closed.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const DIRECT = /export const (\w+)\s*=\s*on(?:Call|Request)\s*(?:<[^>(]*>)?\(/g
const NAMED = /export\s*\{([^}]+)\}\s*from\s*'(\.[\w/.-]+)'/g
const STAR = /export\s*\*\s*from\s*'(\.[\w/.-]+)'/g

function resolve(fromFile, spec) {
  const base = join(dirname(fromFile), spec)
  for (const candidate of [`${base}.ts`, join(base, 'index.ts')]) if (existsSync(candidate)) return candidate
  throw new Error(`cannot resolve '${spec}' imported from ${fromFile}`)
}

function publicNames(file, seen = new Set()) {
  if (seen.has(file)) throw new Error(`export cycle at ${file}`)
  const source = readFileSync(file, 'utf8')
  const names = new Set([...source.matchAll(DIRECT)].map((m) => m[1]))
  const next = new Set(seen).add(file)
  for (const [, list, spec] of source.matchAll(NAMED)) {
    const target = publicNames(resolve(file, spec), next)
    for (const raw of list.split(',')) {
      const name = raw.trim()
      if (!name) continue
      if (/\s/.test(name)) throw new Error(`${file} re-exports "${name}" with an alias; callables cannot be derived`)
      if (target.has(name)) names.add(name)
    }
  }
  for (const [, spec] of source.matchAll(STAR)) for (const name of publicNames(resolve(file, spec), next)) names.add(name)
  return names
}

export function publicFunctionNames(srcDir) {
  const all = [...publicNames(join(srcDir, 'index.ts'))].map((n) => n.toLowerCase())
  if (new Set(all).size !== all.length) throw new Error('two public functions share a service name once lower-cased')
  return all
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2]
  if (!dir) {
    console.error('usage: node ci/callables.mjs <functions/src dir>')
    process.exit(2)
  }
  console.log(publicFunctionNames(dir).join(' '))
}
