import { describe, expect, it } from 'vitest'
import { originFields, parseEnquiry, parseOrigin } from './websiteLib'

// OA1.6 edge cases: hostile attribution values sent to the website webhook.
const origin = (extra: Record<string, unknown>) => {
  const result = parseEnquiry({ name: 'Test Person', mobile: '9876500001', pageUrl: 'https://sterlitee.com/plots', ...extra })
  if ('error' in result) throw new Error(result.error)
  return result.origin
}
const LONG = 'a'.repeat(10_000)

describe('length caps', () => {
  it('10k-char values are capped per field', () => {
    const result = origin({ utm_source: LONG, utm_medium: LONG, utm_campaign: LONG, utm_content: LONG, utm_term: LONG, landingPage: 'https://x.in/' + LONG, referrer: 'https://g.com/' + LONG })
    expect(result.firstSource.length).toBe(100)
    expect(result.medium.length).toBe(100)
    expect(result.campaign.length).toBe(200)
    expect(result.adName.length).toBe(200)
    expect(result.term.length).toBe(200)
    expect(result.landingPage.length).toBeLessThanOrEqual(300)
    expect(result.referrer.length).toBeLessThanOrEqual(300)
  })
  it('a cap never leaves half of a surrogate pair', () => {
    const result = origin({ utm_source: 'a'.repeat(99) + '😀' })
    expect(result.firstSource).not.toMatch(/[\uD800-\uDBFF]$/)
  })
})

describe('types', () => {
  it('arrays from repeated query params, objects and null fall back to the defaults', () => {
    for (const bad of [['google', 'meta'], { a: 1 }, null, true]) {
      const result = origin({ utm_source: bad, utm_medium: bad, landingPage: bad, referrer: bad })
      expect(result.firstSource).toBe('Website')
      expect(result.medium).toBe('')
      expect(result.landingPage).toBe('https://sterlitee.com/plots')
      expect(result.referrer).toBe('')
    }
  })
  it('whitespace-only utm_source is "Website"', () => {
    expect(origin({ utm_source: '   \t ' }).firstSource).toBe('Website')
  })
  it('unicode is kept as sent', () => {
    expect(origin({ utm_campaign: 'दिवाली ऑफर', utm_term: 'villa ünd ñ' })).toMatchObject({ campaign: 'दिवाली ऑफर', term: 'villa ünd ñ' })
  })
  it('parseOrigin with no page url and nothing else gives only firstSource after originFields', () => {
    expect(originFields(parseOrigin({}, ''))).toEqual({ firstSource: 'Website' })
  })
})

describe('URL-ish fields must be http(s)', () => {
  it.each(['javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'vbscript:x', 'file:///etc/passwd', '//evil.com/x', 'not a url'])('landingPage %j is not stored', bad => {
    const landing = origin({ landingPage: bad }).landingPage
    expect(landing === '' || landing === 'https://sterlitee.com/plots').toBe(true)
  })
  it.each(['javascript:alert(1)', 'data:text/html,x', 'ftp://x.com/'])('referrer %j is not stored', bad => {
    expect(origin({ referrer: bad }).referrer).toBe('')
  })
  it('a javascript: pageUrl is not used as the landing page fallback', () => {
    expect(origin({ pageUrl: 'javascript:alert(1)' }).landingPage).toBe('')
  })
  it('http and https are kept', () => {
    expect(origin({ landingPage: 'http://x.in/a?utm_source=g', referrer: 'https://www.google.com/' })).toMatchObject({ landingPage: 'http://x.in/a?utm_source=g', referrer: 'https://www.google.com/' })
  })
})

describe('no HTML or script in text fields', () => {
  it.each(['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'])('%s carrying a script tag is stripped', key => {
    const values = Object.values(origin({ [key]: '<script>alert(1)</script><img src=x onerror=alert(1)>spring' }))
    for (const value of values) expect(value).not.toMatch(/[<>]/)
  })
})
