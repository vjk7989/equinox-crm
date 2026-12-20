import { describe, expect, it } from 'vitest'
import { DEFAULT_CALL_OUTCOMES, DEFAULT_FOLLOW_UP_SHORTCUTS, sanitizeFollowUpShortcuts, sanitizeQuickItems } from './crmSettings'

describe('quick lists', () => {
  it('fall back to the defaults when missing or unusable', () => {
    expect(sanitizeQuickItems(undefined, DEFAULT_CALL_OUTCOMES)).toEqual(DEFAULT_CALL_OUTCOMES)
    expect(sanitizeQuickItems([{ id: 'x y', label: '' }, 5], DEFAULT_CALL_OUTCOMES)).toEqual(DEFAULT_CALL_OUTCOMES)
    expect(sanitizeFollowUpShortcuts('x')).toEqual(DEFAULT_FOLLOW_UP_SHORTCUTS)
  })
  it('keeps the admin order, hides retired items, drops repeats', () => {
    const list = sanitizeQuickItems([{ id: 'b', label: 'B' }, { id: 'a', label: 'A', active: false }, { id: 'b', label: 'again' }], DEFAULT_CALL_OUTCOMES)
    expect(list).toEqual([{ id: 'b', label: 'B', active: true }, { id: 'a', label: 'A', active: false }])
  })
  it('falls back when nothing is active', () => {
    expect(sanitizeQuickItems([{ id: 'a', label: 'A', active: false }], DEFAULT_CALL_OUTCOMES)).toEqual(DEFAULT_CALL_OUTCOMES)
  })
  it('defaults are as agreed', () => {
    expect(DEFAULT_FOLLOW_UP_SHORTCUTS.map(item => item.label)).toEqual(['Today evening', 'Tomorrow', 'In 3 days', 'Next week'])
  })
  it('validates shortcut days and time', () => {
    const list = sanitizeFollowUpShortcuts([{ id: 'a', label: 'A', days: 2, time: '9:5' }, { id: 'b', label: 'B', days: -1, time: '10:00' }, { id: 'c', label: 'C', days: 5, time: '07:30' }])
    expect(list.map(item => [item.id, item.days, item.time])).toEqual([['a', 2, '10:00'], ['c', 5, '07:30']])
  })
})
