import { describe, expect, it } from 'vitest'
import { DEFAULT_CRM_BASE_URL, DEFAULT_SCHEDULING, SCHEDULE_KINDS, TIME_ZONE, sanitizeScheduling } from './schedulingLib'

describe('scheduling defaults (today\'s behaviour)', () => {
  it('labels, durations and reminders per kind', () => {
    expect(DEFAULT_SCHEDULING.kinds).toEqual({
      call: { label: 'Call', defaultMinutes: 15, fallbackMinutes: 30, reminders: [10] },
      site_visit: { label: 'Site visit', defaultMinutes: 60, fallbackMinutes: 60, reminders: [60, 15] },
      meeting: { label: 'Meeting', defaultMinutes: 30, fallbackMinutes: 30, reminders: [10] },
      task: { label: 'Task', defaultMinutes: 15, fallbackMinutes: 30, reminders: [10] },
    })
    expect([DEFAULT_SCHEDULING.minMinutes, DEFAULT_SCHEDULING.maxMinutes, DEFAULT_SCHEDULING.crmBaseUrl]).toEqual([5, 480, 'https://regal-park-crm.web.app'])
    expect(TIME_ZONE).toBe('Asia/Kolkata')
  })

  it.each([undefined, null, 'x', [], {}])('%p -> defaults', raw => {
    expect(sanitizeScheduling(raw)).toEqual(DEFAULT_SCHEDULING)
  })
})

describe('sanitizeScheduling', () => {
  it('labels trimmed and clipped to 30; blank keeps the built-in label', () => {
    const result = sanitizeScheduling({ kinds: { call: { label: '  Phone call ' }, meeting: { label: '   ' }, task: { label: 'x'.repeat(40) } } })
    expect(result.kinds.call.label).toBe('Phone call')
    expect(result.kinds.meeting.label).toBe('Meeting')
    expect(result.kinds.task.label).toHaveLength(30)
  })

  it('custom min and max are kept within 1..240 and min..1440', () => {
    expect(sanitizeScheduling({ minMinutes: 10, maxMinutes: 120 })).toMatchObject({ minMinutes: 10, maxMinutes: 120 })
    expect(sanitizeScheduling({ minMinutes: 0 }).minMinutes).toBe(5)
    expect(sanitizeScheduling({ minMinutes: 241 }).minMinutes).toBe(5)
    expect(sanitizeScheduling({ minMinutes: 7.5 }).minMinutes).toBe(5)
    expect(sanitizeScheduling({ maxMinutes: 1440 }).maxMinutes).toBe(1440)
    expect(sanitizeScheduling({ maxMinutes: 1441 }).maxMinutes).toBe(480)
    expect(sanitizeScheduling({ minMinutes: 60, maxMinutes: 30 }).maxMinutes).toBe(480)
  })

  it('min equal to max is refused: both fall back to 5..480', () => {
    expect(sanitizeScheduling({ minMinutes: 60, maxMinutes: 60 })).toMatchObject({ minMinutes: 5, maxMinutes: 480 })
  })

  it('a stored default duration outside min..max falls back', () => {
    expect(sanitizeScheduling({ kinds: { call: { defaultMinutes: 2 } } }).kinds.call.defaultMinutes).toBe(15)
    expect(sanitizeScheduling({ minMinutes: 10, maxMinutes: 120, kinds: { meeting: { defaultMinutes: 90 } } }).kinds.meeting.defaultMinutes).toBe(90)
  })

  // The schedule form opens with defaultMinutes, which buildScheduledRow then checks against min..max.
  it.each(SCHEDULE_KINDS)('%s: every default duration lies within a raised minimum (30)', kind => {
    const result = sanitizeScheduling({ minMinutes: 30 })
    expect(result.kinds[kind].defaultMinutes).toBeGreaterThanOrEqual(30)
  })

  it.each(SCHEDULE_KINDS)('%s: every default duration lies within a lowered maximum (45)', kind => {
    const result = sanitizeScheduling({ maxMinutes: 45 })
    expect(result.kinds[kind].defaultMinutes).toBeLessThanOrEqual(45)
  })

  it('reminders: whole minutes 0..40320 (Google Calendar max), de-duplicated, at most 5; an explicit empty list means none', () => {
    expect(sanitizeScheduling({ kinds: { call: { reminders: [40320, 40321, 10, 10, -1, 1.5, 0, 30, 60, 90, 120] } } }).kinds.call.reminders).toEqual([40320, 10, 0, 30, 60])
    expect(sanitizeScheduling({ kinds: { site_visit: { reminders: [] } } }).kinds.site_visit.reminders).toEqual([])
    expect(sanitizeScheduling({ kinds: { site_visit: { reminders: 'x' } } }).kinds.site_visit.reminders).toEqual([60, 15])
  })

  it('fallback minutes 1..1440', () => {
    expect(sanitizeScheduling({ kinds: { task: { fallbackMinutes: 1440 } } }).kinds.task.fallbackMinutes).toBe(1440)
    expect(sanitizeScheduling({ kinds: { task: { fallbackMinutes: 0 } } }).kinds.task.fallbackMinutes).toBe(30)
  })

  it('crmBaseUrl: https only, trailing slashes removed, at most 120 characters', () => {
    expect(sanitizeScheduling({ crmBaseUrl: ' https://crm.sterlitee.com/// ' }).crmBaseUrl).toBe('https://crm.sterlitee.com')
    expect(sanitizeScheduling({ crmBaseUrl: 'https://crm.sterlitee.com/app' }).crmBaseUrl).toBe('https://crm.sterlitee.com/app')
    for (const bad of ['http://crm.sterlitee.com', 'javascript:alert(1)', 'https://', 'https://a b.com', `https://${'a'.repeat(120)}.com`, 7]) {
      expect(sanitizeScheduling({ crmBaseUrl: bad }).crmBaseUrl, String(bad)).toBe(DEFAULT_CRM_BASE_URL)
    }
  })
})
