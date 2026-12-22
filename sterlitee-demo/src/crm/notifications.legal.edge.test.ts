// R8: what a legal reminder shows and opens in the bell.
import { describe, expect, it, vi } from 'vitest'

vi.mock('../firebase', () => ({ db: {}, auth: {}, storage: {}, functions: {}, app: {} }))
const { notificationHash, notificationLabel, parseNotification } = await import('./notifications')

// As functions/src/legal/reminders.ts writes them.
const notice = (title: string) => parseNotification('legal-x-due-2027-06-15-7-mgr@x.com', { toEmail: 'mgr@x.com', kind: 'legal_reminder', leadId: '', title, at: '2027-06-08T03:30:00.000Z', read: false })

describe('a legal reminder', () => {
  it('is labelled and keeps the words the server chose', () => {
    const item = notice('A legal reminder needs your attention')
    expect(notificationLabel(item)).toBe('Legal reminder')
    expect(item).toMatchObject({ title: 'A legal reminder needs your attention', read: false, leadId: '' })
  })
  it('opens the legal register: a restricted one has no task to find', () => {
    expect(notificationHash(notice('A legal reminder needs your attention'))).toBe('#/legal')
  })
  it('changes no other kind', () => {
    const open = (kind: string, leadId = '') => notificationHash(parseNotification('n', { kind, leadId }))
    expect([open('lead_assigned', 'l 1'), open('workflow_step'), open('approval_pending'), open('partner_expiry'), open('legal'), open('')])
      .toEqual(['#/leads/l%201', '#/tasks', '#/approvals', '#/partners', '#/tasks', '#/tasks'])
    expect(['legal', 'constructor', '__proto__'].map(kind => notificationLabel(parseNotification('n', { kind })))).toEqual(['', '', ''])
  })
})
