import { existsSync, readFileSync, rmSync } from 'node:fs'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { MAX_BATCH, chunk, createClient, mergeOverlay, parseArgs, runMigration, setWrite } from '../lib.mjs'

// C1 edge cases: dry-run default, backup gate, marker, batch limit, overlay merge, reports.
const written = []
afterAll(() => { for (const file of written) if (existsSync(file)) rmSync(file) })
const track = result => { written.push(result.file); return result }

const fakeClient = (marker = null) => ({ get: vi.fn(async () => marker), commit: vi.fn(async () => {}) })
const planOf = (writes = [setWrite('crm_leads/a', { a: 1 })], report = { rows: writes.length }) => vi.fn(async () => ({ report, writes }))

describe('parseArgs edges', () => {
  it('backup must be gs://bucket/<path>: bucket alone, other schemes and blanks are refused', () => {
    for (const backup of ['gs://bucket', 'gs://bucket/', 'gs:///x', 's3://b/x', 'gs://b /x', '']) {
      expect(() => parseArgs(['--apply', `--backup=${backup}`]), backup).toThrow(/backup/)
    }
  })
  it('flag order does not matter', () => {
    expect(parseArgs(['--backup=gs://b/p', '--apply'])).toMatchObject({ apply: true, dryRun: false, backup: 'gs://b/p' })
  })
  it('--force alone stays a dry-run', () => {
    expect(parseArgs(['--force'])).toMatchObject({ apply: false, dryRun: true, force: true })
  })
})

describe('chunk boundaries', () => {
  it('399, 400 and 401 items', () => {
    expect(chunk(Array(399).fill(0)).map(c => c.length)).toEqual([399])
    expect(chunk(Array(400).fill(0)).map(c => c.length)).toEqual([400])
    expect(chunk(Array(401).fill(0)).map(c => c.length)).toEqual([400, 1])
  })
  it('empty input gives no batches; size 0 is refused', () => {
    expect(chunk([])).toEqual([])
    expect(() => chunk([1], 0)).toThrow()
    expect(MAX_BATCH).toBe(400)
  })
})

describe('createClient.commit', () => {
  it('sends at most 400 writes per commit request', async () => {
    const request = vi.fn(async () => ({}))
    const writes = Array.from({ length: 801 }, (_, i) => setWrite(`crm_leads/l${i}`, { i }))
    await createClient(request).commit(writes)
    expect(request.mock.calls.map(([, , body]) => body.writes.length)).toEqual([400, 400, 1])
    for (const [method, url] of request.mock.calls) {
      expect(method).toBe('POST')
      expect(url).toMatch(/documents:commit$/)
    }
  })
  it('no writes -> no request', async () => {
    const request = vi.fn(async () => ({}))
    await createClient(request).commit([])
    expect(request).not.toHaveBeenCalled()
  })
  it('get of a missing document (404 -> null) is null, so the marker gate lets the run proceed', async () => {
    expect(await createClient(async () => null).get('migrations/m9')).toBeNull()
  })
})

describe('mergeOverlay edges', () => {
  const seed = [{ id: 'a', name: 'A', tags: { x: 1, y: 2 } }, { id: 'b', name: 'B' }]
  it('updated is a shallow merge: a nested object is replaced, not deep-merged', () => {
    const out = mergeOverlay(seed, { updated: { a: { tags: { x: 9 } } } })
    expect(out[0]).toEqual({ id: 'a', name: 'A', tags: { x: 9 } })
  })
  it('an update for an id that is not in the seed adds nothing', () => {
    expect(mergeOverlay(seed, { updated: { ghost: { name: 'G' } } })).toEqual(seed)
  })
  it('does not mutate the seed', () => {
    const copy = structuredClone(seed)
    mergeOverlay(seed, { updated: { a: { name: 'A2' } }, removed: ['b'], added: [{ id: 'n' }] })
    expect(seed).toEqual(copy)
  })
  it('added rows keep their order ahead of the seed; a numeric added id is matched against removed as a string', () => {
    const out = mergeOverlay(seed, { added: [{ id: 'n1' }, { id: 7 }, { id: 'n2' }], removed: ['7'] })
    expect(out.map(row => row.id)).toEqual(['n1', 'n2', 'a', 'b'])
  })
  it('empty seed and empty overlay', () => {
    expect(mergeOverlay([], {})).toEqual([])
    expect(mergeOverlay([], { added: [{ id: 'x' }] })).toEqual([{ id: 'x' }])
  })
})

describe('runMigration edges', () => {
  it('dry-run writes a JSON report with mode, writeCount and the plan report, and never verifies a backup', async () => {
    const run = vi.fn(() => 'gs://b/x/a')
    const client = fakeClient()
    const result = track(await runMigration('coo2-dry', [], planOf(), { client, run }))
    expect(run).not.toHaveBeenCalled()
    expect(client.get).not.toHaveBeenCalled()
    const report = JSON.parse(readFileSync(result.file, 'utf8'))
    expect(report).toMatchObject({ id: 'coo2-dry', mode: 'dry-run', writeCount: 1, rows: 1 })
  })
  it('a failed backup check stops before the marker is read or anything is written', async () => {
    const client = fakeClient()
    await expect(runMigration('coo2-nb', ['--apply', '--backup=gs://b/x'], planOf(), { client, run: () => '' })).rejects.toThrow(/empty/)
    expect(client.get).not.toHaveBeenCalled()
    expect(client.commit).not.toHaveBeenCalled()
  })
  it('apply checks exactly the given backup path', async () => {
    const run = vi.fn(() => 'gs://b/pre-m0-1/x')
    track(await runMigration('coo2-path', ['--apply', '--backup=gs://b/pre-m0-1'], planOf(), { client: fakeClient(), run }))
    expect(run).toHaveBeenCalledWith(['storage', 'ls', 'gs://b/pre-m0-1'])
  })
  it('apply writes data first, then migrations/{id} marker with backup and count', async () => {
    const client = fakeClient()
    const writes = [setWrite('crm_leads/a', { a: 1 }), setWrite('crm_leads/b', { b: 2 })]
    const result = track(await runMigration('coo2-ok', ['--apply', '--backup=gs://b/x'], planOf(writes), { client, run: () => 'x' }))
    expect(result.applied).toBe(true)
    expect(client.commit.mock.calls[0][0]).toEqual(writes)
    const markerWrite = client.commit.mock.calls[1][0][0]
    expect(markerWrite.update.name).toMatch(/documents\/migrations\/coo2-ok$/)
    expect(markerWrite.update.fields).toMatchObject({ id: { stringValue: 'coo2-ok' }, backup: { stringValue: 'gs://b/x' }, writeCount: { integerValue: '2' } })
    expect(JSON.parse(readFileSync(result.file, 'utf8'))).toMatchObject({ mode: 'apply', backup: 'gs://b/x' })
  })
  it('a skipped second apply still writes a report saying why', async () => {
    const result = track(await runMigration('coo2-skip', ['--apply', '--backup=gs://b/x'], planOf(), { client: fakeClient({ id: 'coo2-skip' }), run: () => 'x' }))
    expect(result.applied).toBe(false)
    expect(JSON.parse(readFileSync(result.file, 'utf8'))).toMatchObject({ skipped: 'already applied' })
  })
  it('a commit failure leaves no marker, so a re-run is not skipped', async () => {
    const client = fakeClient()
    client.commit.mockRejectedValueOnce(new Error('boom'))
    await expect(runMigration('coo2-fail', ['--apply', '--backup=gs://b/x'], planOf(), { client, run: () => 'x' })).rejects.toThrow('boom')
    expect(client.commit).toHaveBeenCalledTimes(1)
  })
  it('a plan with no writes still applies and records the marker', async () => {
    const client = fakeClient()
    track(await runMigration('coo2-empty', ['--apply', '--backup=gs://b/x'], planOf([]), { client, run: () => 'x' }))
    expect(client.commit).toHaveBeenCalledTimes(2)
    expect(client.commit.mock.calls[0][0]).toEqual([])
  })
  it('invalid argv throws before the plan is built', async () => {
    const plan = planOf()
    await expect(runMigration('coo2-bad', ['--apply'], plan, { client: fakeClient() })).rejects.toThrow(/backup/)
    expect(plan).not.toHaveBeenCalled()
  })
})
