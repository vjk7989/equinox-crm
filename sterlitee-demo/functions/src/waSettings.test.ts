import { describe, expect, it } from 'vitest'
import { DEFAULT_WHATSAPP, sanitizeWhatsApp } from './waSettings'
import { sanitizeMeta } from './metaSettings'

describe('sanitizeWhatsApp', () => {
  it('returns defaults for missing or malformed input', () => {
    for (const raw of [undefined, null, 5, 'x', [], {}, { limits: 'x', quietHours: [], inbound: 3 }]) expect(sanitizeWhatsApp(raw)).toEqual(DEFAULT_WHATSAPP)
  })
  it('has the agreed defaults', () => {
    expect(DEFAULT_WHATSAPP.quietHours).toMatchObject({ start: '21:00', end: '09:00' })
    expect(DEFAULT_WHATSAPP.limits).toMatchObject({ dailyRecipientCap: 200, perLeadMarketingPerWeek: 2 })
    expect(DEFAULT_WHATSAPP.optInRequiredForMarketing).toBe(true)
    expect(DEFAULT_WHATSAPP.inbound.createLeadsFromUnknown).toBe(true)
  })
  it('validates HH:MM', () => {
    const q = sanitizeWhatsApp({ quietHours: { start: '24:00', end: '9:5' } }).quietHours
    expect([q.start, q.end]).toEqual(['21:00', '09:00'])
    expect(sanitizeWhatsApp({ quietHours: { start: '22:30', end: '07:15' } }).quietHours).toMatchObject({ start: '22:30', end: '07:15' })
  })
  it('clamps caps', () => {
    expect(sanitizeWhatsApp({ limits: { dailyRecipientCap: 0, perLeadMarketingPerWeek: 99, minGapSeconds: 1 } }).limits).toEqual({ dailyRecipientCap: 0, perLeadMarketingPerWeek: 14, minGapSeconds: 6 })
    expect(sanitizeWhatsApp({ limits: { dailyRecipientCap: 1e9, perLeadMarketingPerWeek: -1, minGapSeconds: 99999 } }).limits).toEqual({ dailyRecipientCap: 100000, perLeadMarketingPerWeek: 0, minGapSeconds: 3600 })
    expect(sanitizeWhatsApp({ limits: { dailyRecipientCap: 'x', minGapSeconds: NaN } }).limits.dailyRecipientCap).toBe(200)
  })
  it('upper-cases, dedupes and caps keywords; keeps an empty list', () => {
    expect(sanitizeWhatsApp({ optOutKeywords: [' stop ', 'STOP', 'band karo', '', 5] }).optOutKeywords).toEqual(['STOP', 'BAND KARO'])
    expect(sanitizeWhatsApp({ optOutKeywords: Array.from({ length: 30 }, (_, i) => `k${i}`) }).optOutKeywords).toHaveLength(20)
    expect(sanitizeWhatsApp({ optInKeywords: [] }).optInKeywords).toEqual([])
  })
  it('keeps only digits of wabaId', () => {
    expect(sanitizeWhatsApp({ wabaId: ' 12a34-5 ' }).wabaId).toBe('12345')
    expect(sanitizeWhatsApp({ wabaId: 5 }).wabaId).toBe('')
  })
})

describe('sanitizeMeta ids', () => {
  it('accepts act_ + digits and digit page ids, drops the rest', () => {
    expect(sanitizeMeta({ adAccountId: ' act_123 ', pageId: '456' })).toMatchObject({ adAccountId: 'act_123', pageId: '456' })
    const bad = sanitizeMeta({ adAccountId: '123', pageId: 'abc' })
    expect(bad.adAccountId).toBeUndefined()
    expect(bad.pageId).toBeUndefined()
  })
})

describe('appId', () => {
  it('defaults to empty and keeps digits only', () => {
    expect(DEFAULT_WHATSAPP.appId).toBe('')
    expect(sanitizeWhatsApp({ appId: ' 12-34 5ab6 ' }).appId).toBe('123456')
    expect(sanitizeWhatsApp({ appId: 5 }).appId).toBe('')
    expect(sanitizeWhatsApp({ appId: '9'.repeat(50) }).appId).toHaveLength(30)
  })
})
