import { describe, expect, it, vi } from 'vitest'

vi.mock('firebase/firestore', () => ({ collection: vi.fn(), doc: vi.fn(), limit: vi.fn(), onSnapshot: vi.fn(), orderBy: vi.fn(), query: vi.fn(), updateDoc: vi.fn(), where: vi.fn() }))
vi.mock('../firebase', () => ({ db: {} }))

const { notificationHash, notificationLabel, parseNotification, unreadCount } = await import('./notifications')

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

  it('a submitted questionnaire opens Settings → Questionnaire with a label', () => {
    const item = parseNotification('q', { kind: 'questionnaire_submitted', leadId: '', title: 'Sales answered', toEmail: 'info@sterlitee.com' })
    expect(notificationHash(item)).toBe('#/settings/crm/questionnaire')
    expect(notificationLabel(item)).toBe('Questionnaire submitted')
    expect(notificationLabel(parseNotification('t', { kind: 'task_due' }))).toBe('')
  })

  it('Meta notifications open the hub (alerts on the Alerts tab) with a label', () => {
    for (const [kind, label, hash] of [['meta_spend_alert', 'Meta spend alert', '#/meta/alerts'], ['meta_change_applied', 'Meta change', '#/meta']]) {
      const item = parseNotification('m', { kind, leadId: '', title: 'x' })
      expect(notificationHash(item)).toBe(hash)
      expect(notificationLabel(item)).toBe(label)
    }
  })
})
