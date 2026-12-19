import { describe, expect, it, vi } from 'vitest'

vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn() }))
vi.mock('../firebase', () => ({ functions: {} }))

import { friendlyMetaError, runBackfill } from './metaClient'

describe('runBackfill', () => {
  it('follows the cursor and sums every page', async () => {
    const pages = [
      { created: 2, duplicate: 1, skipped: 0, failed: 0, seen: 3, cursor: 'a' },
      { created: 1, duplicate: 0, skipped: 1, failed: 1, seen: 3 },
    ]
    const fetchPage = vi.fn(async () => pages.shift()!)
    const progress = vi.fn()
    expect(await runBackfill(fetchPage, progress)).toEqual({ created: 3, duplicate: 1, skipped: 1, failed: 1, seen: 6 })
    expect(fetchPage.mock.calls).toEqual([[undefined], ['a']])
    expect(progress).toHaveBeenCalledTimes(2)
  })
  it('stops on a repeated cursor or the page cap', async () => {
    const stuck = vi.fn(async () => ({ created: 0, duplicate: 0, skipped: 0, failed: 0, seen: 1, cursor: 'x' }))
    expect((await runBackfill(stuck)).seen).toBe(2)
    const endless = vi.fn(async (cursor?: string) => ({ created: 0, duplicate: 0, skipped: 0, failed: 0, seen: 1, cursor: `${cursor ?? ''}1` }))
    expect((await runBackfill(endless, undefined, 5)).seen).toBe(5)
  })
  it('propagates a failure', async () => {
    await expect(runBackfill(async () => { throw new Error('boom') })).rejects.toThrow('boom')
  })
})

describe('friendlyMetaError', () => {
  it('maps callable codes', () => {
    expect(friendlyMetaError({ code: 'functions/permission-denied' })).toMatch(/permission/)
    expect(friendlyMetaError({ code: 'functions/unavailable', message: 'Meta: Invalid token' })).toBe('Meta: Invalid token')
    expect(friendlyMetaError({ code: 'functions/failed-precondition', message: '' })).toMatch(/Page id/)
  })
  it('falls back for unknown errors', () => {
    expect(friendlyMetaError(undefined)).toMatch(/Something went wrong/)
    expect(friendlyMetaError(new Error('x'))).toBe('x')
  })
})
