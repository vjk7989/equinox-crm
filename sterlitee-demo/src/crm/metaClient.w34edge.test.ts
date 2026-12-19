import { beforeEach, describe, expect, it, vi } from 'vitest'

const callable = vi.fn()
vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn(() => callable) }))
vi.mock('../firebase', () => ({ functions: {} }))

import { httpsCallable } from 'firebase/functions'
import { backfillPage, friendlyMetaError, listForms, retryLead, runBackfill, subscribePage, type BackfillPage } from './metaClient'

const page = (over: Partial<BackfillPage> = {}): BackfillPage => ({ created: 0, duplicate: 0, skipped: 0, failed: 0, seen: 0, ...over })

describe('metaAdmin callable wrappers (contract with functions/src/metaAdmin.ts)', () => {
  beforeEach(() => { callable.mockReset(); vi.mocked(httpsCallable).mockClear() })

  it('listForms sends action listForms and unwraps forms', async () => {
    callable.mockResolvedValue({ data: { forms: [{ id: '1', name: 'F', status: 'ACTIVE', questions: [] }] } })
    expect(await listForms()).toEqual([{ id: '1', name: 'F', status: 'ACTIVE', questions: [] }])
    expect(vi.mocked(httpsCallable).mock.calls[0][1]).toBe('metaAdmin')
    expect(callable).toHaveBeenCalledWith({ action: 'listForms' })
  })
  it('retryLead sends the leadgenId and unwraps outcome', async () => {
    callable.mockResolvedValue({ data: { outcome: 'created' } })
    expect(await retryLead('123')).toBe('created')
    expect(callable).toHaveBeenCalledWith({ action: 'retry', leadgenId: '123' })
  })
  it('subscribePage sends action subscribePage', async () => {
    callable.mockResolvedValue({ data: { subscribed: true } })
    expect(await subscribePage()).toEqual({ subscribed: true })
    expect(callable).toHaveBeenCalledWith({ action: 'subscribePage' })
  })
  it('backfillPage omits cursor when absent or empty, includes it otherwise', async () => {
    callable.mockResolvedValue({ data: page() })
    await backfillPage('9', '2026-01-01', true)
    await backfillPage('9', '2026-01-01', false, '')
    await backfillPage('9', '2026-01-01', false, 'abc')
    expect(callable.mock.calls[0][0]).toEqual({ action: 'backfill', formId: '9', since: '2026-01-01', dryRun: true })
    expect(callable.mock.calls[1][0]).not.toHaveProperty('cursor')
    expect(callable.mock.calls[2][0]).toEqual({ action: 'backfill', formId: '9', since: '2026-01-01', dryRun: false, cursor: 'abc' })
  })
  it('a rejected callable propagates to the caller (Retry / Forms error path)', async () => {
    callable.mockRejectedValue({ code: 'functions/permission-denied', message: 'Not permitted' })
    await expect(retryLead('1')).rejects.toMatchObject({ code: 'functions/permission-denied' })
  })
})

describe('runBackfill edges', () => {
  it('missing cursor on the first page: exactly one fetch', async () => {
    const fetchPage = vi.fn(async () => page({ seen: 4, created: 4 }))
    expect(await runBackfill(fetchPage)).toEqual({ created: 4, duplicate: 0, skipped: 0, failed: 0, seen: 4 })
    expect(fetchPage).toHaveBeenCalledTimes(1)
    expect(fetchPage).toHaveBeenCalledWith(undefined)
  })
  it('empty-string cursor counts as no more pages', async () => {
    const fetchPage = vi.fn(async () => page({ seen: 1, cursor: '' }))
    await runBackfill(fetchPage)
    expect(fetchPage).toHaveBeenCalledTimes(1)
  })
  it('a cursor that repeats on the next page stops after that page (both counted)', async () => {
    const fetchPage = vi.fn(async (cursor?: string) => page({ seen: 1, cursor: 'same' }))
    expect((await runBackfill(fetchPage)).seen).toBe(2)
    expect(fetchPage.mock.calls).toEqual([[undefined], ['same']])
  })
  it('a non-consecutive cursor cycle (a,b,a,b...) is not detected but is bounded by the page cap', async () => {
    let n = 0
    const fetchPage = vi.fn(async () => page({ seen: 1, cursor: n++ % 2 ? 'b' : 'a' }))
    expect((await runBackfill(fetchPage, undefined, 7)).seen).toBe(7)
    expect(fetchPage).toHaveBeenCalledTimes(7)
  })
  it('page cap boundary: maxPages=1 fetches once; default cap is 200', async () => {
    const endless = vi.fn(async (cursor?: string) => page({ seen: 1, cursor: `${cursor ?? ''}x` }))
    expect((await runBackfill(endless, undefined, 1)).seen).toBe(1)
    endless.mockClear()
    expect((await runBackfill(endless)).seen).toBe(200)
    expect(endless).toHaveBeenCalledTimes(200)
  })
  it('maxPages=0 makes no request and returns zeros', async () => {
    const fetchPage = vi.fn(async () => page({ seen: 1 }))
    const progress = vi.fn()
    expect(await runBackfill(fetchPage, progress, 0)).toEqual({ created: 0, duplicate: 0, skipped: 0, failed: 0, seen: 0 })
    expect(fetchPage).not.toHaveBeenCalled()
    expect(progress).not.toHaveBeenCalled()
  })
  it('stops exactly when cursor stops: N-1 cursors means N fetches', async () => {
    const pages = [page({ cursor: 'a', seen: 1 }), page({ cursor: 'b', seen: 1 }), page({ seen: 1 })]
    const fetchPage = vi.fn(async () => pages.shift()!)
    await runBackfill(fetchPage, undefined, 3)
    expect(fetchPage.mock.calls).toEqual([[undefined], ['a'], ['b']])
  })
  it('sums every count including seen across pages', async () => {
    const pages = [
      page({ created: 1, duplicate: 2, skipped: 3, failed: 4, seen: 10, cursor: 'p2' }),
      page({ created: 5, duplicate: 6, skipped: 7, failed: 8, seen: 26, cursor: 'p3' }),
      page({ created: 0, duplicate: 0, skipped: 0, failed: 1, seen: 1 }),
    ]
    expect(await runBackfill(async () => pages.shift()!)).toEqual({ created: 6, duplicate: 8, skipped: 10, failed: 13, seen: 37 })
  })
  it('missing, string or junk counts are coerced (numeric strings add, junk counts as 0)', async () => {
    const pages = [
      { cursor: 'n' } as unknown as BackfillPage,
      { created: '2', seen: 'x', duplicate: null, cursor: 'm' } as unknown as BackfillPage,
      page({ seen: 3 }),
    ]
    expect(await runBackfill(async () => pages.shift()!)).toEqual({ created: 2, duplicate: 0, skipped: 0, failed: 0, seen: 3 })
  })
  it('onProgress fires once per page in order with running totals and 1-based page numbers', async () => {
    const pages = [page({ seen: 2, created: 1, cursor: 'a' }), page({ seen: 3, created: 2, cursor: 'b' }), page({ seen: 1 })]
    const progress = vi.fn()
    await runBackfill(async () => pages.shift()!, progress)
    expect(progress.mock.calls.map(([totals, n]) => [totals.seen, totals.created, n])).toEqual([[2, 1, 1], [5, 3, 2], [6, 3, 3]])
  })
  it('onProgress receives snapshots, not a shared mutable object', async () => {
    const pages = [page({ seen: 1, cursor: 'a' }), page({ seen: 1 })]
    const seen: unknown[] = []
    await runBackfill(async () => pages.shift()!, totals => { seen.push(totals) })
    expect(seen[0]).not.toBe(seen[1])
    expect((seen[0] as { seen: number }).seen).toBe(1)
  })
  it('error mid-loop: partial totals were reported via onProgress, then the error surfaces', async () => {
    let calls = 0
    const fetchPage = vi.fn(async () => {
      calls++
      if (calls === 3) throw Object.assign(new Error('Meta: rate limited'), { code: 'functions/unavailable' })
      return page({ seen: 5, created: 1, cursor: `c${calls}` })
    })
    const progress = vi.fn()
    await expect(runBackfill(fetchPage, progress)).rejects.toMatchObject({ code: 'functions/unavailable' })
    expect(progress).toHaveBeenCalledTimes(2)
    expect(progress.mock.calls[1][0]).toMatchObject({ seen: 10, created: 2 })
    expect(progress.mock.calls[1][1]).toBe(2)
  })
  it('error on the very first page: no progress, error surfaces', async () => {
    const progress = vi.fn()
    await expect(runBackfill(async () => { throw new Error('first') }, progress)).rejects.toThrow('first')
    expect(progress).not.toHaveBeenCalled()
  })
  it('an onProgress that throws aborts the loop with that error', async () => {
    const fetchPage = vi.fn(async () => page({ cursor: 'a' }))
    await expect(runBackfill(fetchPage, () => { throw new Error('ui') })).rejects.toThrow('ui')
    expect(fetchPage).toHaveBeenCalledTimes(1)
  })
})

describe('friendlyMetaError edges', () => {
  const codes = ['permission-denied', 'unauthenticated', 'failed-precondition', 'invalid-argument', 'unavailable', 'deadline-exceeded'] as const
  it.each(codes)('%s: works with and without the functions/ prefix', code => {
    expect(friendlyMetaError({ code: `functions/${code}` })).toBe(friendlyMetaError({ code }))
  })
  it('permission-denied ignores the server message', () => {
    expect(friendlyMetaError({ code: 'functions/permission-denied', message: 'Not permitted' })).toBe('You do not have permission to manage Meta.')
  })
  it('unauthenticated asks to sign in again', () => {
    expect(friendlyMetaError({ code: 'functions/unauthenticated', message: 'whatever' })).toBe('Please sign in again.')
  })
  it('failed-precondition: server message wins, fallback mentions Page id', () => {
    expect(friendlyMetaError({ code: 'functions/failed-precondition', message: 'Only a lead whose fetch failed can be retried' })).toBe('Only a lead whose fetch failed can be retried')
    expect(friendlyMetaError({ code: 'functions/failed-precondition' })).toMatch(/Page id/)
  })
  it('invalid-argument: server message wins, generic fallback otherwise', () => {
    expect(friendlyMetaError({ code: 'functions/invalid-argument', message: 'since must be YYYY-MM-DD' })).toBe('since must be YYYY-MM-DD')
    expect(friendlyMetaError({ code: 'functions/invalid-argument' })).toBe('Check the values and try again.')
  })
  it('unavailable: server message wins, fallback says Meta unreachable', () => {
    expect(friendlyMetaError({ code: 'functions/unavailable' })).toMatch(/could not be reached/)
  })
  it('deadline-exceeded has a fixed message', () => {
    expect(friendlyMetaError({ code: 'functions/deadline-exceeded', message: 'deadline-exceeded' })).toMatch(/too long/)
  })
  it('internal: the SDK puts the literal word "internal" in message; user should not see that raw', () => {
    // Firebase FunctionsError for an unhandled server throw is { code: 'functions/internal', message: 'internal' }.
    expect(friendlyMetaError({ code: 'functions/internal', message: 'internal' })).not.toBe('internal')
  })
  it('internal / unknown without message fall back to the generic text', () => {
    expect(friendlyMetaError({ code: 'functions/internal' })).toMatch(/Something went wrong/)
    expect(friendlyMetaError({ code: 'functions/unknown' })).toMatch(/Something went wrong/)
  })
  it('non-Error values: null, string, number, plain object, empty object', () => {
    expect(friendlyMetaError(null)).toMatch(/Something went wrong/)
    expect(friendlyMetaError('boom')).toMatch(/Something went wrong/)
    expect(friendlyMetaError(42)).toMatch(/Something went wrong/)
    expect(friendlyMetaError({})).toMatch(/Something went wrong/)
    expect(friendlyMetaError({ message: 'plain' })).toBe('plain')
  })
  it('a numeric or non-string code does not crash (GraphError-style code: 190)', () => {
    expect(() => friendlyMetaError({ code: 190, message: 'Invalid OAuth access token' })).not.toThrow()
    expect(() => friendlyMetaError({ code: null })).not.toThrow()
  })
  it('always returns a string even if message is not a string', () => {
    expect(typeof friendlyMetaError({ code: 'functions/unknown', message: { nested: true } })).toBe('string')
  })
  it('a token-like string in the message is passed through verbatim (redaction is server-side, metaLib.ts)', () => {
    const msg = 'Meta: Error validating access token EAABwzLixnjYBO1234567890abcdefZZZ'
    // Documents the current contract: the client does not redact. See report.
    expect(friendlyMetaError({ code: 'functions/unavailable', message: msg })).toBe(msg)
  })
})
