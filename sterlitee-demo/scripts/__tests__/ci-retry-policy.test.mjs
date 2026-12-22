import { describe, expect, it } from 'vitest'
import { retryPolicyNames, runDeploy } from '../../../ci/deploy-functions.mjs'

// As firebase-tools prints it in CI (run 51042229589), colour codes included.
const refusal = names => `\x1b[33m\x1b[1m⚠  functions:\x1b[22m\x1b[39m The following functions will newly be retried in case of failure: \x1b[1m${names.map(name => `${name}(asia-south1)`).join(', ')}\x1b[22m. Retried executions are billed as any other execution, and functions are retried repeatedly until they either successfully execute or the maximum retry period has elapsed.\n\n\x1b[1m\x1b[31mError:\x1b[39m\x1b[22m Pass the --force option to deploy functions with a failure policy\n`
const run = async (plan, reply) => {
  const calls = []
  const deploy = async (only, options) => { calls.push([only, options?.force === true]); return reply(only, options?.force === true) }
  const result = await runDeploy({ plan, manifestNames: [], deploy, sleep: async () => undefined, say: () => undefined, markInvoker: () => undefined }).then(() => 'ok', error => error.message)
  return { calls, result }
}

describe('functions that newly retry on failure', () => {
  it('forces only the functions the tool named, after deploying the rest normally', async () => {
    const { calls, result } = await run('functions:a,functions:b,functions:c,firestore:rules', (only, force) => (only.includes('functions:b') && !force ? { rc: 1, log: refusal(['b']) } : { rc: 0, log: '' }))
    expect(result).toBe('ok')
    expect(calls).toEqual([['functions:a,functions:b,functions:c', false], ['functions:a,functions:c', false], ['functions:b', true], ['firestore:rules', false]])
  })
  it('handles a batch where every function is named', async () => {
    const { calls } = await run('functions:a,functions:b', (_, force) => (force ? { rc: 0, log: '' } : { rc: 1, log: refusal(['a', 'b']) }))
    expect(calls).toEqual([['functions:a,functions:b', false], ['functions:a,functions:b', true]])
  })
  it('never forces another refusal, such as a cost increase or a deletion', async () => {
    for (const log of ['Error: Pass the --force option to deploy functions that increase the minimum bill\n', 'Error: The following functions are found in your project but do not exist in your local source code\n']) {
      const { calls, result } = await run('functions:a,firestore:rules', () => ({ rc: 1, log }))
      expect(result).toBe('deploy failed')
      expect(calls).toEqual([['functions:a', false]])
    }
  })
  it('stops when the forced deploy fails, before rules and hosting', async () => {
    const { calls, result } = await run('functions:a,hosting:crm', (_, force) => ({ rc: 1, log: force ? 'Error: build failed\n' : refusal(['a']) }))
    expect(result).toBe('deploy failed')
    expect(calls).toHaveLength(2)
  })
  it('ignores names that are not in the batch', () => expect(retryPolicyNames(refusal(['a', 'other']), ['a', 'b'])).toEqual(['a']))
})
