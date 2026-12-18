import { readdirSync, rmSync } from 'node:fs'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { chunk, fromFields, mergeOverlay, parseArgs, reportPath, runMigration, setWrite, shouldRun, toFields, verifyBackup } from '../lib.mjs'

describe('parseArgs', () => {
  it('defaults to dry-run', () => expect(parseArgs([])).toMatchObject({ apply: false, dryRun: true, force: false }))
  it('apply needs a gs:// backup', () => {
    expect(() => parseArgs(['--apply'])).toThrow(/backup/)
    expect(() => parseArgs(['--apply', '--backup=/tmp/x'])).toThrow(/backup/)
    expect(parseArgs(['--apply', '--backup=gs://b/pre-x', '--force'])).toMatchObject({ apply: true, dryRun: false, force: true, backup: 'gs://b/pre-x' })
  })
  it('rejects stray backup and unknown flags', () => {
    expect(() => parseArgs(['--backup=gs://b/x'])).toThrow()
    expect(() => parseArgs(['--nope'])).toThrow(/Unknown/)
  })
})

describe('verifyBackup', () => {
  it('passes when gcloud lists something', () => expect(() => verifyBackup('gs://b/x', () => 'gs://b/x/a')).not.toThrow())
  it('throws when missing or empty', () => {
    expect(() => verifyBackup('gs://b/x', () => { throw new Error('404') })).toThrow(/not found/)
    expect(() => verifyBackup('gs://b/x', () => '')).toThrow(/empty/)
  })
})

describe('helpers', () => {
  it('chunks to at most 400', () => {
    expect(chunk(Array.from({ length: 900 }, (_, i) => i)).map(c => c.length)).toEqual([400, 400, 100])
    expect(() => chunk([1], 401)).toThrow()
  })
  it('report path has id and timestamp', () => expect(reportPath('m0', new Date('2026-12-18T10:00:00Z')).replace(/\\/g, '/')).toMatch(/reports\/m0-2026-12-18T10-00-00-000Z\.json$/))
  it('marker gate', () => {
    expect(shouldRun(null, false)).toBe(true)
    expect(shouldRun({ id: 'm0' }, false)).toBe(false)
    expect(shouldRun({ id: 'm0' }, true)).toBe(true)
  })
  it('round-trips REST fields', () => {
    const data = { a: 'x', n: 3, f: 1.5, b: true, l: [1, 'y'], m: { z: null } }
    expect(fromFields(toFields(data))).toEqual(data)
  })
})

describe('mergeOverlay', () => {
  const seed = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }]
  it('is the seed when there is no overlay', () => expect(mergeOverlay(seed, undefined)).toEqual(seed))
  it('applies removed, updated, then puts added first', () => {
    const out = mergeOverlay(seed, { added: [{ id: 'n', name: 'N' }, { id: 'a', name: 'dead' }], updated: { b: { name: 'B2' }, a: { name: 'x' } }, removed: ['a'] })
    expect(out).toEqual([{ id: 'n', name: 'N' }, { id: 'b', name: 'B2' }, { id: 'c', name: 'C' }])
  })
})

describe('runMigration', () => {
  afterAll(() => {
    const dir = new URL('../reports/', import.meta.url)
    for (const f of readdirSync(dir)) if (f.startsWith('test-')) rmSync(new URL(f, dir))
  })
  const mk = (marker = null) => {
    const client = { get: vi.fn(async () => marker), commit: vi.fn(async () => {}) }
    return client
  }
  const plan = async () => ({ report: { n: 1 }, writes: [setWrite('crm_leads/x', { a: 1 })] })
  it('dry-run never commits', async () => {
    const client = mk()
    const r = await runMigration('test-dry', [], plan, { client })
    expect(r.applied).toBe(false)
    expect(client.commit).not.toHaveBeenCalled()
  })
  it('apply commits and writes the marker; second apply is a no-op unless forced', async () => {
    const run = () => 'gs://b/x/a'
    const first = mk()
    expect((await runMigration('test-apply', ['--apply', '--backup=gs://b/x'], plan, { client: first, run })).applied).toBe(true)
    expect(first.commit).toHaveBeenCalledTimes(2)
    const second = mk({ id: 'test-apply' })
    expect((await runMigration('test-apply', ['--apply', '--backup=gs://b/x'], plan, { client: second, run })).applied).toBe(false)
    expect(second.commit).not.toHaveBeenCalled()
    expect((await runMigration('test-apply', ['--apply', '--backup=gs://b/x', '--force'], plan, { client: second, run })).applied).toBe(true)
  })
  it('apply refuses when backup missing', async () => {
    await expect(runMigration('test-nb', ['--apply', '--backup=gs://b/x'], plan, { client: mk(), run: () => { throw new Error('x') } })).rejects.toThrow(/not found/)
  })
})
