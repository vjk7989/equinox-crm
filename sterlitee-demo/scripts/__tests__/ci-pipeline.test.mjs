import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { publicFunctionNames } from '../../../ci/callables.mjs'
import { classifyDeployLog } from '../../../ci/invoker-errors.mjs'
import { assignShards, listRulesTests, shardConfig, shardEmulators } from '../../../ci/rules-shards.mjs'

// Tail of the real failed deploy d3575041 (new callables metaAdmin and metaAdsSyncNow), lines as firebase-tools printed them.
const REAL_FAILURE = [
  'i  cloud.firestore: checking firestore.rules for compilation errors...',
  'i  functions: updating Node.js 22 (2nd Gen) function logClientError(asia-south1)...',
  'Failed to set the IAM Policy on the Service projects/regal-park-crm/locations/asia-south1/services/metaadmin',
  'Failed to set the IAM Policy on the Service projects/regal-park-crm/locations/asia-south1/services/metaadssyncnow',
  '\u26a0  functions[logClientError(asia-south1)] Successful update operation.',
  '\u26a0  functions: Deploys failed. Skipping deletes.',
  'Functions deploy had errors with the following functions:',
  '\tmetaAdmin(asia-south1)',
  '\tmetaAdsSyncNow(asia-south1)',
  '',
  'Unable to set the invoker for the IAM policy on the following functions:',
  '\tmetaAdmin(asia-south1)',
  '\tmetaAdsSyncNow(asia-south1)',
  '',
  'Function URL (qSubmit(asia-south1)): https://qsubmit-wbu3ldf6aq-el.a.run.app',
  'Error: There was an error deploying functions:',
  '- Error Failed to set invoker function metaAdmin in region asia-south1',
  '- Error Failed to set invoker function metaAdsSyncNow in region asia-south1',
].join('\n')

describe('invoker-errors: tolerate only invoker-only deploy failures', () => {
  it('accepts the real "Failed to set invoker function metaAdmin / metaAdsSyncNow" failure', () => {
    const result = classifyDeployLog(REAL_FAILURE)
    expect(result.reasons).toEqual([])
    expect(result.ok).toBe(true)
    expect(result.functions).toEqual(['metaAdmin', 'metaAdsSyncNow'])
  })

  it('tolerates colour codes and CRLF', () => {
    expect(classifyDeployLog(`\u001b[31m${REAL_FAILURE.replace(/\n/g, '\r\n')}\u001b[0m`).ok).toBe(true)
  })

  it('fails closed when a function failed for another reason next to the invoker errors', () => {
    const log = REAL_FAILURE.replace('- Error Failed to set invoker function metaAdsSyncNow in region asia-south1', '- Error Failed to update function metaAdsSyncNow in region asia-south1')
    expect(classifyDeployLog(log).ok).toBe(false)
  })

  it('fails closed when a listed failed function has no invoker error', () => {
    const log = REAL_FAILURE.replace('\tmetaAdsSyncNow(asia-south1)\n\nUnable', '\tmetaAdsSyncNow(asia-south1)\n\thrSubmit(asia-south1)\n\nUnable')
    const result = classifyDeployLog(log)
    expect(result.ok).toBe(false)
    expect(result.reasons.join(' ')).toContain('hrSubmit')
  })

  it.each([
    ['a rules compile error', 'Error: firestore.rules:12:3 Unexpected token'],
    ['a build failure', 'Build failed: Cloud Build step failed'],
    ['a permission error', 'HTTP Error: 403, Permission denied on resource'],
    ['a quota error', '- Error Quota exceeded for function create'],
  ])('fails closed on %s mixed into an invoker failure', (_name, extra) => {
    expect(classifyDeployLog(`${REAL_FAILURE}\n${extra}`).ok).toBe(false)
  })

  it('fails closed with no invoker line at all, or an empty log', () => {
    expect(classifyDeployLog('Error: something else broke').ok).toBe(false)
    expect(classifyDeployLog('').ok).toBe(false)
    expect(classifyDeployLog('Deploy complete!').ok).toBe(false)
  })
})

describe('callables: derive the public function list from functions/src/index.ts', () => {
  const write = (root, name, text) => {
    mkdirSync(join(root, name, '..'), { recursive: true })
    writeFileSync(join(root, name), text)
  }
  const withTree = (files, check) => {
    const root = mkdtempSync(join(tmpdir(), 'callables-'))
    try {
      for (const [name, text] of Object.entries(files)) write(root, name, text)
      return check(root)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }

  it('lists onCall/onRequest only, following named re-exports and `export *`, lower-cased', () => {
    const names = withTree({
      'index.ts': "export const adminThing = onCall(async () => 1)\nexport { aCall, aJob } from './a'\nexport * from './phase/exports'\n",
      'a.ts': "export const aCall = onCall({ secrets: [] }, async () => 1)\nexport const aJob = onSchedule('every day', async () => 1)\n",
      'phase/exports.ts': "export { deep, trig } from '../deep'\nexport const helper = (x: number) => x\n",
      'deep.ts': "export const deep = onRequest(async () => 1)\nexport const trig = onDocumentWritten('x/{id}', async () => 1)\n",
    }, publicFunctionNames)
    expect(names.sort()).toEqual(['acall', 'adminthing', 'deep'])
  })

  it('fails closed on an alias re-export, an unresolvable module and duplicate service names', () => {
    expect(() => withTree({ 'index.ts': "export { a as b } from './a'\n", 'a.ts': 'export const a = onCall(x)\n' }, publicFunctionNames)).toThrow(/alias/)
    expect(() => withTree({ 'index.ts': "export { a } from './missing'\n" }, publicFunctionNames)).toThrow(/cannot resolve/)
    expect(() => withTree({ 'index.ts': 'export const fooBar = onCall(x)\nexport const foobar = onCall(y)\n' }, publicFunctionNames)).toThrow(/share a service name/)
  })

  it('the real index.ts yields the callables the CRM relies on and never a scheduled job or trigger', () => {
    const names = publicFunctionNames(fileURLToPath(new URL('../../functions/src', import.meta.url)))
    expect(names).toEqual(expect.arrayContaining(['qconfig', 'metaadmin', 'greconfig', 'crmapprovalsubmit', 'unitcontrol']))
    for (const never of ['calendarsync', 'hrdaily', 'summarynightly', 'leadstatustriggers', 'expireunitblocks', 'unithistory', 'pricehistoryrates']) expect(names).not.toContain(never)
  })
})

describe('rules-shards: whole files, each in exactly one shard, own ports', () => {
  it('assigns every file to exactly one shard and keeps shard sizes close', () => {
    const files = Array.from({ length: 20 }, (_, i) => ({ path: `tests/rules/f${i}.test.mjs`, size: (i + 1) * 1000 }))
    const shards = assignShards(files, 3)
    expect(shards.flat().sort()).toEqual(files.map(file => file.path).sort())
    const sizes = shards.map(shard => shard.reduce((sum, path) => sum + files.find(file => file.path === path).size, 0))
    expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThan(20000)
  })

  it('the real tests/rules directory is fully covered, once, by 3 shards', () => {
    const dir = fileURLToPath(new URL('../../tests/rules', import.meta.url))
    const listed = listRulesTests(dir).map(file => file.path.split('/').pop())
    const shards = assignShards(listRulesTests(dir), 3)
    expect(listed.length).toBeGreaterThan(20)
    expect(shards.flat().map(path => path.split('/').pop()).sort()).toEqual(listed.sort())
    for (const shard of shards) expect(shard.length).toBeGreaterThan(0)
  })

  it('vitest substring filters of one shard select no file of another shard', () => {
    const files = ['a.test.mjs', 'a.b.test.mjs', 'crmRecords.test.mjs', 'crmRecords.coo2.test.mjs'].map(name => ({ path: `tests/rules/${name}`, size: 10 }))
    const shards = assignShards(files, 2)
    for (const file of files) {
      const hits = shards.filter(shard => shard.some(filter => file.path.includes(filter)))
      expect(hits.length, file.path).toBe(1)
    }
  })

  it('every shard has its own ports for hub, logging, firestore (+websocket) and storage', () => {
    const ports = [1, 2, 3].flatMap(index => {
      const { hub, logging, firestore, storage } = shardEmulators(index)
      return [hub.port, logging.port, firestore.port, firestore.websocketPort, storage.port]
    })
    expect(new Set(ports).size).toBe(ports.length)
    expect(shardEmulators(1).firestore.port).toBe(8080)
  })

  it('shardConfig keeps rules paths and only swaps the emulators block', () => {
    const base = { firestore: { rules: 'firestore.rules' }, storage: { rules: 'storage.rules' }, emulators: { auth: { port: 9099 } } }
    const config = shardConfig(base, 2)
    expect(config.firestore).toEqual(base.firestore)
    expect(config.storage).toEqual(base.storage)
    expect(config.emulators.firestore.port).toBe(8090)
    expect(config.emulators.auth).toBeUndefined()
  })
})
