import { describe, expect, it } from 'vitest'
import { DEFAULT_CRM_BASE_URL, DEFAULT_SCHEDULING, SCHEDULE_KINDS, sanitizeScheduling } from './schedulingLib'

// Edge cases for the admin scheduling settings (bounds, reminders, link base).
describe('sanitizeScheduling edges', () => {
  it.each([undefined, null, 'x', 42, [], {}])('%j → defaults', raw => {
    expect(sanitizeScheduling(raw)).toEqual(DEFAULT_SCHEDULING)
  })

  it('keeps valid kind settings and fills the rest from defaults', () => {
    const result = sanitizeScheduling({ kinds: { call: { label: ' Phone call ', defaultMinutes: 20, fallbackMinutes: 45, reminders: [5, 30] } } })
    expect(result.kinds.call).toEqual({ label: 'Phone call', defaultMinutes: 20, fallbackMinutes: 45, reminders: [5, 30] })
    expect(result.kinds.site_visit).toEqual(DEFAULT_SCHEDULING.kinds.site_visit)
  })

  it('labels: blank falls back, long ones are cut to 30 characters', () => {
    const result = sanitizeScheduling({ kinds: { task: { label: '   ' }, meeting: { label: 'M'.repeat(50) } } })
    expect(result.kinds.task.label).toBe('Task')
    expect(result.kinds.meeting.label).toHaveLength(30)
  })

  describe('reminders', () => {
    const remindersOf = (reminders: unknown) => sanitizeScheduling({ kinds: { call: { reminders } } }).kinds.call.reminders

    it('an explicit empty list means no reminders; a non-array keeps the default', () => {
      expect(remindersOf([])).toEqual([])
      expect(remindersOf('10')).toEqual([10])
    })

    it('at most 5, duplicates removed', () => {
      expect(remindersOf([1, 2, 2, 3, 4, 5, 6, 7])).toEqual([1, 2, 3, 4, 5])
    })

    it('range 0 to 40320 minutes (4 weeks, the Google Calendar limit), both ends', () => {
      expect(remindersOf([0, 40320])).toEqual([0, 40320])
      expect(remindersOf([-1, 40321])).toEqual([])
    })

    it('non-integers are dropped', () => {
      expect(remindersOf([1.5, '10', null, 15])).toEqual([15])
    })
  })

  describe('duration bounds', () => {
    it('min 1..240 and max up to 1440; out of range falls back', () => {
      expect(sanitizeScheduling({ minMinutes: 0, maxMinutes: 2000 })).toMatchObject({ minMinutes: 5, maxMinutes: 480 })
      expect(sanitizeScheduling({ minMinutes: 1, maxMinutes: 1440 })).toMatchObject({ minMinutes: 1, maxMinutes: 1440 })
      expect(sanitizeScheduling({ minMinutes: 241 })).toMatchObject({ minMinutes: 5 })
      expect(sanitizeScheduling({ minMinutes: 10.5 })).toMatchObject({ minMinutes: 5 })
    })

    it('max must be greater than min', () => {
      expect(sanitizeScheduling({ minMinutes: 60, maxMinutes: 30 }).maxMinutes).toBe(480)
      expect(sanitizeScheduling({ minMinutes: 60, maxMinutes: 61 }).maxMinutes).toBe(61)
      const equal = sanitizeScheduling({ minMinutes: 60, maxMinutes: 60 })
      expect(equal.maxMinutes).toBeGreaterThan(equal.minMinutes)
    })

    it('fallback minutes 1..1440', () => {
      const result = sanitizeScheduling({ kinds: { call: { fallbackMinutes: 0 }, task: { fallbackMinutes: 1440 }, meeting: { fallbackMinutes: 1441 } } })
      expect([result.kinds.call.fallbackMinutes, result.kinds.task.fallbackMinutes, result.kinds.meeting.fallbackMinutes]).toEqual([30, 1440, 30])
    })
  })

  describe('crmBaseUrl', () => {
    it.each([
      ['https://crm.example.com', 'https://crm.example.com'],
      ['https://crm.example.com/', 'https://crm.example.com'],
      ['  https://crm.example.com/app//  ', 'https://crm.example.com/app'],
    ])('%j → %j', (raw, expected) => {
      expect(sanitizeScheduling({ crmBaseUrl: raw }).crmBaseUrl).toBe(expected)
    })

    it.each(['http://crm.example.com', 'javascript:alert(1)', 'ftp://x', 'https://', 'https://exa mple.com', 'crm.example.com', '', 42, `https://${'a'.repeat(130)}.com`])('%j falls back to the default', raw => {
      expect(sanitizeScheduling({ crmBaseUrl: raw }).crmBaseUrl).toBe(DEFAULT_CRM_BASE_URL)
    })
  })

  it('covers every schedule kind', () => {
    expect(Object.keys(sanitizeScheduling({}).kinds)).toEqual([...SCHEDULE_KINDS])
  })
})
