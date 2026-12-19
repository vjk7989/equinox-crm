import { describe, expect, it } from 'vitest'
import { DEFAULT_META_MANAGE, loadMetaManage, sanitizeMetaManage } from './metaManageSettings'

const d = DEFAULT_META_MANAGE
const guard = (guardrails: Record<string, unknown>) => sanitizeMetaManage({ guardrails }).guardrails
const camp = (campaign: Record<string, unknown>) => sanitizeMetaManage({ campaign }).campaign
const alerts = (value: Record<string, unknown>) => sanitizeMetaManage({ alerts: value }).alerts
const privacy = (privacyUrl: unknown) => sanitizeMetaManage({ forms: { privacyUrl } }).forms.privacyUrl

describe('AC: defaults', () => {
  it('forms privacy link and campaign defaults match the plan', () => {
    expect(d.forms.privacyUrl).toBe('https://sterlitee-website.web.app/privacy')
    expect(d.campaign).toMatchObject({ specialAdCategories: ['HOUSING'], country: ['IN'], radiusKm: 25, minRadiusKmHousing: 25, defaultDailyBudget: 1000 })
  })

  it('the defaults are already clean (sanitize leaves them unchanged)', () => {
    expect(sanitizeMetaManage(d)).toEqual(d)
  })

  it('sanitize returns fresh lists, so editing the output never changes the defaults', () => {
    const out = sanitizeMetaManage(undefined)
    out.campaign.country.push('US')
    out.alerts.notifyRoles.push('sales')
    expect(d.campaign.country).toEqual(['IN'])
    expect(d.alerts.notifyRoles).toEqual(['admin'])
  })
})

describe('junk input', () => {
  it('top-level junk gives the defaults', () => {
    for (const raw of [null, undefined, 'metaManage', '', [], [1, 2], 0, 42, true, false, () => 1, new Date(0)]) expect(sanitizeMetaManage(raw)).toEqual(d)
  })

  it('nested nulls and wrong-typed sections give the defaults', () => {
    expect(sanitizeMetaManage({ forms: null, campaign: null, guardrails: null, alerts: null })).toEqual(d)
    expect(sanitizeMetaManage({ forms: { waOptIn: null, thankYou: null }, campaign: { location: null } })).toEqual(d)
    expect(sanitizeMetaManage({ forms: [], campaign: 'x', guardrails: 5, alerts: [{ enabled: false }] })).toEqual(d)
  })

  it('NaN, Infinity and numeric strings fall back to the default, not to the parsed number', () => {
    for (const bad of [NaN, Infinity, -Infinity, '500', '', null, true, [500], { value: 500 }]) {
      expect(guard({ approvalAbovePct: bad, approvalAboveRupees: bad, hardMaxDailyBudget: bad })).toMatchObject({ approvalAbovePct: 20, approvalAboveRupees: 2000, hardMaxDailyBudget: 10000 })
      expect(camp({ radiusKm: bad, minRadiusKmHousing: bad, defaultDailyBudget: bad })).toMatchObject({ radiusKm: 25, minRadiusKmHousing: 25, defaultDailyBudget: 1000 })
      expect(alerts({ dailySpendCap: bad, cplJumpPct: bad, cplBaselineDays: bad, minLeadsForCpl: bad })).toMatchObject({ dailySpendCap: 3000, cplJumpPct: 50, cplBaselineDays: 7, minLeadsForCpl: 3 })
    }
  })

  it('NaN, Infinity and strings in lat/lng become null (not set)', () => {
    for (const bad of [NaN, Infinity, -Infinity, '12.9', undefined, true]) expect(camp({ location: { lat: bad, lng: bad } }).location).toMatchObject({ lat: null, lng: null })
  })

  it('__proto__ keys do not pollute any prototype', () => {
    const raw = JSON.parse('{"__proto__":{"polluted":"top"},"guardrails":{"__proto__":{"polluted":"guard"},"approvalAbovePct":5},"campaign":{"location":{"__proto__":{"polluted":"loc"}}},"alerts":{"constructor":{"prototype":{"polluted":"ctor"}}}}')
    const out = sanitizeMetaManage(raw) as unknown as Record<string, Record<string, unknown>>
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    expect((Object.prototype as Record<string, unknown>).polluted).toBeUndefined()
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype)
    expect(Object.getPrototypeOf(out.guardrails)).toBe(Object.prototype)
    expect(Object.getPrototypeOf(out.campaign.location)).toBe(Object.prototype)
    expect((out.guardrails as Record<string, unknown>).polluted).toBeUndefined()
    expect(out.guardrails.approvalAbovePct).toBe(5)
  })

  it('10k-item lists are capped at 50 quickly, and 10k duplicates collapse to one', () => {
    const started = Date.now()
    const distinct = Array.from({ length: 10_000 }, (_, index) => `role_${index}`)
    const out = sanitizeMetaManage({
      guardrails: { allowedRoles: distinct },
      alerts: { notifyEmails: Array.from({ length: 10_000 }, (_, index) => `u${index}@x.com`), notifyRoles: Array(10_000).fill('admin') },
      campaign: { allowedCtas: Array(10_000).fill('learn_more'), country: Array(10_000).fill(5) },
    })
    expect(Date.now() - started).toBeLessThan(2000)
    expect(out.guardrails.allowedRoles).toHaveLength(50)
    expect(out.guardrails.allowedRoles[49]).toBe('role_49')
    expect(out.alerts.notifyEmails).toHaveLength(50)
    expect(out.alerts.notifyRoles).toEqual(['admin'])
    expect(out.campaign.allowedCtas).toEqual(['LEARN_MORE'])
    expect(out.campaign.country).toEqual(['IN'])
  })
})

describe('AC: clamps (both sides of each limit)', () => {
  it('approval percentage 0 to 1000', () => {
    expect([-1, 0, 1000, 1001].map(approvalAbovePct => guard({ approvalAbovePct }).approvalAbovePct)).toEqual([0, 0, 1000, 1000])
  })

  it('rupees 0 to 10,000,000 and rounded', () => {
    expect([-1, 0, 10_000_000, 10_000_001].map(approvalAboveRupees => guard({ approvalAboveRupees }).approvalAboveRupees)).toEqual([0, 0, 10_000_000, 10_000_000])
    expect([1999.5, 1999.4, 0.4].map(hardMaxDailyBudget => guard({ hardMaxDailyBudget }).hardMaxDailyBudget)).toEqual([2000, 1999, 0])
    expect(camp({ defaultDailyBudget: 10_000_001 }).defaultDailyBudget).toBe(10_000_000)
    expect(alerts({ dailySpendCap: -0.4 }).dailySpendCap).toBe(0)
  })

  it('radius 1 to 80', () => {
    expect([0, 1, 80, 81, 0.4, 80.4].map(radiusKm => camp({ radiusKm }).radiusKm)).toEqual([1, 1, 80, 80, 1, 80])
    expect([0, 81].map(minRadiusKmHousing => camp({ minRadiusKmHousing }).minRadiusKmHousing)).toEqual([1, 80])
  })

  it('baseline days 1 to 30', () => {
    expect([0, 1, 30, 31].map(cplBaselineDays => alerts({ cplBaselineDays }).cplBaselineDays)).toEqual([1, 1, 30, 30])
  })

  it('lat within ±90 and lng within ±180', () => {
    const at = (lat: number, lng: number) => camp({ location: { lat, lng } }).location
    expect(at(90, 180)).toMatchObject({ lat: 90, lng: 180 })
    expect(at(-90, -180)).toMatchObject({ lat: -90, lng: -180 })
    expect(at(90.0001, 180.0001)).toMatchObject({ lat: 90, lng: 180 })
    expect(at(-90.5, -181)).toMatchObject({ lat: -90, lng: -180 })
  })

  it('lat or lng of 0 is a real coordinate, not empty', () => {
    expect(camp({ location: { lat: 0, lng: 0 } }).location).toMatchObject({ lat: 0, lng: 0 })
    expect(camp({ location: { lat: 0, lng: 77.5 } }).location).toMatchObject({ lat: 0, lng: 77.5 })
    expect(camp({ location: { lat: 12.97, lng: 0 } }).location).toMatchObject({ lat: 12.97, lng: 0 })
  })

  it('behaviour: lat without lng is kept as a half-set location (problems() is what flags it)', () => {
    expect(camp({ location: { lat: 12.97 } }).location).toMatchObject({ lat: 12.97, lng: null })
  })
})

describe('AC: https URLs only', () => {
  it('rejects javascript:, http:, data:, file:, protocol-relative and bare https://', () => {
    for (const bad of ['javascript:alert(1)', 'JavaScript:alert(1)', 'http://sterlitee.com/privacy', 'data:text/html,hi', 'file:///C:/x.html', '//sterlitee.com/p', 'https://', 'sterlitee.com/privacy', '', '   ', 42, null])
      expect(privacy(bad)).toBe(d.forms.privacyUrl)
  })

  it('rejects https with a space in the host; trims surrounding spaces', () => {
    expect(privacy('https://sterlitee website.com/p')).toBe(d.forms.privacyUrl)
    expect(privacy('  https://a.com/p  ')).toBe('https://a.com/p')
  })

  it('behaviour: a space in the path is accepted and stored as typed (not encoded)', () => {
    expect(privacy('https://a.com/privacy policy')).toBe('https://a.com/privacy policy')
  })

  it('accepts an upper-case HTTPS:// scheme and keeps the text as typed', () => {
    expect(privacy('HTTPS://A.COM/P')).toBe('HTTPS://A.COM/P')
  })

  it('behaviour: https URLs with user:pass@ credentials are accepted as they are', () => {
    expect(privacy('https://user:pass@evil.example/p')).toBe('https://user:pass@evil.example/p')
  })

  it('applies the same rule to the thank-you website link', () => {
    expect(sanitizeMetaManage({ forms: { thankYou: { websiteUrl: 'http://x.com' } } }).forms.thankYou.websiteUrl).toBe(d.forms.thankYou.websiteUrl)
  })
})

describe('AC: lists', () => {
  it('CTAs and categories are uppercased; bad tokens and non-strings are dropped', () => {
    const out = camp({ allowedCtas: [' learn_more ', 'Get_Quote', 'learn more', 'x-y', 7, null, 'a'.repeat(41)], specialAdCategories: ['housing', 'HOUSING', 'credit'] })
    expect(out.allowedCtas).toEqual(['LEARN_MORE', 'GET_QUOTE'])
    expect(out.specialAdCategories).toEqual(['HOUSING', 'CREDIT'])
  })

  it('countries must be exactly 2 letters', () => {
    expect(camp({ country: ['in', ' us ', 'IND', 'I', '1N', 'I N', 'in'] }).country).toEqual(['IN', 'US'])
    expect(camp({ country: ['india'] }).country).toEqual(['IN'])
  })

  it('emails are trimmed, lowercased, deduped and validated', () => {
    expect(alerts({ notifyEmails: [' Boss@Sterlitee.COM ', 'boss@sterlitee.com', 'a b@x.com', 'no-at.com', 'a@b', `${'a'.repeat(115)}@x.com`] }).notifyEmails).toEqual(['boss@sterlitee.com'])
  })

  it('behaviour: an empty CTA or country list falls back to the defaults, but an empty category list stays empty', () => {
    const out = camp({ allowedCtas: [], country: [], specialAdCategories: [] })
    expect(out.allowedCtas).toEqual(d.campaign.allowedCtas)
    expect(out.country).toEqual(['IN'])
    expect(out.specialAdCategories).toEqual([])
  })

  it('a non-array list falls back to the default', () => {
    expect(camp({ allowedCtas: 'LEARN_MORE', country: 'IN' })).toMatchObject({ allowedCtas: d.campaign.allowedCtas, country: ['IN'] })
  })
})

describe('AC: defaultCta must be an allowed CTA', () => {
  it('keeps a lower-case default when it is allowed', () => {
    expect(camp({ allowedCtas: ['LEARN_MORE', 'SIGN_UP'], defaultCta: ' learn_more ' }).defaultCta).toBe('LEARN_MORE')
  })

  it('falls back to SIGN_UP when allowed, else to the first allowed CTA', () => {
    expect(camp({ allowedCtas: ['LEARN_MORE', 'SIGN_UP'], defaultCta: 'CALL_NOW' }).defaultCta).toBe('SIGN_UP')
    expect(camp({ allowedCtas: ['GET_QUOTE', 'LEARN_MORE'], defaultCta: 'CALL_NOW' }).defaultCta).toBe('GET_QUOTE')
    expect(camp({ allowedCtas: ['GET_QUOTE'], defaultCta: 42 }).defaultCta).toBe('GET_QUOTE')
  })
})

describe('guardrail probes', () => {
  it('publishAlwaysNeedsApproval only turns off for the boolean false', () => {
    for (const notFalse of ['false', 'no', 0, '', null, undefined, [], {}]) expect(guard({ publishAlwaysNeedsApproval: notFalse }).publishAlwaysNeedsApproval).toBe(true)
    expect(guard({ publishAlwaysNeedsApproval: false }).publishAlwaysNeedsApproval).toBe(false)
  })

  it('behaviour: a hard maximum below the approval amount is kept as-is (not reordered or flagged)', () => {
    expect(guard({ approvalAboveRupees: 5000, hardMaxDailyBudget: 1000 })).toMatchObject({ approvalAboveRupees: 5000, hardMaxDailyBudget: 1000 })
  })

  it('behaviour: minRadiusKmHousing above radiusKm is kept as-is', () => {
    expect(camp({ radiusKm: 5, minRadiusKmHousing: 25 })).toMatchObject({ radiusKm: 5, minRadiusKmHousing: 25 })
  })
})

describe('AC: unknown keys and idempotence', () => {
  it('keeps unknown keys at the top level, guardrails and alerts only', () => {
    const out = sanitizeMetaManage({ v2: 1, forms: { extra: 'f', waOptIn: { extra: 'w' }, thankYou: { extra: 't' } }, campaign: { extra: 'c', location: { extra: 'l' } }, alerts: { extra: 'a' } }) as unknown as Record<string, Record<string, Record<string, unknown>>>
    expect(out.v2).toBe(1)
    // forms and campaign (with their nested objects) keep only known keys; guardrails, alerts and the top level keep unknown ones.
    for (const nested of [out.forms, out.forms.waOptIn, out.forms.thankYou, out.campaign, out.campaign.location]) expect((nested as Record<string, unknown>).extra).toBeUndefined()
    expect(out.alerts.extra).toBe('a')
  })

  it('is idempotent across junk inputs', () => {
    const inputs: unknown[] = [
      null,
      { guardrails: { approvalAbovePct: 33.5, approvalAboveRupees: -5, publishAlwaysNeedsApproval: 'false' }, alerts: { notifyEmails: ['A@X.COM', 'bad'] } },
      { forms: { privacyUrl: '  HTTPS://A.COM/p  ', locale: ' hi_IN ', thankYou: { title: '  Thanks  ' } }, campaign: { allowedCtas: ['get_quote'], defaultCta: 'nope', location: { lat: 12.123456789, lng: 0 } } },
      { forms: { privacyLinkText: 'x'.repeat(100), waOptIn: { key: ' opt_in ' } }, campaign: { country: ['us', 'in'], radiusKm: 0.2 } },
    ]
    for (const raw of inputs) {
      const once = sanitizeMetaManage(raw)
      expect(sanitizeMetaManage(once)).toEqual(once)
    }
  })

  it('a text field with long leading spaces is not blanked, and a second pass gives the same result', () => {
    const once = sanitizeMetaManage({ forms: { privacyLinkText: `${' '.repeat(60)}Privacy` } })
    expect(once.forms.privacyLinkText).not.toBe('')
    expect(sanitizeMetaManage(once)).toEqual(once)
  })

  it('a 300+ character URL is idempotent when the cut lands on a space', () => {
    const raw = `https://a.com/${'a'.repeat(285)} b`
    const once = sanitizeMetaManage({ forms: { privacyUrl: raw } })
    expect(sanitizeMetaManage(once).forms.privacyUrl).toBe(once.forms.privacyUrl)
  })
})

describe('loadMetaManage', () => {
  const db = (get: () => Promise<unknown>) => ({ doc: () => ({ get }) }) as never

  it('falls back to the defaults when the doc, its data or metaManage is missing or junk', async () => {
    for (const snapshot of [{ data: () => undefined }, { data: () => ({}) }, { data: () => ({ doc: null }) }, { data: () => ({ doc: { metaManage: 'junk' } }) }])
      expect(await loadMetaManage(db(async () => snapshot))).toEqual(d)
  })

  it('sanitizes what it reads', async () => {
    const out = await loadMetaManage(db(async () => ({ data: () => ({ doc: { metaManage: { guardrails: { publishAlwaysNeedsApproval: 'false', approvalAbovePct: 1e9 } } } }) })))
    expect(out.guardrails).toMatchObject({ publishAlwaysNeedsApproval: true, approvalAbovePct: 1000 })
  })
})
