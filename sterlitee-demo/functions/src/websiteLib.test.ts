import { describe, expect, it } from 'vitest'
import { DEFAULT_WEBSITE, enquiryNote, parseEnquiry, sanitizeWebsite, type WebsiteEnquiry } from './websiteLib'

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
