import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const store = vi.hoisted(() => ({
  collection: vi.fn((_db: unknown, name: string) => ({ collection: name })),
  doc: vi.fn((_db: unknown, name: string, id: string) => ({ path: `${name}/${id}` })),
  where: vi.fn((...args: unknown[]) => ({ type: 'where', args })),
  orderBy: vi.fn((...args: unknown[]) => ({ type: 'orderBy', args })),
  limit: vi.fn((...args: unknown[]) => ({ type: 'limit', args })),
  query: vi.fn((target: unknown, ...constraints: unknown[]) => ({ target, constraints })),
  getDocs: vi.fn(),
  getDoc: vi.fn(),
  addDoc: vi.fn(),
  updateDoc: vi.fn(),
  deleteDoc: vi.fn(),
  serverTimestamp: vi.fn(() => 'server-time'),
}))
vi.mock('firebase/firestore', () => store)
vi.mock('../firebase', () => ({ db: { name: 'db' }, auth: { currentUser: { email: 'A@x.com' } } }))

const { MAX_ACTIVITY_BODY, createActivity, listActivities, listAutomaticSends, removeActivity, updateActivity } = await import('./leadActivities')

const NOW = '2026-12-16T09:30:00.000Z'
const row = (id: string, data: Record<string, unknown>) => ({ id, data: () => data })
const valid = { lead_id: 'L1', at: NOW, kind: 'note', author_email: 'a@x.com', author_name: 'A', body: 'hi', meta: null, edited_at: null }
const lastQuery = () => store.query.mock.calls[store.query.mock.calls.length - 1]

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(NOW))
  store.getDocs.mockResolvedValue({ docs: [] })
  store.addDoc.mockResolvedValue({ id: 'auto-1' })
  store.updateDoc.mockResolvedValue(undefined)
  store.deleteDoc.mockResolvedValue(undefined)
})

afterEach(() => vi.useRealTimers())

describe('lead activity queries (A3)', () => {
  it('listActivities: lead_activities where lead_id == id, orderBy at desc, limit 300', async () => {
    await listActivities('L1')
    expect(lastQuery()).toEqual([
      { collection: 'lead_activities' },
      { type: 'where', args: ['lead_id', '==', 'L1'] },
      { type: 'orderBy', args: ['at', 'desc'] },
      { type: 'limit', args: [300] },
    ])
  })

  it('listAutomaticSends: kind == whatsapp and meta.automatic == true, orderBy at desc, limit n', async () => {
    await listAutomaticSends(25)
    expect(lastQuery()).toEqual([
      { collection: 'lead_activities' },
      { type: 'where', args: ['kind', '==', 'whatsapp'] },
      { type: 'where', args: ['meta.automatic', '==', true] },
      { type: 'orderBy', args: ['at', 'desc'] },
      { type: 'limit', args: [25] },
    ])
  })

  it('parses rows with string ids and drops rows with a bad kind or missing at', async () => {
    store.getDocs.mockResolvedValue({ docs: [row('a1', valid), row('a2', { ...valid, kind: 'fax' }), row('a3', { ...valid, at: 123 }), row('a4', { ...valid, meta: ['x'], edited_at: 5 })] })
    const result = await listActivities('L1')
    if (!result.ok) throw new Error('expected ok')
    expect(result.data.map(item => item.id)).toEqual(['a1', 'a4'])
    expect(result.data[1]).toMatchObject({ meta: null, edited_at: null })
  })

  it('returns an empty list for no rows', async () => {
    expect(await listActivities('L1')).toEqual({ ok: true, data: [] })
  })
})

describe('createActivity (A3)', () => {
  const input = { leadId: ' L1 ', kind: 'note' as const, body: '  Called back  ', authorEmail: 'Ravi@Sterlitee.com', authorName: 'Ravi' }

  it('adds a doc with at = now and edited_at null, returning the auto id', async () => {
    const result = await createActivity(input)
    const [target, payload] = store.addDoc.mock.calls[0]
    expect(target).toEqual({ collection: 'lead_activities' })
    expect(payload).toEqual({ lead_id: 'L1', at: NOW, kind: 'note', author_email: 'ravi@sterlitee.com', author_name: 'Ravi', body: 'Called back', meta: {}, edited_at: null })
    expect(result).toEqual({ ok: true, data: { id: 'auto-1', lead_id: 'L1', at: NOW, kind: 'note', author_email: 'ravi@sterlitee.com', author_name: 'Ravi', body: 'Called back', meta: {}, edited_at: null } })
  })

  it('clips the body to MAX_ACTIVITY_BODY', async () => {
    await createActivity({ ...input, body: 'x'.repeat(MAX_ACTIVITY_BODY + 1) })
    expect(store.addDoc.mock.calls[0][1].body).toHaveLength(MAX_ACTIVITY_BODY)
  })

  it('keeps small meta and drops oversized meta', async () => {
    await createActivity({ ...input, meta: { automatic: true } })
    expect(store.addDoc.mock.calls[0][1].meta).toEqual({ automatic: true })
    await createActivity({ ...input, meta: { blob: 'x'.repeat(8000) } })
    expect(store.addDoc.mock.calls[1][1].meta).toEqual({})
  })
})

describe('updateActivity / removeActivity (A3)', () => {
  it('updates body and edited_at then returns the re-read doc', async () => {
    store.getDoc.mockResolvedValue({ exists: () => true, data: () => ({ ...valid, body: 'new', edited_at: NOW }) })
    const result = await updateActivity('a1', ' new ')
    // The mock returns the same row for the read before the write, so its text is what goes into history.
    expect(store.updateDoc).toHaveBeenCalledWith({ path: 'lead_activities/a1' }, { body: 'new', edited_at: NOW, history: [{ body: 'new', at: NOW, by: 'a@x.com' }] })
    expect(result).toMatchObject({ ok: true, data: { id: 'a1', body: 'new', edited_at: NOW } })
  })

  it('reports Not permitted when the doc is gone after the update', async () => {
    store.getDoc.mockResolvedValue({ exists: () => false, data: () => ({}) })
    expect(await updateActivity('a1', 'x')).toEqual({ ok: false, error: 'Not permitted', unavailable: false })
  })

  it('removeActivity voids lead_activities/{id} and never deletes it', async () => {
    expect(await removeActivity('a1')).toEqual({ ok: true, data: true })
    expect(store.updateDoc).toHaveBeenCalledWith({ path: 'lead_activities/a1' }, { voidedAt: 'server-time', voidedBy: 'a@x.com' })
    expect(store.deleteDoc).not.toHaveBeenCalled()
  })
})

describe('error mapping (A3)', () => {
  const failuresFor = async (code: string) => {
    store.getDocs.mockRejectedValue({ code })
    store.addDoc.mockRejectedValue({ code })
    store.updateDoc.mockRejectedValue({ code })
    return [await listActivities('L1'), await createActivity({ leadId: 'L1', kind: 'note', body: 'x', authorEmail: 'a@x.com', authorName: 'A' }), await removeActivity('a1')]
  }

  it('maps permission-denied to Not permitted (available)', async () => {
    for (const result of await failuresFor('permission-denied')) expect(result).toEqual({ ok: false, error: 'Not permitted', unavailable: false })
  })

  // Missing index (failed-precondition) or backend down (unavailable) means the timeline cannot load at all.
  it.each(['unavailable', 'failed-precondition'])('maps %s to unavailable:true', async code => {
    for (const result of await failuresFor(code)) expect(result).toEqual({ ok: false, error: expect.any(String), unavailable: true })
  })

  it('maps a null rejection to Network error', async () => {
    store.getDocs.mockRejectedValue(null)
    expect(await listActivities('L1')).toEqual({ ok: false, error: 'Network error', unavailable: false })
  })

  it('maps a hung request to Request timed out after 8 s', async () => {
    vi.useRealTimers()
    vi.useFakeTimers()
    store.getDocs.mockReturnValue(new Promise(() => undefined))
    const pending = listActivities('L1')
    await vi.advanceTimersByTimeAsync(8000)
    expect(await pending).toEqual({ ok: false, error: 'Request timed out', unavailable: false })
  })
})

describe('quick call log and call-start debounce (#49)', async () => {
  const { quickCallEntry, isRepeatCallStart, QUICK_CALL_OUTCOMES, CALL_START_DEBOUNCE_MS } = await import('./leadActivities')

  it('offers connected, no answer, busy and wrong number', () => {
    expect([...QUICK_CALL_OUTCOMES]).toEqual(['Connected', 'No answer', 'Busy', 'Wrong number'])
  })

  it('writes the outcome with an optional trimmed note', () => {
    expect(quickCallEntry('Busy', '')).toEqual({ body: 'Call: Busy', meta: { outcome: 'Busy', notes: '' } })
    expect(quickCallEntry('Connected', '  Wants a visit  ')).toEqual({ body: 'Call: Connected\nWants a visit', meta: { outcome: 'Connected', notes: 'Wants a visit' } })
  })

  it('treats a second tap inside the window as a repeat, and one after it as new', () => {
    expect(isRepeatCallStart(1000, 1000 + CALL_START_DEBOUNCE_MS - 1)).toBe(true)
    expect(isRepeatCallStart(1000, 1000 + CALL_START_DEBOUNCE_MS)).toBe(false)
    expect(isRepeatCallStart(0, 100000)).toBe(false)
  })
})
