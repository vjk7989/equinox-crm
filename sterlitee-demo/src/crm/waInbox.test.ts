import { describe, expect, it } from 'vitest'
import { countBy, groupConversations, isWindowOpen, istDay, statusCountsToday, uniqueRecipientsToday, type WaMessage } from './waInbox'

const NOW = Date.parse('2026-12-19T10:00:00Z')
const ago = (hours: number) => new Date(NOW - hours * 3600_000).toISOString()

describe('isWindowOpen', () => {
  it('is open under 24 h and closed after', () => {
    expect(isWindowOpen(ago(23), NOW)).toBe(true)
    expect(isWindowOpen(ago(24), NOW)).toBe(false)
    expect(isWindowOpen(ago(30), NOW)).toBe(false)
  })
  it('is closed with no or bad inbound time', () => {
    expect(isWindowOpen(undefined, NOW)).toBe(false)
    expect(isWindowOpen('', NOW)).toBe(false)
    expect(isWindowOpen('nonsense', NOW)).toBe(false)
  })
})

describe('groupConversations', () => {
  const messages: WaMessage[] = [
    { leadId: 'A', direction: 'in', text: 'hello', at: ago(30) },
    { leadId: 'B', direction: 'in', text: 'price?', at: ago(2) },
    { leadId: 'B', direction: 'out', body: 'Sent you the sheet', at: ago(1) },
    { leadId: 'C', direction: 'out', template: 'promo', at: ago(5) },
    { leadId: 'A', direction: 'in', text: 'anyone?', at: ago(10) },
    { direction: 'in', text: 'orphan', at: ago(1) },
  ]
  const rows = groupConversations(messages, NOW)
  it('sorts by last inbound, never-inbound last, and drops messages without a lead', () => {
    expect(rows.map(row => row.leadId)).toEqual(['B', 'A', 'C'])
  })
  it('uses the newest message as preview and flags the window', () => {
    expect(rows[0]).toMatchObject({ preview: 'Sent you the sheet', windowOpen: true, messages: 2, lastInboundAt: ago(2) })
    expect(rows[1]).toMatchObject({ preview: 'anyone?', windowOpen: true })
    expect(rows[2]).toMatchObject({ preview: '[template promo]', windowOpen: false, lastInboundAt: '' })
  })
})

describe('today (IST day)', () => {
  it('rolls over at IST midnight', () => {
    expect(istDay(Date.parse('2026-12-19T18:29:00Z'))).toBe('2026-12-19')
    expect(istDay(Date.parse('2026-12-19T18:31:00Z'))).toBe('2026-12-20')
  })
  const out: WaMessage[] = [
    { direction: 'out', to: '9111', status: 'read', at: '2026-12-19T05:00:00Z' },
    { direction: 'out', to: '9111', status: 'sent', at: '2026-12-19T06:00:00Z' },
    { direction: 'out', to: '9222', status: 'delivered', at: '2026-12-19T07:00:00Z' },
    { direction: 'out', to: '9333', status: 'failed', at: '2026-12-19T08:00:00Z' },
    { direction: 'out', to: '9444', status: 'sent', at: '2026-12-18T18:00:00Z' }, // 23:30 IST yesterday
    { direction: 'out', to: '9555', status: 'sent', at: '2026-12-18T19:00:00Z' }, // 00:30 IST today
    { direction: 'in', to: '9666', status: 'received', at: '2026-12-19T08:00:00Z' },
  ]
  it('counts unique recipients of outbound messages today', () => {
    expect(uniqueRecipientsToday(out, NOW)).toBe(4)
  })
  it('counts sent, delivered, read and failed cumulatively', () => {
    expect(statusCountsToday(out, NOW)).toEqual({ sent: 4, delivered: 2, read: 1, failed: 1 })
  })
  it('is zero for no messages', () => {
    expect(uniqueRecipientsToday([], NOW)).toBe(0)
    expect(statusCountsToday([], NOW)).toEqual({ sent: 0, delivered: 0, read: 0, failed: 0 })
  })
})

describe('countBy', () => {
  it('groups by key with a fallback', () => {
    expect(countBy([{ s: 'APPROVED' }, { s: 'APPROVED' }, { s: 'REJECTED' }, {}] as { s?: string }[], item => item.s)).toEqual({ APPROVED: 2, REJECTED: 1, UNKNOWN: 1 })
  })
})
