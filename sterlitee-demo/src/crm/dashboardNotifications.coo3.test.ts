import { beforeEach, describe, expect, it, vi } from 'vitest'

// A13 summary freshness + IST label; A14 unread count, read-only patch, routing.
const store = vi.hoisted(() => ({ updateDoc: vi.fn(async () => undefined), doc: vi.fn() }))
vi.mock('firebase/firestore', async original => ({ ...(await original<object>()), updateDoc: store.updateDoc, doc: store.doc }))
vi.mock('../firebase', () => ({ db: {} }))

const { SUMMARY_MAX_AGE_MS, updatedLabel, usableSummary } = await import('./dashboardSummary')
const { markRead, notificationHash, parseNotification, unreadCount } = await import('./notifications')

const NOW = Date.parse('2026-12-18T12:00:00.000Z')
const iso = (ms: number) => new Date(ms).toISOString()
const raw = (body: Record<string, unknown>) => ({ doc: { kpis: [], stageCounts: [], ...body } })

describe('A13 usableSummary', () => {
  it('fresh summary is used', () => {
    expect(usableSummary(raw({ updatedAt: iso(NOW - 60_000), reconciledAt: '' }), NOW)).not.toBeNull()
  })

  it('exactly 24h old is still used; 1ms older is not', () => {
    expect(usableSummary(raw({ updatedAt: iso(NOW - SUMMARY_MAX_AGE_MS) }), NOW)).not.toBeNull()
    expect(usableSummary(raw({ updatedAt: iso(NOW - SUMMARY_MAX_AGE_MS - 1) }), NOW)).toBeNull()
  })

  it('newest of updatedAt / reconciledAt decides', () => {
    expect(usableSummary(raw({ updatedAt: iso(NOW - 3 * SUMMARY_MAX_AGE_MS), reconciledAt: iso(NOW - 1000) }), NOW)).not.toBeNull()
  })

  it.each([
    ['missing doc', undefined],
    ['null', null],
    ['no body', {}],
    ['body not object', { doc: 'x' }],
    ['kpis not array', { doc: { kpis: {}, stageCounts: [], updatedAt: iso(NOW) } }],
    ['stageCounts missing', { doc: { kpis: [], updatedAt: iso(NOW) } }],
    ['no stamps', raw({})],
    ['garbage stamps', raw({ updatedAt: 'yesterday', reconciledAt: 'soon' })],
    ['numeric stamp', raw({ updatedAt: NOW })],
  ])('%s -> fallback (null)', (_label, value) => expect(usableSummary(value, NOW)).toBeNull())

  it('a summary stamped in the future (clock skew) is not treated as fresh forever', () => {
    expect(usableSummary(raw({ updatedAt: iso(NOW + 7 * SUMMARY_MAX_AGE_MS) }), NOW)).toBeNull()
  })
})

describe('A13 updatedLabel in IST', () => {
  const summary = (updatedAt: string, reconciledAt = '') => ({ kpis: [], stageCounts: [], updatedAt, reconciledAt })
  it.each([
    ['2026-12-18T12:00:00.000Z', 'Updated 17:30'],
    ['2026-12-18T18:29:00.000Z', 'Updated 23:59'],
    ['2026-12-18T18:30:00.000Z', 'Updated 00:00'],
    ['2026-12-18T00:05:00.000Z', 'Updated 05:35'],
  ])('%s -> %s', (stamp, label) => expect(updatedLabel(summary(stamp))).toBe(label))

  it('uses the newer of the two stamps', () => {
    expect(updatedLabel(summary('2026-12-18T01:00:00.000Z', '2026-12-18T02:00:00.000Z'))).toBe('Updated 07:30')
  })
})

describe('A14 notifications', () => {
  beforeEach(() => {
    store.updateDoc.mockClear()
    store.doc.mockImplementation((_db: unknown, ...path: string[]) => ({ path: path.join('/') }))
  })

  const item = (extra: Record<string, unknown> = {}) => parseNotification('n1', { kind: 'followup', leadId: 'L1', title: 'Call Asha', at: '2026-12-18T10:00:00Z', ...extra })

  it('unread count', () => {
    expect(unreadCount([])).toBe(0)
    expect(unreadCount([item(), item({ read: true }), item({ read: false })])).toBe(2)
  })

  it('read must be strictly true; "true" text or 1 is unread', () => {
    expect(item({ read: 'true' }).read).toBe(false)
    expect(item({ read: 1 }).read).toBe(false)
  })

  it('missing fields parse to empty strings, never "undefined"', () => {
    const parsed = parseNotification('n2', {})
    expect(parsed).toEqual({ id: 'n2', kind: '', leadId: '', title: '', at: '', read: false })
  })

  it('null leadId does not route to a lead called "null"', () => {
    expect(notificationHash(parseNotification('n3', { leadId: null }))).toBe('#/tasks')
  })

  it('lead notification routes to the lead (id encoded)', () => {
    expect(notificationHash(item({ leadId: 'L 1/2' }))).toBe('#/leads/L%201%2F2')
  })

  it('no lead routes to tasks', () => expect(notificationHash(item({ leadId: '' }))).toBe('#/tasks'))

  it('marking read updates only `read`', async () => {
    await markRead('n1')
    expect(store.updateDoc).toHaveBeenCalledTimes(1)
    expect(store.updateDoc.mock.calls[0]).toEqual([{ path: 'notifications/n1' }, { read: true }])
  })
})
