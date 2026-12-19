import { describe, expect, it } from 'vitest'
import { DEFAULT_META_MANAGE, loadMetaManage, sanitizeMetaManage } from './metaManageSettings'

describe('metaManageSettings', () => {
  it('defaults match the plan and missing input gives the defaults', () => {
    expect(DEFAULT_META_MANAGE.guardrails).toEqual({ approvalAbovePct: 20, approvalAboveRupees: 2000, hardMaxDailyBudget: 10000, publishAlwaysNeedsApproval: true, allowedRoles: [] })
    expect(DEFAULT_META_MANAGE.alerts).toEqual({ enabled: true, dailySpendCap: 3000, cplJumpPct: 50, cplBaselineDays: 7, minLeadsForCpl: 3, autoPauseOnCap: false, autoPauseOnCplJump: false, notifyRoles: ['admin'], notifyEmails: [] })
    for (const raw of [undefined, null, 'x', [], 5]) expect(sanitizeMetaManage(raw)).toEqual(DEFAULT_META_MANAGE)
  })

  it('clamps numbers and coordinates', () => {
    const out = sanitizeMetaManage({
      campaign: { radiusKm: 500, minRadiusKmHousing: 0, defaultDailyBudget: -5, location: { lat: 123, lng: -999 } },
      guardrails: { approvalAbovePct: 5000, approvalAboveRupees: 1e12, hardMaxDailyBudget: -1 },
      alerts: { cplBaselineDays: 99, dailySpendCap: 'x' },
    })
    expect(out.campaign).toMatchObject({ radiusKm: 80, minRadiusKmHousing: 1, defaultDailyBudget: 0, location: { lat: 90, lng: -180 } })
    expect(out.guardrails).toMatchObject({ approvalAbovePct: 1000, approvalAboveRupees: 10_000_000, hardMaxDailyBudget: 0 })
    expect(out.alerts).toMatchObject({ cplBaselineDays: 30, dailySpendCap: 3000 })
  })

  it('allows empty or null lat and lng', () => {
    expect(sanitizeMetaManage({ campaign: { location: { lat: null, lng: '' } } }).campaign.location).toEqual({ lat: null, lng: null, label: '' })
  })

  it('accepts https URLs only', () => {
    const out = sanitizeMetaManage({ forms: { privacyUrl: 'http://x.com/p', thankYou: { websiteUrl: 'javascript:alert(1)' } } })
    expect(out.forms.privacyUrl).toBe(DEFAULT_META_MANAGE.forms.privacyUrl)
    expect(out.forms.thankYou.websiteUrl).toBe(DEFAULT_META_MANAGE.forms.thankYou.websiteUrl)
    expect(sanitizeMetaManage({ forms: { privacyUrl: 'https://a.com/privacy' } }).forms.privacyUrl).toBe('https://a.com/privacy')
  })

  it('dedupes, caps and validates lists', () => {
    const many = Array.from({ length: 80 }, (_, index) => `q${index}`)
    const out = sanitizeMetaManage({
      forms: { defaultQuestions: many },
      alerts: { notifyEmails: ['A@x.com', 'a@x.com', 'bad', 5], notifyRoles: ['admin', 'ADMIN', 'sales'] },
      campaign: { country: ['in', 'IN', 'india'], defaultCta: 'NOPE', allowedCtas: ['learn_more'] },
    })
    expect(out.forms.defaultQuestions).toHaveLength(50)
    expect(out.alerts.notifyEmails).toEqual(['a@x.com'])
    expect(out.alerts.notifyRoles).toEqual(['admin', 'sales'])
    expect(out.campaign.country).toEqual(['IN'])
    expect(out.campaign.defaultCta).toBe('LEARN_MORE')
  })

  it('keeps unknown keys and is idempotent', () => {
    const once = sanitizeMetaManage({ future: { a: 1 }, guardrails: { later: true, approvalAbovePct: 33.6 }, campaign: { location: { lat: 12.34567891, lng: 77.1 } } })
    expect((once as Record<string, unknown>).future).toEqual({ a: 1 })
    expect(once.guardrails).toMatchObject({ later: true, approvalAbovePct: 34 })
    expect(sanitizeMetaManage(once)).toEqual(once)
  })

  it('loadMetaManage reads crm_settings doc and falls back on error', () => {
    const db = (get: () => Promise<unknown>) => ({ doc: (path: string) => (path === 'shared_documents/crm_settings' ? { get } : { get: async () => ({ data: () => undefined }) }) }) as never
    return Promise.all([
      loadMetaManage(db(async () => ({ data: () => ({ doc: { metaManage: { alerts: { dailySpendCap: 500 } } } }) }))).then(out => expect(out.alerts.dailySpendCap).toBe(500)),
      loadMetaManage(db(async () => { throw new Error('down') })).then(out => expect(out).toEqual(DEFAULT_META_MANAGE)),
    ])
  })
})

describe('locale', () => {
  it('defaults to EN_US and uppercases', () => {
    expect(DEFAULT_META_MANAGE.forms.locale).toBe('EN_US')
    expect(sanitizeMetaManage({ forms: { locale: 'hi_in' } }).forms.locale).toBe('HI_IN')
    expect(sanitizeMetaManage({ forms: { locale: 'nonsense' } }).forms.locale).toBe('EN_US')
  })
})
