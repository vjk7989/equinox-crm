import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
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
const fb = vi.hoisted(() => ({ db: { name: 'db' }, auth: { currentUser: null as { email: string | null; displayName: string | null } | null } }))
vi.mock('../firebase', () => fb)

const { fetchLog, logAudit } = await import('./activityLog')

// B1: audit events, 200-char detail cap, signed-out no-op, own email (rules: email == token.email.lower()).
const AUDIT_EVENTS = ['settings_saved', 'export', 'record_deleted', 'record_archived', 'record_restored', 'bulk_update', 'pii_view'] as const
const ALL_EVENTS = ['login', 'logout', ...AUDIT_EVENTS]
const memory = new Map<string, string>()
const written = () => store.addDoc.mock.calls.map(call => call[1] as Record<string, string>)
const flush = () => new Promise(resolve => setTimeout(resolve, 0))
// Mirrors the Firestore rule for activity_log create.
const ruleAllows = (payload: Record<string, string>, tokenEmail: string) => payload.email === tokenEmail.toLowerCase()

beforeEach(() => {
  vi.clearAllMocks()
  memory.clear()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => { memory.set(key, value) },
    removeItem: (key: string) => { memory.delete(key) },
  })
  store.addDoc.mockResolvedValue({ id: 'auto' })
  store.getDocs.mockResolvedValue({ docs: [] })
  fb.auth.currentUser = { email: 'Ravi@Sterlitee.com', displayName: 'Ravi' }
})

afterEach(() => { vi.unstubAllGlobals() })

describe('B1 logAudit', () => {
  it.each(AUDIT_EVENTS)('writes %s to activity_log with the signed-in email and name', async event => {
    logAudit(event, 'detail text')
    await flush()
    expect(store.collection).toHaveBeenCalledWith(fb.db, 'activity_log')
    expect(written()).toEqual([expect.objectContaining({ event, email: 'ravi@sterlitee.com', name: 'Ravi', detail: 'detail text' })])
    expect(ruleAllows(written()[0], 'Ravi@Sterlitee.com')).toBe(true)
  })

  it('detail of exactly 200 chars is kept whole; 201 is cut to 200', async () => {
    const exact = 'x'.repeat(200)
    logAudit('export', exact)
    logAudit('export', exact + 'y')
    await flush()
    expect(written()[0].detail).toBe(exact)
    expect(written()[1].detail).toBe(exact)
  })

  it('detail far over the cap (10k chars, multibyte) stays at 200 chars', async () => {
    logAudit('bulk_update', '₹'.repeat(10000))
    await flush()
    expect(written()[0].detail.length).toBe(200)
  })

  it('missing / empty / whitespace detail becomes an empty string', async () => {
    logAudit('settings_saved')
    logAudit('settings_saved', '')
    logAudit('settings_saved', '   ')
    await flush()
    expect(written().map(row => row.detail)).toEqual(['', '', ''])
  })

  it('no-op when signed out', async () => {
    fb.auth.currentUser = null
    logAudit('record_deleted', 'x')
    await flush()
    expect(store.addDoc).not.toHaveBeenCalled()
    expect(memory.size).toBe(0)
  })

  it('no-op when the signed-in user has no email (e.g. anonymous / phone)', async () => {
    fb.auth.currentUser = { email: null, displayName: 'Anon' }
    logAudit('export', 'x')
    fb.auth.currentUser = { email: '', displayName: 'Anon' }
    logAudit('export', 'x')
    await flush()
    expect(store.addDoc).not.toHaveBeenCalled()
  })

  it('missing displayName writes an empty name, not "null"', async () => {
    fb.auth.currentUser = { email: 'a@x.com', displayName: null }
    logAudit('export', 'x')
    await flush()
    expect(written()[0].name).toBe('')
  })

  it('the written email always passes the activity_log create rule, even for a long address', async () => {
    // Real addresses can be up to 254 chars; a clipped email would be rejected by email == email().
    const long = `${'a'.repeat(110)}@sterlitee.com`
    fb.auth.currentUser = { email: long, displayName: 'Long' }
    logAudit('export', 'x')
    await flush()
    expect(ruleAllows(written()[0], long)).toBe(true)
  })

  it('reads currentUser at call time (switching users logs the new email)', async () => {
    logAudit('export', 'one')
    fb.auth.currentUser = { email: 'other@x.com', displayName: 'Other' }
    logAudit('export', 'two')
    await flush()
    expect(written().map(row => row.email)).toEqual(['ravi@sterlitee.com', 'other@x.com'])
  })

  it('a failed write is queued locally, not thrown', async () => {
    store.addDoc.mockRejectedValueOnce(new Error('offline'))
    expect(() => logAudit('export', 'x')).not.toThrow()
    await flush(); await flush()
    expect(JSON.parse(memory.get('sterlitee.activityQueue') ?? '[]')).toEqual([expect.objectContaining({ event: 'export', email: 'ravi@sterlitee.com' })])
  })
})

describe('B1 activity log page filters by every event', () => {
  const page = readFileSync(fileURLToPath(new URL('../pages/SignInActivity.tsx', import.meta.url)), 'utf8')
  const labelsSource = page.match(/export const EVENT_LABELS[^{]*\{([^}]*)\}/)?.[1] ?? ''
  const keys = [...labelsSource.matchAll(/(\w+):\s*'/g)].map(match => match[1])

  it('EVENT_LABELS has a label for every LogEvent and nothing else', () => {
    expect([...keys].sort()).toEqual([...ALL_EVENTS].sort())
  })

  it('the event filter select is built from EVENT_LABELS with an "All events" option', () => {
    expect(page).toMatch(/aria-label="Filter by event"[^\n]*<option value="">All events<\/option>\{Object\.entries\(EVENT_LABELS\)/)
  })

  it.each(ALL_EVENTS)('fetchLog filters by event %s', async event => {
    await fetchLog({ limit: 5, event })
    expect(store.where).toHaveBeenCalledWith('event', '==', event)
  })

  it('empty event filter adds no where clause', async () => {
    await fetchLog({ limit: 5, event: '' })
    expect(store.where).not.toHaveBeenCalled()
  })
})
