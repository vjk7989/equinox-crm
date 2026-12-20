import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { publicFunctionNames } from '../../../ci/callables.mjs'
import { classifyDeployFailure, classifyDeployLog } from '../../../ci/invoker-errors.mjs'
import { chunk, planDeploy, runDeploy } from '../../../ci/deploy-functions.mjs'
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

// Shape of the real failed deploys 2d46a4bc (quota) and 7f982ba9 (invoker), trimmed.
const QUOTA_LOG = [
  '\u26a0  functions: Request to https://cloudfunctions.googleapis.com/v2/projects/p/locations/asia-south1/functions/hrDaily?updateMask=name had HTTP Error: 429, Quota exceeded for quota metric \'Per project mutation requests\' and limit \'x\'.',
  '\u26a0  functions: Got "Quota Exceeded" error while trying to update projects/p/locations/asia-south1/functions/hrDaily. Waiting to retry...',
  '\u26a0  functions:  failed to update function projects/p/locations/asia-south1/functions/hrDaily',
  '\u26a0  functions: Request to https://cloudfunctions.googleapis.com/v2/projects/p/locations/asia-south1/functions/greConfig?updateMask=name had HTTP Error: 429, Could not get Cloud Run service projects/p/locations/asia-south1/services/greconfig. Quota exceeded for quota metric \'Read requests\' and limit \'y\'.',
  'Could not create or update Cloud Run service qsave, Container Healthcheck failed. Quota exceeded for total allowable CPU per project per region.',
  '',
  'Logs URL: https://console.cloud.google.com/logs/viewer?project=p&resource=cloud_run_revision',
  'For more troubleshooting guidance, see https://docs.cloud.google.com/run/docs/troubleshooting#container-failed-to-start',
  '\u26a0  functions: Deploys failed. Skipping deletes.',
  'Functions deploy had errors with the following functions:',
  '\tqSave(asia-south1)',
  '\twaRetry(asia-south1)',
  '',
  'Unable to set the invoker for the IAM policy on the following functions:',
  '\twaRetry(asia-south1)',
  '',
  'Error: There was an error deploying functions:',
  '- Error Failed to set invoker function waRetry in region asia-south1',
  '- Error Failed to update function qSave in region asia-south1',
].join('\n')

describe('invoker-errors: classifyDeployFailure treats quota errors as retryable', () => {
  it('accepts a mix of quota and invoker failures and lists the quota-failed functions to redeploy', () => {
    const result = classifyDeployFailure(QUOTA_LOG)
    expect(result.reasons).toEqual([])
    expect(result.ok).toBe(true)
    expect(result.retry).toEqual(['qSave'])
    expect(result.invoker).toEqual(['waRetry'])
  })

  it('accepts a pure invoker failure like classifyDeployLog does', () => {
    const result = classifyDeployFailure(REAL_FAILURE)
    expect(result.ok).toBe(true)
    expect(result.retry).toEqual([])
  })

  it('fails closed when a failed function has no quota or invoker error', () => {
    const result = classifyDeployFailure(QUOTA_LOG.replace('\twaRetry(asia-south1)\n\nUnable', '\twaRetry(asia-south1)\n\thrSubmit(asia-south1)\n\nUnable'))
    expect(result.ok).toBe(false)
    expect(result.reasons.join(' ')).toContain('hrSubmit')
  })

  it.each([
    ['a build failure', 'Build failed: Cloud Build step failed'],
    ['a permission error', 'HTTP Error: 403, Permission denied on resource'],
    ['a rules compile error', 'Error: firestore.rules:12:3 Unexpected token'],
  ])('fails closed on %s next to quota errors', (_name, extra) => {
    expect(classifyDeployFailure(`${QUOTA_LOG}\n${extra}`).ok).toBe(false)
  })

  it('fails closed when a function failed to update without a quota error of its own', () => {
    expect(classifyDeployFailure(`${QUOTA_LOG}\n\u26a0  functions:  failed to update function projects/p/locations/asia-south1/functions/qLoad`).ok).toBe(false)
  })

  it('fails closed on an empty log or one with no failed function', () => {
    expect(classifyDeployFailure('').ok).toBe(false)
    expect(classifyDeployFailure('Deploy complete!').ok).toBe(false)
  })
})

const IAM_ONLY_LOG = [
  'Failed to set the IAM Policy on the Service projects/regal-park-crm/locations/asia-south1/services/orphansweepdryrun',
  '?  functions: Deploys failed. Skipping deletes.',
  '',
  'Functions deploy had errors with the following functions:',
  '\torphanSweepDryRun(asia-south1)',
  '',
  'Unable to set the invoker for the IAM policy on the following functions:',
  '\torphanSweepDryRun(asia-south1)',
  '',
  'Some common causes of this:',
  '',
  '- You may not have the roles/functions.admin IAM role. Note that roles/functions.developer does not allow you to change IAM policies.',
  '',
  'Error: There was an error deploying functions',
].join('\n')

describe('invoker-errors: first-deploy IAM failure without a "Failed to set invoker function" line', () => {
  it('treats a camelCase function with a lowercase Cloud Run service as an invoker failure', () => {
    const result = classifyDeployFailure(IAM_ONLY_LOG)
    expect(result.reasons).toEqual([])
    expect(result.ok).toBe(true)
    expect(result.invoker).toEqual(['orphanSweepDryRun'])
    expect(result.retry).toEqual([])
  })

  it('matches the IAM service name case-insensitively when the invoker list is absent', () => {
    const log = IAM_ONLY_LOG.replace(/Unable to set[\s\S]*?\n\nSome/, 'Some')
    const result = classifyDeployFailure(log)
    expect(result.ok).toBe(true)
    expect(result.invoker).toEqual(['orphanSweepDryRun'])
  })

  it('still fails closed for a failed function with no IAM or quota evidence', () => {
    const log = IAM_ONLY_LOG.replace('Functions deploy had errors with the following functions:\n', 'Functions deploy had errors with the following functions:\n\thrSubmit(asia-south1)\n')
    const result = classifyDeployFailure(log)
    expect(result.ok).toBe(false)
    expect(result.reasons.join(' ')).toContain('hrSubmit')
  })
})

describe('deploy-functions: batching and quota retry', () => {
  const names = Array.from({ length: 45 }, (_, i) => `fn${i}`)
  const run = async ({ plan = 'hosting:crm,functions', responses = [] }) => {
    const calls = []
    const sleeps = []
    const marked = []
    const queue = [...responses]
    let error
    try {
      await runDeploy({
        plan,
        manifestNames: names,
        deploy: async (only) => (calls.push(only), queue.shift() ?? { rc: 0, log: '' }),
        sleep: async (s) => sleeps.push(s),
        say: () => {},
        markInvoker: (n) => marked.push(...n),
        batchSize: 20,
        pauseS: 30,
        rounds: 3,
        waitS: 75,
      })
    } catch (e) {
      error = e
    }
    return { calls, sleeps, marked, error }
  }
  const quotaFail = (fn) => ({ rc: 1, log: `\u26a0  functions: Got "Quota Exceeded" error while trying to update projects/p/locations/r/functions/${fn}. Waiting to retry...\nFunctions deploy had errors with the following functions:\n\t${fn}(r)\n\nError: There was an error deploying functions:\n- Error Failed to update function ${fn} in region r` })

  it('chunks and plans: all functions in batches of 20, other targets last; explicit functions only those', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]])
    const all = planDeploy('hosting:crm,functions', names, 20)
    expect(all.batches.map((b) => b.length)).toEqual([20, 20, 5])
    expect(all.others).toEqual(['hosting:crm'])
    expect(planDeploy('functions:a,functions:b', names, 20).batches).toEqual([['a', 'b']])
    expect(planDeploy('hosting:crm', names, 20).batches).toEqual([])
  })

  it('deploys batches with a pause between them, then the other targets', async () => {
    const { calls, sleeps, error } = await run({})
    expect(error).toBeUndefined()
    expect(calls).toHaveLength(4)
    expect(calls[3]).toBe('hosting:crm')
    expect(sleeps).toEqual([30, 30])
  })

  it('waits and redeploys only the quota-failed function, then succeeds', async () => {
    const { calls, sleeps, error } = await run({ responses: [quotaFail('fn3')] })
    expect(error).toBeUndefined()
    expect(calls[3]).toBe('functions:fn3')
    expect(calls[4]).toBe('hosting:crm')
    expect(sleeps).toEqual([30, 30, 75])
  })

  it('gives up after 3 retry rounds', async () => {
    const { calls, error } = await run({ plan: 'functions:fn3', responses: [quotaFail('fn3'), quotaFail('fn3'), quotaFail('fn3'), quotaFail('fn3')] })
    expect(error?.rc).toBe(1)
    expect(calls).toHaveLength(4)
  })

  it('fails closed on a non-retryable error and deploys nothing after it', async () => {
    const { calls, error } = await run({ responses: [{ rc: 1, log: 'Error: Build failed' }] })
    expect(error?.rc).toBe(1)
    expect(calls).toHaveLength(1)
  })

  it('records tolerated invoker failures for open-callables and converge', async () => {
    const log = 'Error: There was an error deploying functions:\n- Error Failed to set invoker function fn1 in region r'
    const { marked, error } = await run({ responses: [{ rc: 1, log }] })
    expect(error).toBeUndefined()
    expect(marked).toEqual(['fn1'])
  })
})
