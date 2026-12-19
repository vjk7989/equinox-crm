import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const TOKEN = 'EAABsbCS1iHgBAKZC+tok/en=ZDZD'

const fake = vi.hoisted(() => {
  type Data = Record<string, any>
  const docs = new Map<string, Data>()
  const state = { n: 0, failAudit: 0, failNotify: 0, deleteOnPost: false }
  const snap = (path: string) => ({ exists: docs.has(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) })
  const merge = (path: string, data: Data) => docs.set(path, { ...docs.get(path), ...structuredClone(data) })
  const ref = (path: string) => ({
    path,
    update: async (data: Data) => { if (!docs.has(path)) throw new Error('NOT_FOUND: no document to update'); merge(path, data) },
    set: async (data: Data) => {
      if (path.startsWith('notifications/') && state.failNotify > 0) { state.failNotify--; throw new Error('notify write failed') }
      docs.set(path, structuredClone(data))
    },
  })
  const db = {
    doc: ref,
    collection: (col: string) => ({
      add: async (data: Data) => {
        if (col === 'meta_audit' && state.failAudit > 0) { state.failAudit--; throw new Error('audit write failed') }
        docs.set(`${col}/auto${++state.n}`, structuredClone(data))
      },
    }),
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
  return { docs, db, state }
})
const graphMock = vi.hoisted(() => vi.fn())

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => '__ts' } }))
vi.mock('firebase-functions/params', () => ({ defineSecret: () => ({ value: () => 'EAABsbCS1iHgBAKZC+tok/en=ZDZD' }) }))
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentUpdated: (_o: unknown, h: unknown) => h }))
vi.mock('./graphClient', async () => ({ ...(await vi.importActual<object>('./graphClient')), graph: graphMock }))

const { applyMetaChange, metaChangeApply } = await import('./metaChangeApply')
const { GraphError, graph: realGraph } = await vi.importActual<typeof import('./graphClient')>('./graphClient')

type Change = Parameters<typeof applyMetaChange>[1]
const budget: Change = { id: 'c1', kind: 'budget', level: 'campaign', objectId: '123', objectName: 'Spring', field: 'daily_budget', before: 1500, after: 2500, requestedBy: 'exec@x.com', approvedBy: 'boss@x.com', approvalId: 'a1', money: { dailyDelta: 1000, currency: 'INR', text: 't' } }
const statusChange: Change = { ...budget, kind: 'status', field: 'status', before: 'PAUSED', after: 'ACTIVE' }
const rows = (prefix: string) => [...fake.docs.entries()].filter(([p]) => p.startsWith(prefix))
const audits = () => rows('meta_audit/').map(([, d]) => d)
const notes = () => rows('notifications/')
const doc = () => fake.docs.get('meta_changes/c1')!
const seed = (status = 'approved') => fake.docs.set('meta_changes/c1', { status })
const posts = () => graphMock.mock.calls.filter(([, o]) => o.method === 'POST')
const gets = () => graphMock.mock.calls.filter(([, o]) => o.method === undefined || o.method === 'GET')
const run = (change: Change, token = TOKEN) => applyMetaChange(fake.db as never, change, token)
const liveThenOk = (live: Record<string, unknown>) => graphMock.mockResolvedValueOnce(live).mockResolvedValueOnce({ success: true })

beforeEach(() => {
  fake.docs.clear()
  fake.state.failAudit = 0
  fake.state.failNotify = 0
  graphMock.mockReset()
  seed()
})
afterEach(() => vi.unstubAllGlobals())

describe('trigger transitions', () => {
  const fire = (before: unknown, after: unknown, id = 'c1') =>
    (metaChangeApply as unknown as (e: unknown) => Promise<void>)({ data: { before: { data: () => before }, after: { data: () => after } }, params: { id } })

  it('approved -> approved does not re-fire', async () => {
    await fire({ ...budget, status: 'approved' }, { ...budget, status: 'approved' })
    expect(graphMock).not.toHaveBeenCalled()
    expect(doc().status).toBe('approved')
  })

  it('pending -> approved applies once with the secret token and id from params', async () => {
    liveThenOk({ daily_budget: '150000' })
    await fire({ ...budget, id: 'ignored', status: 'pending' }, { ...budget, id: 'ignored', status: 'approved' })
    expect(doc().status).toBe('applied')
    expect(posts()).toHaveLength(1)
    expect(posts()[0][1].token).toBe(TOKEN)
    expect(fake.docs.has('notifications/meta-change-c1-applied')).toBe(true)
  })

  it('rejected -> approved also fires (status moved into approved)', async () => {
    liveThenOk({ daily_budget: '150000' })
    await fire({ ...budget, status: 'rejected' }, { ...budget, status: 'approved' })
    expect(doc().status).toBe('applied')
  })

  it('approved -> applying does not fire', async () => {
    await fire({ ...budget, status: 'approved' }, { ...budget, status: 'applying' })
    expect(graphMock).not.toHaveBeenCalled()
  })

  it('missing before snapshot does nothing', async () => {
    await fire(undefined, { ...budget, status: 'approved' })
    expect(graphMock).not.toHaveBeenCalled()
  })

  it('missing after snapshot (deleted doc) does nothing', async () => {
    await fire({ ...budget, status: 'pending' }, undefined)
    expect(graphMock).not.toHaveBeenCalled()
  })

  it('event fires but the stored doc was already deleted: skipped, no Graph call', async () => {
    fake.docs.clear()
    await fire({ ...budget, status: 'pending' }, { ...budget, status: 'approved' })
    expect(graphMock).not.toHaveBeenCalled()
    expect(fake.docs.size).toBe(0)
  })

  it('event fires but the stored doc already moved on to applying: skipped', async () => {
    seed('applying')
    await fire({ ...budget, status: 'pending' }, { ...budget, status: 'approved' })
    expect(graphMock).not.toHaveBeenCalled()
  })

  it('event with a null data payload does nothing', async () => {
    await (metaChangeApply as unknown as (e: unknown) => Promise<void>)({ data: undefined, params: { id: 'c1' } })
    expect(graphMock).not.toHaveBeenCalled()
  })
})

describe('claim', () => {
  it.each(['pending', 'rejected', 'applying', 'applied', 'stale', 'failed', ''])('stored status %j is skipped', async status => {
    seed(status)
    expect(await run(budget)).toBe('skipped')
    expect(graphMock).not.toHaveBeenCalled()
    expect(doc().status).toBe(status)
  })

  it('doc missing: skipped', async () => {
    fake.docs.clear()
    expect(await run(budget)).toBe('skipped')
    expect(graphMock).not.toHaveBeenCalled()
  })

  it.each([2, 5])('%i concurrent calls make exactly one POST, one audit, one notification', async count => {
    graphMock.mockImplementation(async (_p: string, o: { method?: string }) => (o.method === 'POST' ? { success: true } : { daily_budget: '150000' }))
    const results = await Promise.all(Array.from({ length: count }, () => run(budget)))
    expect(results.filter(r => r === 'applied')).toHaveLength(1)
    expect(results.filter(r => r === 'skipped')).toHaveLength(count - 1)
    expect(posts()).toHaveLength(1)
    expect(gets()).toHaveLength(1)
    expect(audits()).toHaveLength(1)
    expect(notes()).toHaveLength(1)
  })

  it('re-running after applied is a no-op', async () => {
    liveThenOk({ daily_budget: '150000' })
    expect(await run(budget)).toBe('applied')
    expect(await run(budget)).toBe('skipped')
    expect(posts()).toHaveLength(1)
  })
})

describe('live value comparison', () => {
  it('reads the live value with GET <objectId>?fields=<field> before posting', async () => {
    liveThenOk({ daily_budget: '150000' })
    await run(budget)
    expect(graphMock.mock.calls[0]).toEqual(['123', expect.objectContaining({ token: TOKEN, query: { fields: 'daily_budget' } })])
    expect(graphMock.mock.calls[0][1].method).toBeUndefined()
  })

  it("live minor-unit string '150000' equals rupees before 1500", async () => {
    liveThenOk({ daily_budget: '150000' })
    expect(await run(budget)).toBe('applied')
    expect(posts()[0][1].body).toEqual({ daily_budget: '250000' })
  })

  it("live '1500' (rupees by mistake) is not equal to 1500 rupees: stale", async () => {
    graphMock.mockResolvedValueOnce({ daily_budget: '1500' })
    expect(await run(budget)).toBe('stale')
    expect(posts()).toHaveLength(0)
    expect(doc().error).toContain('now 15')
  })

  it('live as a number equals too', async () => {
    liveThenOk({ daily_budget: 150000 })
    expect(await run(budget)).toBe('applied')
  })

  it('live off by one paisa is stale', async () => {
    graphMock.mockResolvedValueOnce({ daily_budget: '150001' })
    expect(await run(budget)).toBe('stale')
  })

  it('fractional rupee before compares after rounding to minor', async () => {
    liveThenOk({ daily_budget: '199' })
    expect(await run({ ...budget, before: 1.99, after: 2.5 })).toBe('applied')
    expect(posts()[0][1].body).toEqual({ daily_budget: '250' })
  })

  it('stale error shows the live value in rupees, audit + notification written, no POST', async () => {
    graphMock.mockResolvedValueOnce({ daily_budget: '300000' })
    expect(await run(budget)).toBe('stale')
    expect(doc()).toMatchObject({ status: 'stale', error: 'Changed on Meta since the request (now 3000)' })
    expect(audits()).toEqual([expect.objectContaining({ result: 'stale', source: 'approval', changeId: 'c1' })])
    expect(fake.docs.get('notifications/meta-change-c1-stale')).toMatchObject({ toEmail: 'exec@x.com', kind: 'meta_change_applied', changeId: 'c1' })
    expect(posts()).toHaveLength(0)
  })

  it('live status in a different case counts as the same', async () => {
    liveThenOk({ status: 'paused' })
    expect(await run(statusChange)).toBe('applied')
    expect(posts()[0][1].body).toEqual({ status: 'ACTIVE' })
  })

  it('before status in lower case matches upper-case live', async () => {
    liveThenOk({ status: 'PAUSED' })
    expect(await run({ ...statusChange, before: 'paused' })).toBe('applied')
  })

  it('live budget field missing: stale, no POST', async () => {
    graphMock.mockResolvedValueOnce({ id: '123' })
    expect(await run(budget)).toBe('stale')
    expect(posts()).toHaveLength(0)
    expect(doc().error).toContain('not set')
  })

  it('live status field missing: stale, no POST', async () => {
    graphMock.mockResolvedValueOnce({})
    expect(await run(statusChange)).toBe('stale')
    expect(posts()).toHaveLength(0)
  })

  it('live budget null with a non-zero before: stale', async () => {
    graphMock.mockResolvedValueOnce({ daily_budget: null })
    expect(await run(budget)).toBe('stale')
    expect(posts()).toHaveLength(0)
  })

  it('live status null: stale', async () => {
    graphMock.mockResolvedValueOnce({ status: null })
    expect(await run(statusChange)).toBe('stale')
    expect(posts()).toHaveLength(0)
  })

  // Number(null) === 0, so a campaign with no daily_budget (e.g. budget on the ad sets) matches before 0.
  it('BUG: live budget null must not match before 0 (Number(null) === 0)', async () => {
    liveThenOk({ daily_budget: null })
    expect(await run({ ...budget, before: 0, after: 500 })).toBe('stale')
    expect(posts()).toHaveLength(0)
  })

  it('live budget empty string with before 0 is stale like null', async () => {
    liveThenOk({ daily_budget: '' })
    expect(await run({ ...budget, before: 0, after: 500 })).toBe('stale')
  })
})

describe('field mapping', () => {
  it('lifetime_budget reads and posts lifetime_budget in minor units', async () => {
    liveThenOk({ lifetime_budget: '1000000' })
    expect(await run({ ...budget, field: 'lifetime_budget', before: 10000, after: 12000 })).toBe('applied')
    expect(graphMock.mock.calls[0][1].query).toEqual({ fields: 'lifetime_budget' })
    expect(posts()[0][1].body).toEqual({ lifetime_budget: '1200000' })
  })

  it('status resume posts {status: ACTIVE} only, as a string not minor units', async () => {
    liveThenOk({ status: 'PAUSED' })
    await run(statusChange)
    expect(posts()).toEqual([['123', expect.objectContaining({ method: 'POST', token: TOKEN, body: { status: 'ACTIVE' } })]])
    expect(audits()[0]).toMatchObject({ action: 'status:status', before: 'PAUSED', after: 'ACTIVE', result: 'ok' })
  })

  it('publish kind on status field posts status', async () => {
    liveThenOk({ status: 'PAUSED' })
    expect(await run({ ...statusChange, kind: 'publish' })).toBe('applied')
    expect(audits()[0].action).toBe('publish:status')
  })

  it('budget POST body is a string', async () => {
    liveThenOk({ daily_budget: '150000' })
    await run(budget)
    expect(typeof posts()[0][1].body.daily_budget).toBe('string')
  })

  it('single POST, no retry option leaks through', async () => {
    liveThenOk({ daily_budget: '150000' })
    await run(budget)
    expect(posts()).toHaveLength(1)
    expect(graphMock).toHaveBeenCalledTimes(2)
  })

  // field !== 'status' is treated as a budget, so any other field is POSTed as a minor-unit amount.
  it('BUG: unknown field fails closed (no Graph call)', async () => {
    liveThenOk({ bid_amount: '150000' })
    const result = await run({ ...budget, field: 'bid_amount' as never })
    expect(posts()).toHaveLength(0)
    expect(result).toBe('failed')
  })

  it('BUG: unknown level fails closed (no Graph call)', async () => {
    liveThenOk({ daily_budget: '150000' })
    const result = await run({ ...budget, level: 'business' })
    expect(posts()).toHaveLength(0)
    expect(result).toBe('failed')
  })

  it.each(['act_1/campaigns', '123/adsets', '123?method=delete', '../me', '123#x'])('BUG: objectId %j (path injection) fails closed', async objectId => {
    liveThenOk({ daily_budget: '150000' })
    const result = await run({ ...budget, objectId })
    expect(graphMock).not.toHaveBeenCalled()
    expect(result).toBe('failed')
  })

  it("objectId with '/' fails closed before any request", async () => {
    const urls: string[] = []
    vi.stubGlobal('fetch', async (url: URL) => { urls.push(String(url)); return new Response(JSON.stringify({ daily_budget: '150000' }), { status: 200 }) })
    graphMock.mockImplementation(realGraph)
    expect(await run({ ...budget, objectId: 'act_1/campaigns' })).toBe('failed')
    expect(urls).toEqual([])
  })
})

describe('error handling', () => {
  it('POST timeout: failed, no retry (the change may have landed on Meta)', async () => {
    graphMock.mockResolvedValueOnce({ daily_budget: '150000' }).mockRejectedValueOnce(new GraphError('Graph request timed out', 0, 0, 0, 'timeout', true))
    expect(await run(budget)).toBe('failed')
    expect(posts()).toHaveLength(1)
    expect(doc()).toMatchObject({ status: 'failed', error: 'Unknown result: check Ads Manager. Graph request timed out' })
    expect(fake.docs.has('notifications/meta-change-c1-failed')).toBe(true)
  })

  it('POST network error thrown as a plain TypeError: failed, no retry', async () => {
    graphMock.mockResolvedValueOnce({ daily_budget: '150000' }).mockRejectedValueOnce(new TypeError('fetch failed'))
    expect(await run(budget)).toBe('failed')
    expect(posts()).toHaveLength(1)
    expect(doc().error).toBe('Unknown result: check Ads Manager. fetch failed')
  })

  it('real graph POST with fetch rejecting: exactly one fetch, failed', async () => {
    const calls: string[] = []
    vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
      calls.push(init.method ?? 'GET')
      if (init.method === 'POST') throw new TypeError(`connect ECONNRESET ${String(url)}`)
      return new Response(JSON.stringify({ daily_budget: '150000' }), { status: 200 })
    })
    graphMock.mockImplementation(realGraph)
    expect(await run(budget)).toBe('failed')
    expect(calls).toEqual(['GET', 'POST'])
    expect(JSON.stringify([...fake.docs.values()])).not.toContain('tok/en')
  })

  it('non-Error throw: failed with Unknown error', async () => {
    graphMock.mockResolvedValueOnce({ daily_budget: '150000' }).mockRejectedValueOnce('boom')
    expect(await run(budget)).toBe('failed')
    expect(doc().error).toBe('Unknown error')
  })

  it.each([
    [190, 'Error validating access token: Session has expired'],
    [100, 'Invalid parameter'],
  ])('GraphError %i on POST: failed, message kept, audit error', async (code, message) => {
    graphMock.mockResolvedValueOnce({ daily_budget: '150000' }).mockRejectedValueOnce(new GraphError(message, 400, code, 0, '', false))
    expect(await run(budget)).toBe('failed')
    expect(posts()).toHaveLength(1)
    expect(doc()).toMatchObject({ status: 'failed', error: message })
    expect(audits()[0]).toMatchObject({ result: 'error', error: message })
    expect(fake.docs.get('notifications/meta-change-c1-failed')!.title).toContain(message)
  })

  it('GraphError 190 on the live read: failed, no POST', async () => {
    graphMock.mockRejectedValueOnce(new GraphError('Invalid OAuth access token', 401, 190, 463, '', false))
    expect(await run(budget)).toBe('failed')
    expect(posts()).toHaveLength(0)
  })

  it('error message is truncated to 300 chars', async () => {
    graphMock.mockResolvedValueOnce({ daily_budget: '150000' }).mockRejectedValueOnce(new Error('x '.repeat(500)))
    await run(budget)
    expect(doc().error.length).toBe(300)
  })

  // finish() runs inside the try, so an audit failure after the POST lands in catch and flips the doc to 'failed'.
  it('BUG: audit write failure after a successful POST keeps status applied', async () => {
    liveThenOk({ daily_budget: '150000' })
    fake.state.failAudit = 1
    await run(budget).catch(() => undefined)
    expect(posts()).toHaveLength(1)
    expect(doc().status).toBe('applied')
  })

  it('audit write failure after POST: doc stays applied, notification still sent', async () => {
    liveThenOk({ daily_budget: '150000' })
    fake.state.failAudit = 1
    expect(await run(budget)).toBe('applied')
    expect(posts()).toHaveLength(1)
    expect(doc().status).toBe('applied')
    expect(fake.docs.has('notifications/meta-change-c1-applied')).toBe(true)
    expect(fake.docs.has('notifications/meta-change-c1-failed')).toBe(false)
  })

  it('audit store down for good after POST: resolves applied, one notification', async () => {
    liveThenOk({ daily_budget: '150000' })
    fake.state.failAudit = 99
    expect(await run(budget)).toBe('applied')
    expect(posts()).toHaveLength(1)
    expect(doc().status).toBe('applied')
    expect(notes()).toHaveLength(1)
  })

  it('BUG: notification write failure after a successful POST keeps status applied', async () => {
    liveThenOk({ daily_budget: '150000' })
    fake.state.failNotify = 1
    await run(budget).catch(() => undefined)
    expect(doc().status).toBe('applied')
    expect(audits()).toHaveLength(1)
  })

  it('notification write failure: doc stays applied with a single ok audit row', async () => {
    liveThenOk({ daily_budget: '150000' })
    fake.state.failNotify = 1
    expect(await run(budget)).toBe('applied')
    expect(doc().status).toBe('applied')
    expect(audits().map(a => a.result)).toEqual(['ok'])
    expect(posts()).toHaveLength(1)
  })

  it('doc deleted between claim and finish: rejects after the POST, no audit', async () => {
    graphMock.mockResolvedValueOnce({ daily_budget: '150000' }).mockImplementationOnce(async () => { fake.docs.delete('meta_changes/c1'); return {} })
    await expect(run(budget)).rejects.toThrow('NOT_FOUND')
    expect(posts()).toHaveLength(1)
    expect(audits()).toHaveLength(0)
  })
})

describe('data handling', () => {
  // toMinor(NaN) is NaN and String(NaN) is 'NaN': it is POSTed to Meta as the budget.
  it.each([Number.NaN, 'abc', ''])('BUG: invalid after %j fails closed, no POST', async after => {
    liveThenOk({ daily_budget: '150000' })
    const result = await run({ ...budget, after: after as never })
    expect(posts()).toHaveLength(0)
    expect(result).toBe('failed')
  })

  it('after NaN fails closed with no POST', async () => {
    liveThenOk({ daily_budget: '150000' })
    expect(await run({ ...budget, after: Number.NaN })).toBe('failed')
    expect(posts()).toHaveLength(0)
  })

  it("numeric string after '2500' is converted", async () => {
    liveThenOk({ daily_budget: '150000' })
    expect(await run({ ...budget, after: '2500' })).toBe('applied')
    expect(posts()[0][1].body).toEqual({ daily_budget: '250000' })
  })

  it("numeric string before '1500' is converted", async () => {
    liveThenOk({ daily_budget: '150000' })
    expect(await run({ ...budget, before: '1500' })).toBe('applied')
  })

  it('before NaN never matches: stale, no POST', async () => {
    graphMock.mockResolvedValueOnce({ daily_budget: '150000' })
    expect(await run({ ...budget, before: Number.NaN })).toBe('stale')
    expect(posts()).toHaveLength(0)
  })

  it('currencyOffset defaults to 100 when undefined', async () => {
    liveThenOk({ daily_budget: '150000' })
    expect(await run({ ...budget, currencyOffset: undefined })).toBe('applied')
  })

  it('currencyOffset 1 (zero-decimal currency) posts the whole amount', async () => {
    liveThenOk({ daily_budget: '1500' })
    expect(await run({ ...budget, currencyOffset: 1 })).toBe('applied')
    expect(posts()[0][1].body).toEqual({ daily_budget: '2500' })
  })

  it('currencyOffset 0 fails closed, no POST', async () => {
    graphMock.mockResolvedValueOnce({ daily_budget: '150000' })
    expect(await run({ ...budget, currencyOffset: 0 })).toBe('failed')
    expect(posts()).toHaveLength(0)
  })

  // offset 0 makes every amount 0, so a live '0' "matches" and the after is posted as '0'.
  it('BUG: currencyOffset 0 fails closed even when live is 0', async () => {
    liveThenOk({ daily_budget: '0' })
    await run({ ...budget, currencyOffset: 0 })
    expect(posts()).toHaveLength(0)
  })

  it('currencyOffset NaN fails closed, no POST', async () => {
    graphMock.mockResolvedValueOnce({ daily_budget: '150000' })
    expect(await run({ ...budget, currencyOffset: Number.NaN })).toBe('failed')
    expect(posts()).toHaveLength(0)
    expect(doc().error).toContain('currency offset')
  })

  it('an invalid currencyOffset fails closed even for a status change', async () => {
    liveThenOk({ status: 'PAUSED' })
    expect(await run({ ...statusChange, currencyOffset: 0 })).toBe('failed')
    expect(posts()).toHaveLength(0)
  })

  it('requestedBy empty: still applies, notification has empty toEmail, audit by falls back to approver', async () => {
    liveThenOk({ daily_budget: '150000' })
    expect(await run({ ...budget, requestedBy: '' })).toBe('applied')
    expect(fake.docs.get('notifications/meta-change-c1-applied')!.toEmail).toBe('')
    expect(audits()[0].by).toBe('boss@x.com')
  })

  it('no approvedBy: audit by is the requester', async () => {
    liveThenOk({ daily_budget: '150000' })
    await run({ ...budget, approvedBy: undefined })
    expect(audits()[0].by).toBe('exec@x.com')
  })

  it('very long objectName: applies, title name is capped at 200 characters', async () => {
    const objectName = 'Spring sale '.repeat(2000)
    liveThenOk({ daily_budget: '150000' })
    expect(await run({ ...budget, objectName })).toBe('applied')
    const note = fake.docs.get('notifications/meta-change-c1-applied')!
    expect(note.title).toBe(`Meta change applied to ${objectName.slice(0, 200)}`)
  })

  it('missing objectName: label falls back to objectId', async () => {
    liveThenOk({ daily_budget: '150000' })
    await run({ ...budget, objectName: undefined })
    expect(fake.docs.get('notifications/meta-change-c1-applied')!.title).toBe('Meta change applied to 123')
  })

  it('notification doc id and shape', async () => {
    liveThenOk({ daily_budget: '150000' })
    await run(budget)
    expect(notes().map(([p]) => p)).toEqual(['notifications/meta-change-c1-applied'])
    expect(notes()[0][1]).toMatchObject({ toEmail: 'exec@x.com', kind: 'meta_change_applied', leadId: '', changeId: 'c1', read: false })
  })
})

describe('token never leaks', () => {
  const allText = () => JSON.stringify([...fake.docs.entries()])
  const forms = [TOKEN, encodeURIComponent(TOKEN), 'EAABsbCS1iHgBAKZC', 'tok/en=ZDZD']

  it.each([
    ['raw', `Bad request for token ${TOKEN}`],
    ['url-encoded', `GET https://graph.facebook.com/v23.0/123?access_token=${encodeURIComponent(TOKEN)}&fields=x failed`],
    ['form-encoded', `token=${new URLSearchParams({ t: TOKEN }).toString().slice(2)}`],
  ])('%s token in a POST error is scrubbed from doc, audit and notification', async (_name, message) => {
    const logs = [vi.spyOn(console, 'log'), vi.spyOn(console, 'error'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'info')]
    graphMock.mockResolvedValueOnce({ daily_budget: '150000' }).mockRejectedValueOnce(new GraphError(message, 400, 100, 0, '', false))
    expect(await run(budget)).toBe('failed')
    for (const form of forms) expect(allText()).not.toContain(form)
    for (const spy of logs) {
      for (const form of forms) expect(JSON.stringify(spy.mock.calls)).not.toContain(form)
      spy.mockRestore()
    }
  })

  it('token in a live-read error is scrubbed', async () => {
    graphMock.mockRejectedValueOnce(new Error(`oops ${TOKEN}`))
    await run(budget)
    for (const form of forms) expect(allText()).not.toContain(form)
  })

  it('token near the 300-char cut is scrubbed before truncation', async () => {
    graphMock.mockResolvedValueOnce({ daily_budget: '150000' }).mockRejectedValueOnce(new Error(`${'x'.repeat(290)}${TOKEN}`))
    await run(budget)
    expect(allText()).not.toContain('EAABsbCS')
  })

  it('success path writes no token anywhere', async () => {
    liveThenOk({ daily_budget: '150000' })
    await run(budget)
    for (const form of forms) expect(allText()).not.toContain(form)
  })

  it('end-to-end with the real graph client: token in fetch error URL is scrubbed', async () => {
    vi.stubGlobal('fetch', async (url: URL) => { throw new TypeError(`request to ${String(url)} failed`) })
    graphMock.mockImplementation(realGraph)
    expect(await run(budget)).toBe('failed')
    for (const form of forms) expect(allText()).not.toContain(form)
  })
})
