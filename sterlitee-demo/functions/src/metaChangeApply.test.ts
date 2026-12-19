import { beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => {
  type Data = Record<string, any>
  const docs = new Map<string, Data>()
  const state = { n: 0 }
  const snap = (path: string) => ({ exists: docs.has(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) })
  const merge = (path: string, data: Data) => docs.set(path, { ...docs.get(path), ...structuredClone(data) })
  const ref = (path: string) => ({
    path,
    update: async (data: Data) => { if (!docs.has(path)) throw new Error('missing'); merge(path, data) },
    set: async (data: Data) => { docs.set(path, structuredClone(data)) },
  })
  const db = {
    doc: ref,
    collection: (col: string) => ({ add: async (data: Data) => { docs.set(`${col}/auto${++state.n}`, structuredClone(data)) } }),
    // Serialised like Firestore contention: reads and writes of one callback never interleave.
    runTransaction: (() => {
      let chain: Promise<unknown> = Promise.resolve()
      return (fn: (t: unknown) => Promise<unknown>) => {
        const run = chain.then(async () => {
          const ops: [string, Data][] = []
          const result = await fn({ get: async (r: { path: string }) => snap(r.path), update: (r: { path: string }, d: Data) => ops.push([r.path, d]) })
          ops.forEach(([p, d]) => merge(p, d))
          return result
        })
        chain = run.catch(() => undefined)
        return run
      }
    })(),
  }
  return { docs, db }
})
const graphMock = vi.hoisted(() => vi.fn())

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => '__ts' } }))
vi.mock('firebase-functions/params', () => ({ defineSecret: () => ({ value: () => 'EAAsecrettoken123456' }) }))
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentUpdated: (_o: unknown, h: unknown) => h }))
vi.mock('./graphClient', async () => ({ ...(await vi.importActual<object>('./graphClient')), graph: graphMock }))

const { applyMetaChange, metaChangeApply } = await import('./metaChangeApply')
const { GraphError } = await import('./graphClient')

const budget = { id: 'c1', kind: 'budget' as const, level: 'campaign', objectId: '123', objectName: 'Spring', field: 'daily_budget' as const, before: 1000, after: 2500, requestedBy: 'exec@x.com', approvedBy: 'boss@x.com', approvalId: 'a1', money: { dailyDelta: 1500, currency: 'INR', text: 't' } }
const audits = () => [...fake.docs.entries()].filter(([p]) => p.startsWith('meta_audit/')).map(([, d]) => d)
const notes = () => [...fake.docs.entries()].filter(([p]) => p.startsWith('notifications/')).map(([, d]) => d)
const seed = (status = 'approved') => fake.docs.set('meta_changes/c1', { status })
const posts = () => graphMock.mock.calls.filter(([, o]) => o.method === 'POST')

beforeEach(() => {
  fake.docs.clear()
  graphMock.mockReset()
  seed()
})

describe('applyMetaChange', () => {
  it('applies a budget: one POST in minor units, applied, audited, notified', async () => {
    graphMock.mockResolvedValueOnce({ daily_budget: '100000' }).mockResolvedValueOnce({ success: true })
    expect(await applyMetaChange(fake.db as never, budget, 'tok')).toBe('applied')
    expect(posts()).toHaveLength(1)
    expect(posts()[0]).toEqual(['123', expect.objectContaining({ method: 'POST', body: { daily_budget: '250000' } })])
    expect(fake.docs.get('meta_changes/c1')!.status).toBe('applied')
    expect(audits()[0]).toMatchObject({ source: 'approval', result: 'ok', changeId: 'c1', approvalId: 'a1', objectId: '123' })
    expect(notes()[0]).toMatchObject({ toEmail: 'exec@x.com', kind: 'meta_change_applied', read: false })
  })

  it('status change posts the status', async () => {
    graphMock.mockResolvedValueOnce({ status: 'paused' }).mockResolvedValueOnce({ success: true })
    const change = { ...budget, kind: 'status' as const, field: 'status' as const, before: 'PAUSED', after: 'ACTIVE' }
    expect(await applyMetaChange(fake.db as never, change, 'tok')).toBe('applied')
    expect(posts()[0][1].body).toEqual({ status: 'ACTIVE' })
  })

  it('lifetime budget posts lifetime_budget minor amount', async () => {
    graphMock.mockResolvedValueOnce({ lifetime_budget: '500000' }).mockResolvedValueOnce({})
    const change = { ...budget, field: 'lifetime_budget' as const, before: 5000, after: 6000 }
    await applyMetaChange(fake.db as never, change, 'tok')
    expect(posts()[0][1].body).toEqual({ lifetime_budget: '600000' })
  })

  it('stale: live differs from before, nothing written to Meta', async () => {
    graphMock.mockResolvedValueOnce({ daily_budget: '300000' })
    expect(await applyMetaChange(fake.db as never, budget, 'tok')).toBe('stale')
    expect(posts()).toHaveLength(0)
    expect(fake.docs.get('meta_changes/c1')!.status).toBe('stale')
    expect(audits()[0]).toMatchObject({ result: 'stale', source: 'approval' })
    expect(notes()[0].toEmail).toBe('exec@x.com')
  })

  it('GraphError on POST: failed with scrubbed message, no retry', async () => {
    graphMock.mockResolvedValueOnce({ daily_budget: '100000' }).mockRejectedValueOnce(new GraphError('Bad EAAsecrettoken123456 request', 400, 100, 0, '', false))
    expect(await applyMetaChange(fake.db as never, budget, 'EAAsecrettoken123456')).toBe('failed')
    expect(posts()).toHaveLength(1)
    const row = fake.docs.get('meta_changes/c1')!
    expect(row.status).toBe('failed')
    expect(JSON.stringify([row, audits(), notes()])).not.toContain('EAAsecrettoken123456')
    expect(audits()[0]).toMatchObject({ result: 'error' })
  })

  it('GraphError on the live read: failed, no POST', async () => {
    graphMock.mockRejectedValueOnce(new GraphError('nope', 500, 1, 0, '', true))
    expect(await applyMetaChange(fake.db as never, budget, 'tok')).toBe('failed')
    expect(posts()).toHaveLength(0)
  })

  it('concurrent runs apply exactly once', async () => {
    graphMock.mockResolvedValue({ daily_budget: '100000' })
    const results = await Promise.all([applyMetaChange(fake.db as never, budget, 'tok'), applyMetaChange(fake.db as never, budget, 'tok')])
    expect(results.sort()).toEqual(['applied', 'skipped'])
    expect(posts()).toHaveLength(1)
    expect(audits()).toHaveLength(1)
  })

  it('does not notify a system requester', async () => {
    graphMock.mockResolvedValueOnce({ daily_budget: '100000' }).mockResolvedValueOnce({})
    expect(await applyMetaChange(fake.db as never, { ...budget, requestedBy: 'system:spend-watch', source: 'auto-pause' }, 'tok')).toBe('applied')
    expect(notes()).toHaveLength(0)
    expect(audits()[0]).toMatchObject({ source: 'auto-pause' })
  })

  it('does nothing when the change is not approved', async () => {
    seed('pending')
    expect(await applyMetaChange(fake.db as never, budget, 'tok')).toBe('skipped')
    expect(graphMock).not.toHaveBeenCalled()
  })
})

describe('metaChangeApply trigger', () => {
  const fire = (before: unknown, after: unknown) => (metaChangeApply as unknown as (e: unknown) => Promise<void>)({ data: { before: { data: () => before }, after: { data: () => after } }, params: { id: 'c1' } })

  it('applies when status becomes approved', async () => {
    graphMock.mockResolvedValueOnce({ daily_budget: '100000' }).mockResolvedValueOnce({})
    await fire({ ...budget, status: 'pending' }, { ...budget, status: 'approved' })
    expect(fake.docs.get('meta_changes/c1')!.status).toBe('applied')
  })

  it('ignores other transitions', async () => {
    await fire({ ...budget, status: 'approved' }, { ...budget, status: 'applying' })
    await fire({ ...budget, status: 'approved' }, { ...budget, status: 'approved' })
    await fire({ ...budget, status: 'pending' }, { ...budget, status: 'rejected' })
    expect(graphMock).not.toHaveBeenCalled()
  })
})
