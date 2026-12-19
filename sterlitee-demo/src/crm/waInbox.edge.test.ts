import { describe, expect, it } from 'vitest'
import { countBy, groupConversations, isWindowOpen, istDay, statusCountsToday, uniqueRecipientsToday, type WaMessage } from './waInbox'

const NOW = Date.parse('2026-12-19T10:00:00Z')
const DAY = 24 * 3600_000
const iso = (ms: number) => new Date(ms).toISOString()

describe('groupConversations edges', () => {
  it('returns [] for the empty list', () => {
    expect(groupConversations([], NOW)).toEqual([])
  })
  it('drops messages with no, empty or undefined leadId', () => {
    const rows = groupConversations([{ direction: 'in', text: 'a', at: iso(NOW) }, { leadId: '', direction: 'in', text: 'b', at: iso(NOW) }, { leadId: undefined, direction: 'out' }], NOW)
    expect(rows).toEqual([])
  })
  it('a lead with only outbound messages has no inbound time and a closed window', () => {
    const rows = groupConversations([{ leadId: 'L', direction: 'out', body: 'one', at: iso(NOW - 1000) }, { leadId: 'L', direction: 'out', body: 'two', at: iso(NOW - 10) }], NOW)
    expect(rows).toEqual([{ leadId: 'L', messages: 2, lastInboundAt: '', lastAt: iso(NOW - 10), preview: 'two', windowOpen: false }])
  })
  it('sorts by last inbound even when an outbound-only lead has a newer message', () => {
    const rows = groupConversations([
      { leadId: 'OUT', direction: 'out', body: 'x', at: iso(NOW) },
      { leadId: 'OLD', direction: 'in', text: 'x', at: iso(NOW - 3 * DAY) },
      { leadId: 'NEW', direction: 'in', text: 'x', at: iso(NOW - 1000) },
    ], NOW)
    expect(rows.map(row => row.leadId)).toEqual(['NEW', 'OLD', 'OUT'])
  })
  it('breaks ties on equal times by leadId, so order is stable', () => {
    const at = iso(NOW - 1000)
    const messages: WaMessage[] = [{ leadId: 'b', direction: 'in', at }, { leadId: 'a', direction: 'in', at }, { leadId: 'c', direction: 'in', at }]
    expect(groupConversations(messages, NOW).map(row => row.leadId)).toEqual(['a', 'b', 'c'])
    expect(groupConversations([...messages].reverse(), NOW).map(row => row.leadId)).toEqual(['a', 'b', 'c'])
  })
  it('messages with missing or garbage times sort as oldest and keep an empty lastAt', () => {
    const rows = groupConversations([{ leadId: 'X', direction: 'in', text: 'no time' }, { leadId: 'Y', direction: 'in', text: 'bad', at: 'junk' }, { leadId: 'Z', direction: 'in', text: 'ok', at: iso(NOW - 5) }], NOW)
    expect(rows.map(row => row.leadId)).toEqual(['Z', 'X', 'Y'])
    expect(rows[1]).toMatchObject({ lastAt: '', windowOpen: false })
  })
  it('previews text, then body, then template, trimmed; empty when none', () => {
    const rows = groupConversations([
      { leadId: 'A', direction: 'in', text: '  hi  ', at: iso(NOW) },
      { leadId: 'B', direction: 'out', body: 'b', at: iso(NOW - 1) },
      { leadId: 'C', direction: 'out', template: 'promo', at: iso(NOW - 2) },
      { leadId: 'D', direction: 'in', at: iso(NOW - 3) },
    ], NOW)
    expect(Object.fromEntries(rows.map(row => [row.leadId, row.preview]))).toEqual({ A: 'hi', B: 'b', C: '[template promo]', D: '' })
  })
  it('does not treat mixed-case direction as inbound', () => {
    expect(groupConversations([{ leadId: 'L', direction: 'IN', at: iso(NOW) }], NOW)[0].lastInboundAt).toBe('')
  })
})

describe('window badge edges', () => {
  it('is open 1 ms before 24 h and closed at 24 h and 24 h + 1 ms', () => {
    expect(isWindowOpen(iso(NOW - DAY + 1), NOW)).toBe(true)
    expect(isWindowOpen(iso(NOW - DAY), NOW)).toBe(false)
    expect(isWindowOpen(iso(NOW - DAY - 1), NOW)).toBe(false)
  })
  it('tolerates 60 s of clock skew into the future and no more', () => {
    expect(isWindowOpen(iso(NOW + 60_000), NOW)).toBe(true)
    expect(isWindowOpen(iso(NOW + 60_001), NOW)).toBe(false)
  })
  it('the conversation row flag matches isWindowOpen', () => {
    const at = iso(NOW - DAY + 1)
    expect(groupConversations([{ leadId: 'L', direction: 'in', at }], NOW)[0].windowOpen).toBe(true)
    expect(groupConversations([{ leadId: 'L', direction: 'in', at: iso(NOW - DAY) }], NOW)[0].windowOpen).toBe(false)
  })
})

describe('istDay edges', () => {
  it('rolls over exactly at 18:30:00.000Z', () => {
    expect(istDay(Date.parse('2026-12-19T18:29:59.999Z'))).toBe('2026-12-19')
    expect(istDay(Date.parse('2026-12-19T18:30:00.000Z'))).toBe('2026-12-20')
  })
  it('accepts ISO strings with offsets', () => {
    expect(istDay('2026-12-20T00:00:00+05:30')).toBe('2026-12-20')
    expect(istDay('2026-12-19T23:59:59+05:30')).toBe('2026-12-19')
  })
  it('crosses year and leap-day boundaries', () => {
    expect(istDay(Date.parse('2026-12-31T18:30:00Z'))).toBe('2027-01-01')
    expect(istDay(Date.parse('2028-02-28T18:30:00Z'))).toBe('2028-02-29')
  })
  it('maps a garbage string to the epoch day instead of throwing', () => {
    expect(istDay('junk')).toBe('1970-01-01')
  })
  // Known bug: a NaN number reaches toISOString and throws RangeError.
  it('does not throw on NaN', () => {
    expect(() => istDay(Number.NaN)).not.toThrow()
  })
})

describe('status counts and recipients edges', () => {
  const midnight = Date.parse('2026-12-19T18:30:00Z') // 00:00 IST on the 20th
  it('a message 1 ms before IST midnight is yesterday once midnight passes', () => {
    const messages: WaMessage[] = [{ direction: 'out', to: '1', status: 'sent', at: iso(midnight - 1) }, { direction: 'out', to: '2', status: 'read', at: iso(midnight) }]
    expect(statusCountsToday(messages, midnight)).toEqual({ sent: 1, delivered: 1, read: 1, failed: 0 })
    expect(statusCountsToday(messages, midnight - 1)).toEqual({ sent: 1, delivered: 0, read: 0, failed: 0 })
    expect(uniqueRecipientsToday(messages, midnight)).toBe(1)
  })
  it('ignores inbound, timeless and garbage-time messages', () => {
    const messages: WaMessage[] = [{ direction: 'in', status: 'read', at: iso(NOW) }, { direction: 'out', status: 'read' }, { direction: 'out', status: 'read', at: 'junk' }]
    expect(statusCountsToday(messages, NOW)).toEqual({ sent: 0, delivered: 0, read: 0, failed: 0 })
    expect(uniqueRecipientsToday(messages, NOW)).toBe(0)
  })
  it('counts unknown or missing statuses as sent and failed as failed only', () => {
    const at = iso(NOW)
    expect(statusCountsToday([{ direction: 'out', at }, { direction: 'out', status: 'weird', at }, { direction: 'out', status: 'failed', at }], NOW)).toEqual({ sent: 2, delivered: 0, read: 0, failed: 1 })
  })
  it('recipients fall back from to, to leadId, and skip messages with neither', () => {
    const at = iso(NOW)
    expect(uniqueRecipientsToday([{ direction: 'out', to: '9', at }, { direction: 'out', leadId: 'L', at }, { direction: 'out', leadId: 'L', at }, { direction: 'out', at }], NOW)).toBe(2)
  })
  it('countBy returns {} for an empty list and buckets empty keys as UNKNOWN', () => {
    expect(countBy([], () => 'x')).toEqual({})
    expect(countBy([1, 2], () => '')).toEqual({ UNKNOWN: 2 })
  })
})
