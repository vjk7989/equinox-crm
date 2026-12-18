import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOCUMENT_IDS } from '../config'

type Snapshot = { exists: () => boolean; data: () => Record<string, unknown> }

const store = vi.hoisted(() => ({
  transaction: { get: vi.fn(), set: vi.fn() },
  collection: vi.fn((_db: unknown, name: string) => ({ collection: name })),
  doc: vi.fn((_db: unknown, name: string, id: string) => ({ path: `${name}/${id}` })),
  documentId: vi.fn(() => '__id__'),
  where: vi.fn((...args: unknown[]) => ({ where: args })),
  query: vi.fn((target: unknown, ...constraints: unknown[]) => ({ target, constraints })),
  getDocs: vi.fn(),
  runTransaction: vi.fn(),
}))
vi.mock('firebase/firestore', () => store)
vi.mock('../firebase', () => ({ db: { name: 'db' } }))

const { getLastSyncError, loadAll, saveDocument, withTimeout } = await import('./sharedStore')

const LIMIT = 900 * 1024
const existing = (updatedAt: unknown): Snapshot => ({ exists: () => true, data: () => ({ doc: {}, updatedAt }) })
const absent: Snapshot = { exists: () => false, data: () => ({}) }
const rows = (items: Array<{ id: string; doc?: unknown; updatedAt?: unknown }>) => ({ docs: items.map(({ id, ...data }) => ({ id, data: () => data })) })

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  store.runTransaction.mockImplementation(async (_db: unknown, work: (transaction: typeof store.transaction) => unknown) => work(store.transaction))
  store.transaction.get.mockResolvedValue(absent)
  store.getDocs.mockResolvedValue(rows([]))
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('loadAll ids (C3)', () => {
  it('queries only the ids it is given', async () => {
    await loadAll(['rates', 'access'])
    expect(store.where).toHaveBeenCalledWith('__id__', 'in', ['rates', 'access'])
  })
})

describe('loadAll (A2)', () => {
  it('queries shared_documents by documentId in DOCUMENT_IDS', async () => {
    await loadAll()
    expect(store.collection).toHaveBeenCalledWith({ name: 'db' }, 'shared_documents')
    expect(store.where).toHaveBeenCalledWith('__id__', 'in', [...DOCUMENT_IDS])
  })

  // Firestore rejects an 'in' filter with more than 30 values.
  it('stays within the Firestore in-filter limit', () => {
    expect(DOCUMENT_IDS.length).toBeLessThanOrEqual(30)
  })

  it('reports every missing doc as {ok:true, doc:null, version:""}', async () => {
    const result = await loadAll()
    expect(result.ok).toBe(true)
    if (!result.ok) return
    for (const id of DOCUMENT_IDS) expect(result.docs[id]).toEqual({ ok: true, doc: null, version: '' })
  })

  it('returns stored docs with updatedAt as version', async () => {
    store.getDocs.mockResolvedValue(rows([{ id: 'leads', doc: { added: [] }, updatedAt: '2026-12-16T10:00:00.000Z' }, { id: 'deals', updatedAt: 'v2' }]))
    const result = await loadAll()
    if (!result.ok) throw new Error('expected ok')
    expect(result.docs.leads).toEqual({ ok: true, doc: { added: [] }, version: '2026-12-16T10:00:00.000Z' })
    expect(result.docs.deals).toEqual({ ok: true, doc: null, version: 'v2' })
    expect(result.docs.visits).toEqual({ ok: true, doc: null, version: '' })
  })

  it('marks an oversized remote doc unavailable and records the problem', async () => {
    store.getDocs.mockResolvedValue(rows([{ id: 'leads', doc: { text: 'x'.repeat(LIMIT) }, updatedAt: 'v1' }]))
    const result = await loadAll()
    if (!result.ok) throw new Error('expected ok')
    expect(result.docs.leads).toEqual({ ok: false })
    expect(getLastSyncError()).toContain('leads document too large')
  })

  it('maps permission-denied to "not permitted"', async () => {
    store.getDocs.mockRejectedValue({ code: 'permission-denied' })
    expect(await loadAll()).toEqual({ ok: false })
    expect(getLastSyncError()).toBe('read not permitted')
  })

  it('maps any other error to "offline or blocked"', async () => {
    store.getDocs.mockRejectedValue({ code: 'unavailable' })
    expect(await loadAll()).toEqual({ ok: false })
    expect(getLastSyncError()).toBe('read offline or blocked')
  })

  it('clears the last error after a clean load', async () => {
    store.getDocs.mockRejectedValueOnce({ code: 'permission-denied' })
    await loadAll()
    await loadAll()
    expect(getLastSyncError()).toBe('')
  })

  it('times out after 8 s', async () => {
    vi.useFakeTimers()
    store.getDocs.mockReturnValue(new Promise(() => undefined))
    const pending = loadAll()
    await vi.advanceTimersByTimeAsync(8000)
    expect(await pending).toEqual({ ok: false })
    expect(getLastSyncError()).toBe('read timed out')
  })
})

describe('saveDocument (A2)', () => {
  it('writes {doc, updatedAt ISO} to shared_documents/{id}', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-16T09:30:00.000Z'))
    const document = { added: [{ id: 'l1' }] }
    expect(await saveDocument('leads', document)).toBe('saved')
    expect(store.transaction.set).toHaveBeenCalledWith({ path: 'shared_documents/leads' }, { doc: document, updatedAt: '2026-12-16T09:30:00.000Z' })
  })

  it('skips the version read when expectedVersion is undefined', async () => {
    store.transaction.get.mockResolvedValue(existing('anything'))
    expect(await saveDocument('leads', {})).toBe('saved')
    expect(store.transaction.get).not.toHaveBeenCalled()
  })

  it('saves when expectedVersion matches the stored version', async () => {
    store.transaction.get.mockResolvedValue(existing('v1'))
    expect(await saveDocument('leads', {}, 'v1')).toBe('saved')
    expect(store.transaction.set).toHaveBeenCalledTimes(1)
  })

  it('reports conflict without writing when the stored version differs', async () => {
    store.transaction.get.mockResolvedValue(existing('v2'))
    expect(await saveDocument('leads', {}, 'v1')).toBe('conflict')
    expect(store.transaction.set).not.toHaveBeenCalled()
  })

  it('treats a missing doc as version "" (create only when expecting "")', async () => {
    expect(await saveDocument('leads', {}, '')).toBe('saved')
    expect(await saveDocument('leads', {}, 'v1')).toBe('conflict')
  })

  it('reports conflict when a doc appeared but the caller expected none', async () => {
    store.transaction.get.mockResolvedValue(existing('v1'))
    expect(await saveDocument('leads', {}, '')).toBe('conflict')
  })

  // '€' is 3 bytes in UTF-8: this payload is under the limit in characters but over it in bytes.
  it('rejects a doc over 900 KiB of UTF-8 bytes even when its character count is under', async () => {
    const text = '€'.repeat(310_000)
    expect(JSON.stringify({ text }).length).toBeLessThan(LIMIT)
    expect(await saveDocument('leads', { text })).toBe('failed')
    expect(getLastSyncError()).toBe('save leads document too large')
    expect(store.runTransaction).not.toHaveBeenCalled()
  })

  it('accepts exactly 900 KiB and rejects one byte more', async () => {
    const wrapper = JSON.stringify({ text: '' }).length
    expect(await saveDocument('leads', { text: 'x'.repeat(LIMIT - wrapper) })).toBe('saved')
    expect(await saveDocument('leads', { text: 'x'.repeat(LIMIT - wrapper + 1) })).toBe('failed')
  })

  it('maps permission-denied to "not permitted"', async () => {
    store.runTransaction.mockRejectedValue({ code: 'permission-denied' })
    expect(await saveDocument('deals', {})).toBe('failed')
    expect(getLastSyncError()).toBe('save deals not permitted')
  })

  it('maps other errors to "offline or blocked"', async () => {
    store.runTransaction.mockRejectedValue(new Error('boom'))
    expect(await saveDocument('deals', {})).toBe('failed')
    expect(getLastSyncError()).toBe('save deals offline or blocked')
  })

  it('fails with "timed out" when the transaction hangs past 8 s', async () => {
    vi.useFakeTimers()
    store.runTransaction.mockReturnValue(new Promise(() => undefined))
    const pending = saveDocument('visits', {})
    await vi.advanceTimersByTimeAsync(8000)
    expect(await pending).toBe('failed')
    expect(getLastSyncError()).toBe('save visits timed out')
  })
})

describe('withTimeout (A2)', () => {
  it('resolves work that finishes just before 8 s', async () => {
    vi.useFakeTimers()
    const work = new Promise(resolve => setTimeout(() => resolve('done'), 7999))
    const pending = withTimeout(work)
    await vi.advanceTimersByTimeAsync(7999)
    await expect(pending).resolves.toBe('done')
  })

  it('rejects with "timed out" at 8 s', async () => {
    vi.useFakeTimers()
    const pending = withTimeout(new Promise(() => undefined))
    const outcome = expect(pending).rejects.toThrow('timed out')
    await vi.advanceTimersByTimeAsync(8000)
    await outcome
  })

  it('passes through the original rejection and clears its timer', async () => {
    vi.useFakeTimers()
    await expect(withTimeout(Promise.reject(new Error('original')))).rejects.toThrow('original')
    expect(vi.getTimerCount()).toBe(0)
  })
})
