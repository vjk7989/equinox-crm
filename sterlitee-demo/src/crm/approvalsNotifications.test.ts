import { describe, expect, it, vi } from 'vitest'

vi.mock('firebase/firestore', () => ({ collection: vi.fn(), doc: vi.fn(), limit: vi.fn(), onSnapshot: vi.fn(), orderBy: vi.fn(), query: vi.fn(), updateDoc: vi.fn(), where: vi.fn() }))
vi.mock('../firebase', () => ({ db: {} }))
const { notificationHash, notificationLabel, parseNotification } = await import('./notifications')

describe('approval notifications', () => {
  it.each([['approval_pending', 'Approval needed'], ['approval_decided', 'Approval decided']])('%s opens Approvals with a label', (kind, label) => {
    const item = parseNotification('n', { kind, leadId: '', title: 't' })
    expect(notificationHash(item)).toBe('#/approvals')
    expect(notificationLabel(item)).toBe(label)
  })
  it('other kinds are unchanged, including prototype names', () => {
    expect(notificationHash(parseNotification('n', { kind: 'lead_assigned', leadId: 'L1' }))).toBe('#/leads/L1')
    expect(notificationLabel(parseNotification('n', { kind: 'constructor' }))).toBe('')
    expect(notificationLabel(parseNotification('n', { kind: 'questionnaire_submitted' }))).toBe('Questionnaire submitted')
  })
})
