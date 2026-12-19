import { describe, expect, it } from 'vitest'
import { DEFAULT_WHATSAPP, sanitizeWhatsApp } from './waSettings'
import { sanitizeMeta } from './metaSettings'

const limitsOf = (limits: unknown) => sanitizeWhatsApp({ limits }).limits
const quietOf = (quietHours: unknown) => sanitizeWhatsApp({ quietHours }).quietHours

describe('W0.2 sanitizeWhatsApp: defaults (AC)', () => {
  it('defaults match the plan: 21:00-09:00, cap 200, 2 per lead per week, opt-in required, disabled', () => {
    const d = sanitizeWhatsApp(undefined)
    expect(d.quietHours).toEqual({ enabled: true, start: '21:00', end: '09:00', appliesTo: 'automated' })
    expect(d.limits.dailyRecipientCap).toBe(200)
    expect(d.limits.perLeadMarketingPerWeek).toBe(2)
    expect(d.optInRequiredForMarketing).toBe(true)
    expect(d.enabled).toBe(false)
    expect(d).toEqual(DEFAULT_WHATSAPP)
  })

  for (const raw of [null, undefined, 0, 1, '', 'x', true, [], [1, 2], () => 1, NaN]) {
    it(`non-record input ${String(raw)} gives the defaults`, () => {
      expect(sanitizeWhatsApp(raw)).toEqual(DEFAULT_WHATSAPP)
    })
  }

  it('nested blocks of the wrong type fall back to their defaults', () => {
    const out = sanitizeWhatsApp({ quietHours: 'x', limits: [200], inbound: null })
    expect(out.quietHours).toEqual(DEFAULT_WHATSAPP.quietHours)
    expect(out.limits).toEqual(DEFAULT_WHATSAPP.limits)
    expect(out.inbound).toEqual(DEFAULT_WHATSAPP.inbound)
  })

  it('a missing inbound block gives the inbound defaults while other fields are kept', () => {
    const out = sanitizeWhatsApp({ enabled: true, wabaId: '123' })
    expect(out.enabled).toBe(true)
    expect(out.wabaId).toBe('123')
    expect(out.inbound).toEqual(DEFAULT_WHATSAPP.inbound)
  })

  it('a partial inbound block keeps the valid field and defaults the rest', () => {
    const out = sanitizeWhatsApp({ inbound: { source: '  Meta WA  ', createLeadsFromUnknown: 'no' } })
    expect(out.inbound).toEqual({ ...DEFAULT_WHATSAPP.inbound, source: 'Meta WA' })
  })
})

describe('W0.2 sanitizeWhatsApp: wrong types', () => {
  it('boolean flags given as strings or numbers keep the defaults', () => {
    const out = sanitizeWhatsApp({ enabled: 'true', optInRequiredForMarketing: 'false', quietHours: { enabled: 0 }, inbound: { createLeadsFromUnknown: 1 } })
    expect(out.enabled).toBe(false)
    expect(out.optInRequiredForMarketing).toBe(true)
    expect(out.quietHours.enabled).toBe(true)
    expect(out.inbound.createLeadsFromUnknown).toBe(true)
  })

  it('explicit false is kept for every flag', () => {
    const out = sanitizeWhatsApp({ enabled: false, optInRequiredForMarketing: false, quietHours: { enabled: false }, inbound: { createLeadsFromUnknown: false } })
    expect([out.enabled, out.optInRequiredForMarketing, out.quietHours.enabled, out.inbound.createLeadsFromUnknown]).toEqual([false, false, false, false])
  })

  it('numeric strings for limits are rejected, not coerced', () => {
    expect(limitsOf({ dailyRecipientCap: '50', perLeadMarketingPerWeek: '1', minGapSeconds: '30' })).toEqual(DEFAULT_WHATSAPP.limits)
  })

  it('appliesTo accepts only the exact value all', () => {
    expect(quietOf({ appliesTo: 'all' }).appliesTo).toBe('all')
    for (const bad of ['ALL', ' all', 'automated', 'none', 1, null]) expect(quietOf({ appliesTo: bad }).appliesTo).toBe('automated')
  })

  it('wabaId keeps ASCII digits only, caps at 30, and ignores non-strings', () => {
    expect(sanitizeWhatsApp({ wabaId: ' 12-34 abc 56 ' }).wabaId).toBe('123456')
    expect(sanitizeWhatsApp({ wabaId: '9'.repeat(40) }).wabaId).toBe('9'.repeat(30))
    expect(sanitizeWhatsApp({ wabaId: '١٢٣' }).wabaId).toBe('')
    expect(sanitizeWhatsApp({ wabaId: 123456 }).wabaId).toBe('')
    expect(sanitizeWhatsApp({ wabaId: null }).wabaId).toBe('')
  })

  it('text fields given as blank or non-strings fall back', () => {
    const out = sanitizeWhatsApp({ optOutReply: '   ', inbound: { source: 5, project: '', status: ['x'] } })
    expect(out.optOutReply).toBe(DEFAULT_WHATSAPP.optOutReply)
    expect(out.inbound).toEqual(DEFAULT_WHATSAPP.inbound)
  })
})

describe('W0.2 sanitizeWhatsApp: limits clamped (AC 1..100000, 0..14, 6..3600)', () => {
  it('dailyRecipientCap: boundaries on both sides', () => {
    expect(limitsOf({ dailyRecipientCap: 0 }).dailyRecipientCap).toBe(1)
    expect(limitsOf({ dailyRecipientCap: 1 }).dailyRecipientCap).toBe(1)
    expect(limitsOf({ dailyRecipientCap: -50 }).dailyRecipientCap).toBe(1)
    expect(limitsOf({ dailyRecipientCap: 100000 }).dailyRecipientCap).toBe(100000)
    expect(limitsOf({ dailyRecipientCap: 100001 }).dailyRecipientCap).toBe(100000)
    expect(limitsOf({ dailyRecipientCap: 1e308 }).dailyRecipientCap).toBe(100000)
    expect(limitsOf({ dailyRecipientCap: Number.MAX_SAFE_INTEGER + 2 }).dailyRecipientCap).toBe(100000)
  })

  it('perLeadMarketingPerWeek: 0 is allowed, negatives go to 0, above 14 goes to 14', () => {
    expect(limitsOf({ perLeadMarketingPerWeek: 0 }).perLeadMarketingPerWeek).toBe(0)
    expect(limitsOf({ perLeadMarketingPerWeek: -1 }).perLeadMarketingPerWeek).toBe(0)
    expect(limitsOf({ perLeadMarketingPerWeek: -0.4 }).perLeadMarketingPerWeek).toBe(0)
    expect(Object.is(limitsOf({ perLeadMarketingPerWeek: -0.4 }).perLeadMarketingPerWeek, -0)).toBe(false)
    expect(limitsOf({ perLeadMarketingPerWeek: 14 }).perLeadMarketingPerWeek).toBe(14)
    expect(limitsOf({ perLeadMarketingPerWeek: 15 }).perLeadMarketingPerWeek).toBe(14)
  })

  it('minGapSeconds: 5 goes to 6 (Meta pair limit), 3601 goes to 3600', () => {
    expect(limitsOf({ minGapSeconds: 5 }).minGapSeconds).toBe(6)
    expect(limitsOf({ minGapSeconds: 6 }).minGapSeconds).toBe(6)
    expect(limitsOf({ minGapSeconds: 0 }).minGapSeconds).toBe(6)
    expect(limitsOf({ minGapSeconds: 3600 }).minGapSeconds).toBe(3600)
    expect(limitsOf({ minGapSeconds: 3601 }).minGapSeconds).toBe(3600)
  })

  it('fractions are rounded to whole numbers inside the range', () => {
    expect(limitsOf({ dailyRecipientCap: 0.4, perLeadMarketingPerWeek: 2.5, minGapSeconds: 5.5 })).toEqual({ dailyRecipientCap: 1, perLeadMarketingPerWeek: 3, minGapSeconds: 6 })
    expect(limitsOf({ dailyRecipientCap: 199.6 }).dailyRecipientCap).toBe(200)
  })

  for (const bad of [NaN, Infinity, -Infinity]) {
    it(`${bad} falls back to the default for every limit`, () => {
      expect(limitsOf({ dailyRecipientCap: bad, perLeadMarketingPerWeek: bad, minGapSeconds: bad })).toEqual(DEFAULT_WHATSAPP.limits)
    })
  }

  it('every clamped limit is an integer', () => {
    const out = limitsOf({ dailyRecipientCap: 1234.567, perLeadMarketingPerWeek: 7.49, minGapSeconds: 99.99 })
    for (const value of Object.values(out)) expect(Number.isInteger(value)).toBe(true)
  })
})

describe('W0.2 sanitizeWhatsApp: quiet hours HH:MM', () => {
  it('accepts the extremes 00:00 and 23:59 and trims spaces', () => {
    expect(quietOf({ start: '00:00', end: '23:59' })).toMatchObject({ start: '00:00', end: '23:59' })
    expect(quietOf({ start: ' 22:30 ', end: '\t07:15\n' })).toMatchObject({ start: '22:30', end: '07:15' })
  })

  for (const bad of ['24:00', '9:5', '9:05', '09:5', '09:60', '25:00', '0900', '09.00', '09:00:00', '-1:00', '', ' ', 'nine', '٠٩:٠٠']) {
    it(`rejects ${JSON.stringify(bad)} and keeps the default`, () => {
      expect(quietOf({ start: bad, end: bad })).toMatchObject({ start: '21:00', end: '09:00' })
    })
  }

  it('rejects non-string times', () => {
    expect(quietOf({ start: 2100, end: { h: 9 } })).toMatchObject({ start: '21:00', end: '09:00' })
  })

  it('a bad start does not affect a good end', () => {
    expect(quietOf({ start: '24:00', end: '08:00' })).toMatchObject({ start: '21:00', end: '08:00' })
  })

  // start == end is ambiguous (empty or 24 h window); the sanitizer keeps it, so the sender must decide.
  it('start equal to end is passed through unchanged (documents current behaviour)', () => {
    expect(quietOf({ enabled: true, start: '10:00', end: '10:00' })).toMatchObject({ enabled: true, start: '10:00', end: '10:00' })
  })
})

describe('W0.2 sanitizeWhatsApp: keyword lists', () => {
  it('drops blanks and non-strings, trims, upper-cases and dedupes', () => {
    expect(sanitizeWhatsApp({ optOutKeywords: ['stop', ' STOP ', '', '   ', null, 5, 'Stop', 'band karo', 'BAND KARO'] }).optOutKeywords).toEqual(['STOP', 'BAND KARO'])
  })

  it('keeps at most 20 keywords, counted after dedupe', () => {
    const many = Array.from({ length: 30 }, (_, i) => `k${i}`)
    const out = sanitizeWhatsApp({ optInKeywords: ['k0', 'K0', ...many] }).optInKeywords
    expect(out).toHaveLength(20)
    expect(out[0]).toBe('K0')
    expect(out[1]).toBe('K1')
  })

  it('20 distinct keywords are all kept, 21 are cut to 20', () => {
    const list = (n: number) => Array.from({ length: n }, (_, i) => `W${i}`)
    expect(sanitizeWhatsApp({ optOutKeywords: list(20) }).optOutKeywords).toHaveLength(20)
    expect(sanitizeWhatsApp({ optOutKeywords: list(21) }).optOutKeywords).toEqual(list(20))
  })

  it('each keyword is cut to 40 characters', () => {
    expect(sanitizeWhatsApp({ optOutKeywords: ['a'.repeat(60)] }).optOutKeywords).toEqual(['A'.repeat(40)])
  })

  it('a non-array keyword value keeps the default list', () => {
    expect(sanitizeWhatsApp({ optOutKeywords: 'STOP,END', optInKeywords: { 0: 'START' } })).toMatchObject({ optOutKeywords: DEFAULT_WHATSAPP.optOutKeywords, optInKeywords: DEFAULT_WHATSAPP.optInKeywords })
  })

  // A business must never lose STOP handling, so an empty or blank opt-out list falls back to the defaults.
  it('an empty or all-blank opt-out array falls back to the default keywords', () => {
    expect(sanitizeWhatsApp({ optOutKeywords: [] }).optOutKeywords).toEqual(DEFAULT_WHATSAPP.optOutKeywords)
    expect(sanitizeWhatsApp({ optOutKeywords: ['', '  '] }).optOutKeywords).toEqual(DEFAULT_WHATSAPP.optOutKeywords)
  })
})

describe('W0.2 sanitizeWhatsApp: text lengths', () => {
  it('optOutReply is cut to 300 characters, 300 is kept whole', () => {
    expect(sanitizeWhatsApp({ optOutReply: 'r'.repeat(300) }).optOutReply).toHaveLength(300)
    expect(sanitizeWhatsApp({ optOutReply: 'r'.repeat(5000) }).optOutReply).toBe('r'.repeat(300))
  })

  it('inbound source/project/status are cut to 40/80/60', () => {
    const out = sanitizeWhatsApp({ inbound: { source: 's'.repeat(41), project: 'p'.repeat(81), status: 't'.repeat(61) } }).inbound
    expect([out.source.length, out.project.length, out.status.length]).toEqual([40, 80, 60])
  })
})

describe('W0.2 sanitizeWhatsApp: unknown keys and idempotence', () => {
  it('drops unknown keys at every level', () => {
    const out = sanitizeWhatsApp({ evil: 1, __proto__x: 2, quietHours: { tz: 'UTC' }, limits: { burst: 9 }, inbound: { owner: 'x' } }) as unknown as Record<string, Record<string, unknown>>
    expect(Object.keys(out).sort()).toEqual(Object.keys(DEFAULT_WHATSAPP).sort())
    expect(Object.keys(out.quietHours).sort()).toEqual(['appliesTo', 'enabled', 'end', 'start'])
    expect(Object.keys(out.limits).sort()).toEqual(['dailyRecipientCap', 'minGapSeconds', 'perLeadMarketingPerWeek'])
    expect(Object.keys(out.inbound).sort()).toEqual(['createLeadsFromUnknown', 'project', 'source', 'status'])
  })

  it('does not change its input', () => {
    const raw = { optOutKeywords: ['stop'], limits: { dailyRecipientCap: -5 } }
    const copy = JSON.parse(JSON.stringify(raw))
    sanitizeWhatsApp(raw)
    expect(raw).toEqual(copy)
  })

  const samples: unknown[] = [
    undefined,
    { enabled: true, wabaId: 'a1b2', quietHours: { start: '9:5', end: ' 08:00 ', appliesTo: 'all' }, limits: { dailyRecipientCap: 1e9, perLeadMarketingPerWeek: -3, minGapSeconds: 2.6 } },
    { optOutKeywords: ['stop', 'Stop', ' ', 'x'.repeat(50)], optInKeywords: [], optOutReply: '  hi  ', inbound: { source: 'a'.repeat(100) } },
  ]
  samples.forEach((raw, i) => {
    it(`sanitize(sanitize(x)) equals sanitize(x), sample ${i}`, () => {
      const once = sanitizeWhatsApp(raw)
      expect(sanitizeWhatsApp(once)).toEqual(once)
    })
  })

  // Probe: text() trims before slicing, so a cut that lands on a space leaves a trailing space that a second pass removes.
  it('idempotent when the length cut lands on whitespace', () => {
    const once = sanitizeWhatsApp({ optOutReply: `${'x'.repeat(299)}  tail`, inbound: { source: `${'s'.repeat(39)} more` } })
    expect(sanitizeWhatsApp(once)).toEqual(once)
  })

  // Probe: the default keyword arrays are returned by reference, so mutating one result leaks into later calls.
  it('mutating a result does not leak into the defaults', () => {
    sanitizeWhatsApp(undefined).optOutKeywords.push('LEAK')
    expect(sanitizeWhatsApp(undefined).optOutKeywords).toEqual(['STOP', 'UNSUBSCRIBE', 'BAND KARO'])
    expect(DEFAULT_WHATSAPP.optOutKeywords).not.toContain('LEAK')
  })
})

describe('W0.2 sanitizeMeta: adAccountId and pageId', () => {
  it('adAccountId: act_ plus digits, trimmed', () => {
    expect(sanitizeMeta({ adAccountId: ' act_123 ' }).adAccountId).toBe('act_123')
    expect(sanitizeMeta({ adAccountId: 'act_0' }).adAccountId).toBe('act_0')
    expect(sanitizeMeta({ adAccountId: `act_${'1'.repeat(30)}` }).adAccountId).toBe(`act_${'1'.repeat(30)}`)
  })

  for (const bad of ['act_', 'act_12a', 'ACT_1', 'Act_1', '123', 'act_ 123', 'act__1', 'act_-1', `act_${'1'.repeat(31)}`, 'act_١٢٣', '', '   ']) {
    it(`adAccountId ${JSON.stringify(bad)} is dropped`, () => {
      expect(sanitizeMeta({ adAccountId: bad })).not.toHaveProperty('adAccountId')
    })
  }

  it('non-string adAccountId and pageId are dropped', () => {
    const out = sanitizeMeta({ adAccountId: 123, pageId: 456 })
    expect(out).not.toHaveProperty('adAccountId')
    expect(out).not.toHaveProperty('pageId')
  })

  it('pageId: digits, trimmed, 1..30 long', () => {
    expect(sanitizeMeta({ pageId: '00' }).pageId).toBe('00')
    expect(sanitizeMeta({ pageId: ' 1 ' }).pageId).toBe('1')
    expect(sanitizeMeta({ pageId: '9'.repeat(30) }).pageId).toBe('9'.repeat(30))
  })

  for (const bad of ['9'.repeat(31), '12 34', '12a', '-1', '1.0', '', '  ', 'act_1', '١٢٣']) {
    it(`pageId ${JSON.stringify(bad)} is dropped`, () => {
      expect(sanitizeMeta({ pageId: bad })).not.toHaveProperty('pageId')
    })
  }

  it('the new ids do not disturb the other meta defaults and are idempotent', () => {
    const once = sanitizeMeta({ adAccountId: ' act_9 ', pageId: ' 77 ' })
    expect(once).toMatchObject({ enabled: true, pausedBehaviour: 'refuse', adAccountId: 'act_9', pageId: '77' })
    expect(sanitizeMeta(once)).toEqual(once)
  })
})
