import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const store = vi.hoisted(() => ({
  collection: vi.fn((_db: unknown, name: string) => ({ collection: name })),
  where: vi.fn((...args: unknown[]) => ({ type: 'where', args })),
  orderBy: vi.fn((...args: unknown[]) => ({ type: 'orderBy', args })),
  limit: vi.fn((...args: unknown[]) => ({ type: 'limit', args })),
  query: vi.fn((target: unknown, ...constraints: unknown[]) => ({ target, constraints })),
  getDocs: vi.fn(),
  addDoc: vi.fn(),
}))
vi.mock('firebase/firestore', () => store)
const fb = vi.hoisted(() => ({ db: { name: 'db' }, auth: { currentUser: { email: 'Ravi@Sterlitee.com', displayName: 'Ravi' } as { email: string; displayName: string } | null } }))
vi.mock('../firebase', () => fb)

const { fetchLog, flushQueuedEvents, logAudit, logEvent } = await import('./activityLog')

const QUEUE_KEY = 'sterlitee.activityQueue'
const NOW = '2026-12-16T09:30:00.000Z'
const memory = new Map<string, string>()
const row = (id: string, data: Record<string, unknown>) => ({ id, data: () => data })

beforeEach(() => {
  vi.clearAllMocks()
  memory.clear()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => { memory.set(key, value) },
    removeItem: (key: string) => { memory.delete(key) },
  })
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(NOW))
  store.getDocs.mockResolvedValue({ docs: [] })
  store.addDoc.mockResolvedValue({ id: 'auto' })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('fetchLog (A3)', () => {
  it('without filters orders by at desc and limits', async () => {
    await fetchLog({ limit: 50 })
    expect(store.query.mock.calls[0]).toEqual([{ collection: 'activity_log' }, { type: 'orderBy', args: ['at', 'desc'] }, { type: 'limit', args: [50] }])
  })

  it('applies event, email and at range filters before ordering', async () => {
    await fetchLog({ limit: 10, event: 'login', email: 'a@x.com', before: '2026-12-16', since: '2026-12-01' })
    expect(store.query.mock.calls[0]).toEqual([
      { collection: 'activity_log' },
      { type: 'where', args: ['event', '==', 'login'] },
      { type: 'where', args: ['email', '==', 'a@x.com'] },
      { type: 'where', args: ['at', '<', '2026-12-16'] },
      { type: 'where', args: ['at', '>=', '2026-12-01'] },
      { type: 'orderBy', args: ['at', 'desc'] },
      { type: 'limit', args: [10] },
    ])
  })

  it('ignores empty-string filters', async () => {
    await fetchLog({ limit: 5, event: '', email: '' })
    expect(store.where).not.toHaveBeenCalled()
  })

  // logEvent stores emails lower-cased, so the filter must match that form.
  it('lower-cases and trims the email filter', async () => {
    await fetchLog({ limit: 5, email: '  Ravi@Sterlitee.COM ' })
    expect(store.where).toHaveBeenCalledWith('email', '==', 'ravi@sterlitee.com')
  })

  it('treats a whitespace-only email filter as no filter', async () => {
    await fetchLog({ limit: 5, email: '   ' })
    expect(store.where).not.toHaveBeenCalled()
  })

  it('returns LogEntry rows with string ids, dropping rows without a string at', async () => {
    store.getDocs.mockResolvedValue({ docs: [row('Xy7AutoId', { at: NOW, event: 'login', email: 'a@x.com' }), row('bad', { at: 5 })] })
    const result = await fetchLog({ limit: 5 })
    expect(result).toEqual({ ok: true, rows: [{ id: 'Xy7AutoId', at: NOW, event: 'login', email: 'a@x.com', name: '', role: '', detail: '' }] })
    if (result.ok) expect(typeof result.rows[0].id).toBe('string')
  })

  it.each([[{ code: 'permission-denied' }], [{ code: 'failed-precondition' }], [{ code: 'unavailable' }]])('returns {ok:false} on %j', async error => {
    store.getDocs.mockRejectedValue(error)
    expect(await fetchLog({ limit: 5 })).toEqual({ ok: false })
  })
})

describe('logEvent / flushQueuedEvents (A3)', () => {
  it('a queued failed event keeps the time it happened, through to the flush', async () => {
    const LATER = '2026-12-16T09:30:07.900Z'
    store.addDoc.mockImplementationOnce(async () => {
      vi.setSystemTime(new Date(LATER))
      throw { code: 'unavailable' }
    })
    logEvent('logout', { email: 'a@x.com' })
    await vi.waitFor(() => expect(memory.get(QUEUE_KEY)).toBeDefined())
    expect(JSON.parse(memory.get(QUEUE_KEY) ?? '[]')[0].at).toBe(NOW)
    vi.setSystemTime(new Date('2026-12-16T12:00:00.000Z'))
    await flushQueuedEvents()
    expect(store.addDoc.mock.calls[1][1].at).toBe(NOW)
  })

  it('adds an activity_log doc with lower-cased email and at = now', async () => {
    logEvent('login', { email: 'Ravi@Sterlitee.com', name: ' Ravi ', role: 'executive' })
    await vi.waitFor(() => expect(store.addDoc).toHaveBeenCalled())
    expect(store.addDoc).toHaveBeenCalledWith({ collection: 'activity_log' }, { event: 'login', email: 'ravi@sterlitee.com', name: 'Ravi', role: 'executive', detail: '', at: NOW })
  })

  it('queues a failed event locally and flushes it later', async () => {
    store.addDoc.mockRejectedValueOnce({ code: 'unavailable' })
    logEvent('logout', { email: 'a@x.com' })
    await vi.waitFor(() => expect(memory.get(QUEUE_KEY)).toBeDefined())
    expect(JSON.parse(memory.get(QUEUE_KEY) ?? '[]')).toEqual([{ event: 'logout', email: 'a@x.com', name: '', role: '', detail: '', at: expect.stringMatching(/^2026-12-16T09:30:/) }])
    await flushQueuedEvents()
    expect(store.addDoc).toHaveBeenCalledTimes(2)
    expect(memory.has(QUEUE_KEY)).toBe(false)
  })

  it('keeps the unsent tail in order when a flush fails part-way', async () => {
    memory.set(QUEUE_KEY, JSON.stringify([1, 2, 3].map(n => ({ event: 'login', email: `u${n}@x.com`, name: '', role: '', detail: '', at: NOW }))))
    store.addDoc.mockResolvedValueOnce({ id: 'ok' }).mockRejectedValueOnce({ code: 'unavailable' })
    await flushQueuedEvents()
    expect(JSON.parse(memory.get(QUEUE_KEY) ?? '[]').map((item: { email: string }) => item.email)).toEqual(['u2@x.com', 'u3@x.com'])
    expect(store.addDoc).toHaveBeenCalledTimes(2)
  })

  it('tolerates a corrupt queue', async () => {
    memory.set(QUEUE_KEY, '{not json')
    await expect(flushQueuedEvents()).resolves.toBeUndefined()
    expect(store.addDoc).not.toHaveBeenCalled()
  })
})

describe('logAudit', () => {
  it('writes an audit event as the signed-in user with detail capped at 200 chars', async () => {
    logAudit('export', 'x'.repeat(250))
    await vi.waitFor(() => expect(store.addDoc).toHaveBeenCalled())
    expect(store.addDoc).toHaveBeenCalledWith({ collection: 'activity_log' }, { event: 'export', email: 'ravi@sterlitee.com', name: 'Ravi', role: '', detail: 'x'.repeat(200), at: NOW })
  })

  it('does nothing when nobody is signed in', () => {
    fb.auth.currentUser = null
    logAudit('settings_saved', 'x')
    expect(store.addDoc).not.toHaveBeenCalled()
    fb.auth.currentUser = { email: 'Ravi@Sterlitee.com', displayName: 'Ravi' }
  })
})
