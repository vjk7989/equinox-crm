import { describe, expect, it } from 'vitest'
import { computeSlots, DEFAULT_VISIT_SLOTS, DEFAULT_WEBSITE, enquiryNote, isSlotOpen, cleanText, cleanUrl, originFields, sanitizeVisitSlots, slotInstant, parseEnquiry, sanitizeWebsite, type WebsiteEnquiry } from './websiteLib'

const ok = (body: Record<string, unknown>) => {
  const result = parseEnquiry({ name: 'Test Person', mobile: '9876500001', ...body })
  if ('error' in result) throw new Error(`unexpected error: ${result.error}`)
  return result
}
const errorOf = (body: unknown) => {
  const result = parseEnquiry(body)
  return 'error' in result ? result.error : null
}

describe('sanitizeWebsite', () => {
  it.each([undefined, null, 'x', 3, [], {}])('%j → defaults without an assignees key', raw => {
    const result = sanitizeWebsite(raw)
    expect(result).toEqual(DEFAULT_WEBSITE)
    expect(result).not.toHaveProperty('assignees')
  })

  it('matchEmail is on unless explicitly false', () => {
    expect(sanitizeWebsite({}).matchEmail).toBe(true)
    expect(sanitizeWebsite({ matchEmail: 'no' }).matchEmail).toBe(true)
    expect(sanitizeWebsite({ matchEmail: false }).matchEmail).toBe(false)
  })

  it('enabled and skipAway are true unless explicitly false', () => {
    expect(sanitizeWebsite({ enabled: 'no', skipAway: 0 })).toMatchObject({ enabled: true, skipAway: true })
    expect(sanitizeWebsite({ enabled: false, skipAway: false })).toMatchObject({ enabled: false, skipAway: false })
  })

  it('pausedBehaviour: keepUnassigned kept, anything else refuse', () => {
    expect(sanitizeWebsite({ pausedBehaviour: 'keepUnassigned' }).pausedBehaviour).toBe('keepUnassigned')
    expect(sanitizeWebsite({ pausedBehaviour: 'KEEPUNASSIGNED' }).pausedBehaviour).toBe('refuse')
  })

  it('assignees only from an array: trimmed, blanks and non-strings removed, empty kept, at most 100', () => {
    expect(sanitizeWebsite({ assignees: 'Ravi' })).not.toHaveProperty('assignees')
    expect(sanitizeWebsite({ assignees: [' Ravi ', '', 4, 'Meera'] }).assignees).toEqual(['Ravi', 'Meera'])
    expect(sanitizeWebsite({ assignees: [] }).assignees).toEqual([])
    expect(sanitizeWebsite({ assignees: Array.from({ length: 150 }, (_, index) => `P${index}`) }).assignees).toHaveLength(100)
  })

  it('project and status: blank falls back, trimmed, clipped (80 / 60)', () => {
    expect(sanitizeWebsite({ defaultProject: '  ', defaultStatus: ' pre-interested ' })).toMatchObject({ defaultProject: 'Sterlitee Regal Park', defaultStatus: 'pre-interested' })
    const long = sanitizeWebsite({ defaultProject: 'P'.repeat(200), defaultStatus: 'S'.repeat(200) })
    expect([long.defaultProject.length, long.defaultStatus.length]).toEqual([80, 60])
  })
})

describe('parseEnquiry', () => {
  it.each([null, undefined, 'text', 5, [], [{ name: 'x' }]])('non-object %j → error', body => {
    expect(errorOf(body)).toBe('Send a JSON object')
  })

  it('name is required (blank after trim counts as missing) and clipped to 100', () => {
    expect(errorOf({ name: '   ', mobile: '9876500001' })).toBe('Name is required')
    expect(errorOf({ mobile: '9876500001' })).toBe('Name is required')
    expect(ok({ name: `  ${'N'.repeat(150)}  ` }).name).toHaveLength(100)
  })

  it('mobile is required', () => {
    expect(errorOf({ name: 'A' })).toBe('A valid mobile number is required')
    expect(errorOf({ name: 'A', mobile: '' })).toBe('A valid mobile number is required')
  })

  it('Indian formats normalise to 10 digits with the default country code 91', () => {
    for (const mobile of ['+91 98765 00001', '919876500001', '09876500001', '098765-00001', 9876500001]) expect(ok({ mobile }).phone).toBe('9876500001')
  })

  it('length after normalising: 8 and 15 digits accepted, 7 and 16 refused', () => {
    expect(ok({ mobile: '12345678' }).phone).toBe('12345678')
    expect(ok({ mobile: '123456789012345' }).phone).toBe('123456789012345')
    expect(errorOf({ name: 'A', mobile: '1234567' })).toBe('A valid mobile number is required')
    expect(errorOf({ name: 'A', mobile: '1234567890123456' })).toBe('A valid mobile number is required')
  })

  it('an explicit country code strips that code instead', () => {
    expect(ok({ mobile: '+44 7700 900123', countryCode: '+44' }).phone).toBe('7700900123')
    expect(ok({ mobile: '+44 7700 900123', countryCode: 'abc' }).phone).toBe('447700900123')
  })

  it('email: optional, trimmed, lower-cased, validated', () => {
    expect(ok({}).email).toBe('')
    expect(ok({ email: '  Test.Person@Example.COM ' }).email).toBe('test.person@example.com')
    for (const email of ['not-an-email', 'a@b', 'a b@c.com', '@example.com']) expect(errorOf({ name: 'A', mobile: '9876500001', email })).toBe('Email is not valid')
  })

  it('clips source 60, pageUrl 300, message 1000, tracking 200', () => {
    const result = ok({ source: 'S'.repeat(80), pageUrl: 'https://example.com/' + 'p'.repeat(400), message: 'M'.repeat(1500), utm_source: 'u'.repeat(300), gclid: 'g'.repeat(300) })
    expect([result.source.length, result.pageUrl.length, result.message.length]).toEqual([60, 300, 1000])
    expect(result.tracking.map(item => item.value.length)).toEqual([200, 200])
  })

  it('tracking keeps only present values, in a fixed order with readable labels', () => {
    const result = ok({ fbclid: 'fb1', utm_campaign: 'winter', utm_source: 'google', utm_medium: '', unknown_param: 'x' })
    expect(result.tracking).toEqual([{ label: 'UTM source', value: 'google' }, { label: 'UTM campaign', value: 'winter' }, { label: 'FBCLID', value: 'fb1' }])
  })

  it('non-string optional fields are ignored (numbers become text)', () => {
    const result = ok({ source: { evil: true }, message: ['x'], utm_term: 42 })
    expect(result.source).toBe('')
    expect(result.message).toBe('')
    expect(result.tracking).toEqual([{ label: 'UTM term', value: '42' }])
  })
})

describe('enquiryNote', () => {
  const enquiry = (extra: Partial<WebsiteEnquiry> = {}): WebsiteEnquiry => ({ name: 'A', email: '', phone: '9876500001', source: '', pageUrl: '', message: '', tracking: [], ...extra })

  it('heading only when nothing else is known', () => {
    expect(enquiryNote('New website enquiry', enquiry())).toBe('New website enquiry')
  })

  it('lists button, page, message and tracking lines in order', () => {
    expect(enquiryNote('New website enquiry', enquiry({ source: 'Book a visit', pageUrl: 'https://example.com/plots', message: 'Call me', tracking: [{ label: 'UTM source', value: 'google' }] }))).toBe(
      ['New website enquiry', 'Button: Book a visit', 'Page: https://example.com/plots', 'Message: Call me', 'UTM source: google'].join('\n'),
    )
  })
})

describe('visit slots', () => {
  const NOW = new Date('2026-12-16T10:00:00.000Z') // Wed 15:30 IST
  const config = (extra = {}) => ({ ...DEFAULT_VISIT_SLOTS, ...extra })

  it('defaults to every 30 minutes from 10:00 to 18:00', () => {
    expect(DEFAULT_VISIT_SLOTS).toMatchObject({ enabled: true, days: [0, 1, 2, 3, 4, 5, 6], daysAhead: 30, minLeadHours: 2 })
    expect(DEFAULT_VISIT_SLOTS.times).toHaveLength(17)
    expect(DEFAULT_VISIT_SLOTS.times[0]).toBe('10:00')
    expect(DEFAULT_VISIT_SLOTS.times[1]).toBe('10:30')
    expect(DEFAULT_VISIT_SLOTS.times[16]).toBe('18:00')
    expect(DEFAULT_WEBSITE.visitSlots).toEqual(DEFAULT_VISIT_SLOTS)
  })

  it('sanitises with defaults and ranges', () => {
    expect(sanitizeVisitSlots(undefined)).toEqual(DEFAULT_VISIT_SLOTS)
    expect(sanitizeVisitSlots({ times: ['17:00', '09:30', '09:30', '25:00', 'x'], days: [3, 1, 1, 9], daysAhead: 99, minLeadHours: -1, enabled: false })).toEqual({ ...DEFAULT_VISIT_SLOTS, times: ['09:30', '17:00'], days: [1, 3], enabled: false })
    expect(sanitizeVisitSlots({ daysAhead: 60, minLeadHours: 72 })).toMatchObject({ daysAhead: 60, minLeadHours: 72 })
    expect(sanitizeVisitSlots({ times: [], days: [] })).toMatchObject({ times: [], days: [] })
    expect(sanitizeVisitSlots({ perSlot: 2 })).not.toHaveProperty('perSlot')
  })

  it('maps an IST slot to its instant', () => {
    expect(slotInstant('2026-12-17', '10:00')?.toISOString()).toBe('2026-12-17T04:30:00.000Z')
    expect(slotInstant('2026-12-17', '00:30')?.toISOString()).toBe('2026-12-16T19:00:00.000Z')
    expect(slotInstant('2026-02-31', '10:00')).toBeNull()
    expect(slotInstant('2026-12-17', '24:00')).toBeNull()
  })

  it('applies the minimum notice cutoff', () => {
    expect(computeSlots(config(), NOW)[0]).toEqual({ date: '2026-12-16', times: ['17:30', '18:00'] }) // 15:30 + 2h = 17:30 IST
    expect(computeSlots(config({ minLeadHours: 0 }), NOW)[0].times[0]).toBe('15:30')
  })

  it('lists only dates inside daysAhead', () => {
    const slots = computeSlots(config({ minLeadHours: 0, daysAhead: 2 }), NOW)
    expect(slots.map(item => item.date)).toEqual(['2026-12-16', '2026-12-17', '2026-12-18'])
    expect(slots[1].times).toEqual(DEFAULT_VISIT_SLOTS.times)
  })

  it('uses IST day boundaries', () => {
    const lateNight = new Date('2026-12-16T19:00:00.000Z') // 00:30 IST on the 17th
    expect(computeSlots(config({ minLeadHours: 0, daysAhead: 1 }), lateNight)[0].date).toBe('2026-12-17')
  })

  it('skips disabled weekdays and omits empty dates', () => {
    const slots = computeSlots(config({ days: [4], minLeadHours: 0, daysAhead: 8 }), NOW) // Thursdays only
    expect(slots.map(item => item.date)).toEqual(['2026-12-17', '2026-12-24'])
  })

  it('returns nothing when disabled and rejects times that are not configured', () => {
    expect(computeSlots(config({ enabled: false }), NOW)).toEqual([])
    expect(isSlotOpen(config(), '2026-12-17', '10:05', NOW)).toBe(false)
    expect(isSlotOpen(config(), '2027-02-30', '10:00', NOW)).toBe(false)
    expect(isSlotOpen(config(), '2027-03-01', '10:00', NOW)).toBe(false) // beyond 30 days
    expect(isSlotOpen(config(), '2026-12-17', '10:00', NOW)).toBe(true)
  })
})

describe('parseEnquiry visit', () => {
  it('passes a visit through, keeps absent as absent, email stays optional', () => {
    expect(ok({ visit: { date: '2026-12-17', time: '10:00' } }).visit).toEqual({ date: '2026-12-17', time: '10:00' })
    expect(ok({}).visit).toBeUndefined()
    expect(ok({ visit: { date: '2026-12-205', time: '10:301' } }).visit).toEqual({ date: '2026-12-205', time: '10:301' })
    expect(ok({ visit: 'soon' }).visit).toEqual({ date: '', time: '' })
    expect(ok({}).email).toBe('')
  })
})

describe('origin (OA1.6)', () => {
  it('maps utm values, landing page and referrer to lead fields', () => {
    const result = ok({ pageUrl: 'https://x.in/form', utm_source: 'google', utm_medium: 'cpc', utm_campaign: 'winter', utm_content: 'ad1', utm_term: 'plots', landingPage: 'https://x.in/lp', referrer: 'https://google.com/' })
    expect(originFields(result.origin)).toEqual({ firstSource: 'google', medium: 'cpc', campaign: 'winter', adName: 'ad1', term: 'plots', landingPage: 'https://x.in/lp', referrer: 'https://google.com/' })
  })

  it('falls back to Website and the submit page, dropping empty values', () => {
    expect(originFields(ok({ pageUrl: 'https://x.in/form' }).origin)).toEqual({ firstSource: 'Website', landingPage: 'https://x.in/form' })
  })
})

describe('cleanText and cleanUrl vectors (same list in the website repo functions/src/attribution.sync.test.ts)', () => {
  const text: [unknown, string][] = [['<b>x</b> y', 'x y'], ['a\u0000b\tc', 'a b c'], ['  a   b ', 'a b'], [['a'], ''], ['😀😀', '😀😀']]
  const urls: [unknown, string][] = [['https://a.in/x', 'https://a.in/x'], ['javascript:alert(1)', ''], ['//evil.com', ''], ['ftp://a.in', ''], [' HTTP://a.in ', 'HTTP://a.in'], [42, '']]
  it.each(text)('cleanText %j', (input, expected) => expect(cleanText(input, 50)).toBe(expected))
  it.each(urls)('cleanUrl %j', (input, expected) => expect(cleanUrl(input, 300)).toBe(expected))
})
