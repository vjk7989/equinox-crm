// Splits the Firestore/Storage rules tests across parallel Cloud Build steps, each with its own emulator ports.
//   node ci/rules-shards.mjs files  <tests dir> <index> <count>   -> whole test files for shard <index> (1-based)
//   node ci/rules-shards.mjs config <firebase.json> <index>       -> firebase.json with this shard's emulator ports
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Greedy longest-first by file size: the biggest files land in different shards, and every file lands in exactly one.
export function assignShards(files, count) {
  const shards = Array.from({ length: count }, () => ({ files: [], size: 0 }))
  const ordered = [...files].sort((a, b) => b.size - a.size || a.path.localeCompare(b.path))
  for (const file of ordered) {
    const lightest = shards.reduce((best, shard) => (shard.size < best.size ? shard : best))
    lightest.files.push(file.path)
    lightest.size += file.size
  }
  return shards.map((shard) => shard.files.sort())
}

// Each shard's emulators sit 10 ports apart so parallel steps on one VM never collide.
export function shardEmulators(index) {
  const offset = (index - 1) * 10
  return {
    hub: { port: 4400 + offset },
    logging: { port: 4500 + offset },
    firestore: { port: 8080 + offset, websocketPort: 9150 + offset },
    storage: { port: 9199 + offset },
    singleProjectMode: true,
  }
}

export function shardConfig(firebaseJson, index) {
  return { ...firebaseJson, emulators: shardEmulators(index) }
}

export function listRulesTests(dir) {
  return readdirSync(dir)
    .filter((name) => /\.test\.mjs$/.test(name))
    .map((name) => ({ path: `${dir.replace(/\/$/, '')}/${name}`, size: statSync(join(dir, name)).size }))
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [mode, source, indexArg, countArg] = process.argv.slice(2)
  const index = Number(indexArg)
  if (mode === 'files') {
    const count = Number(countArg)
    if (!Number.isInteger(index) || !Number.isInteger(count) || index < 1 || index > count) {
      console.error('usage: node ci/rules-shards.mjs files <tests dir> <index 1..count> <count>')
      process.exit(2)
    }
    console.log(assignShards(listRulesTests(source), count)[index - 1].join(' '))
  } else if (mode === 'config' && Number.isInteger(index) && index >= 1) {
    console.log(JSON.stringify(shardConfig(JSON.parse(readFileSync(source, 'utf8')), index), null, 2))
  } else {
    console.error('usage: node ci/rules-shards.mjs files|config ...')
    process.exit(2)
  }
}
