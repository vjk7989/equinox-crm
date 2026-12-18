import { describe, expect, it, vi } from 'vitest'

vi.mock('firebase/firestore', () => ({ collection: vi.fn(), doc: vi.fn(), limit: vi.fn(), onSnapshot: vi.fn(), orderBy: vi.fn(), query: vi.fn(), updateDoc: vi.fn(), where: vi.fn() }))
vi.mock('../firebase', () => ({ db: {} }))

const { notificationHash, parseNotification, unreadCount } = await import('./notifications')

describe('notifications bell (#48)', () => {
  it('parses a stored notification and treats anything but true as unread', () => {
    expect(parseNotification('n1', { kind: 'lead_assigned', leadId: 'L1', title: 'New lead', at: '2026-12-18T09:00:00.000Z', read: false })).toEqual({ id: 'n1', kind: 'lead_assigned', leadId: 'L1', title: 'New lead', at: '2026-12-18T09:00:00.000Z', read: false })
    expect(parseNotification('n2', {}).read).toBe(false)
  })

  it('counts unread', () => {
    expect(unreadCount([parseNotification('a', { read: true }), parseNotification('b', {}), parseNotification('c', { read: false })])).toBe(2)
  })

  it('opens the lead, or Tasks when there is no lead', () => {
    expect(notificationHash(parseNotification('a', { leadId: 'L 1' }))).toBe('#/leads/L%201')
    expect(notificationHash(parseNotification('b', { kind: 'task_due' }))).toBe('#/tasks')
  })
})
