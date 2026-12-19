import { describe, expect, it } from 'vitest'
import { adPayload, adsetPayload, applySpecialCategoryRules, campaignPayload, creativePayload, istIso, validateBuild, type BuildInput, type CampaignDefaults } from './metaCreateLib'

const defaults: CampaignDefaults = {
  specialAdCategories: ['HOUSING'], country: ['IN'], location: { lat: 17.4, lng: 78.4, label: 'Hyderabad' }, radiusKm: 25, minRadiusKmHousing: 25,
  defaultDailyBudget: 1000, allowedCtas: ['SIGN_UP', 'LEARN_MORE'], defaultCta: 'SIGN_UP', advantagePlacements: true,
}
const input: BuildInput = {
  campaignName: 'C', adsetName: 'S', adName: 'A', dailyBudget: 1500, startTime: '2026-03-10T00:00:00Z', endTime: '2026-03-20T00:00:00Z',
  lat: 17.4, lng: 78.4, radiusKm: 30, ageMin: 25, ageMax: 40, genders: [1], formId: '111', imageHash: 'hash', primaryText: 'Hello', headline: 'Head', cta: 'SIGN_UP',
}

describe('payloads', () => {
  it('campaign is PAUSED and uses the defaults', () => {
    expect(campaignPayload({ name: 'C' }, defaults)).toEqual({
      name: 'C', objective: 'OUTCOME_LEADS', status: 'PAUSED', special_ad_categories: ['HOUSING'], special_ad_category_country: ['IN'], buying_type: 'AUCTION', is_adset_budget_sharing_enabled: false,
    })
  })
  it('ad set has fixed values, minor-unit budget, +05:30 times and no placements', () => {
    const payload = adsetPayload({ ...input, campaignId: 'c1' }, defaults, '555')
    expect(payload).toMatchObject({
      billing_event: 'IMPRESSIONS', optimization_goal: 'LEAD_GENERATION', destination_type: 'ON_AD', promoted_object: { page_id: '555' },
      bid_strategy: 'LOWEST_COST_WITHOUT_CAP', status: 'PAUSED', daily_budget: '150000', start_time: '2026-03-10T05:30:00+05:30', end_time: '2026-03-20T05:30:00+05:30',
    })
    expect(payload).not.toHaveProperty('lifetime_budget')
    expect(payload.targeting).toEqual({
      geo_locations: { custom_locations: [{ latitude: 17.4, longitude: 78.4, radius: 30, distance_unit: 'kilometer' }] }, age_min: 25, age_max: 40, genders: [1], targeting_automation: { advantage_audience: 1 },
    })
    expect(JSON.stringify(payload)).not.toContain('placements')
  })
  it('lifetime budget needs an end time', () => {
    const lifetime = { ...input, dailyBudget: undefined, lifetimeBudget: 5000, campaignId: 'c1' }
    expect(adsetPayload(lifetime, defaults, '555')).toMatchObject({ lifetime_budget: '500000' })
    expect(() => adsetPayload({ ...lifetime, endTime: undefined }, defaults, '555')).toThrow()
  })
  it('creative and ad payloads', () => {
    expect(creativePayload({ name: 'Cr', imageHash: 'h', primaryText: 'p', headline: 'hd', cta: 'SIGN_UP', formId: '111' }, '555', defaults)).toEqual({
      name: 'Cr', object_story_spec: { page_id: '555', link_data: { image_hash: 'h', link: 'http://fb.me/', message: 'p', name: 'hd', call_to_action: { type: 'SIGN_UP', value: { lead_gen_form_id: '111' } } } },
    })
    expect(() => creativePayload({ name: 'Cr', imageHash: 'h', primaryText: 'p', headline: 'hd', cta: 'BUY_NOW', formId: '111' }, '555', defaults)).toThrow()
    expect(adPayload({ name: 'A', adsetId: 's', creativeId: 'cr' })).toEqual({ name: 'A', adset_id: 's', creative: { creative_id: 'cr' }, status: 'PAUSED' })
  })
  it('nothing is ACTIVE', () => {
    const all = [campaignPayload({ name: 'C' }, defaults), adsetPayload({ ...input, campaignId: 'c' }, defaults, '5'), adPayload({ name: 'A', adsetId: 's', creativeId: 'c' })]
    expect(JSON.stringify(all)).not.toContain('ACTIVE')
  })
  it('istIso needs a real date', () => {
    expect(() => istIso('nope')).toThrow()
  })
})

describe('applySpecialCategoryRules', () => {
  it('forces the housing limits and warns once per change', () => {
    const { input: forced, warnings } = applySpecialCategoryRules({ ...input, radiusKm: 5, detailedTargeting: { interests: [1] }, exclusions: {} }, defaults)
    expect(forced).toMatchObject({ ageMin: 18, ageMax: 65, radiusKm: 25 })
    expect(forced).not.toHaveProperty('genders')
    expect(forced).not.toHaveProperty('detailedTargeting')
    expect(forced).not.toHaveProperty('exclusions')
    expect(warnings).toHaveLength(4)
  })
  it('leaves a compliant input and non-housing campaigns alone', () => {
    const clean = { ...input, ageMin: 18, ageMax: 65, genders: undefined }
    expect(applySpecialCategoryRules(clean, defaults).warnings).toEqual([])
    const other = applySpecialCategoryRules(input, { ...defaults, specialAdCategories: [] })
    expect(other.input).toBe(input)
    expect(other.warnings).toEqual([])
  })
})

describe('validateBuild', () => {
  it('accepts a good build', () => {
    expect(validateBuild(input, defaults)).toEqual({ ok: true, problems: [] })
  })
  it.each([
    ['budget zero', { dailyBudget: 0 }],
    ['budget too big', { dailyBudget: 10_000_001 }],
    ['start after end', { startTime: '2026-04-01T00:00:00Z' }],
    ['bad lat', { lat: 91 }],
    ['bad lng', { lng: -181 }],
    ['radius 0', { radiusKm: 0 }],
    ['radius 81', { radiusKm: 81 }],
    ['long primary text', { primaryText: 'x'.repeat(2001) }],
    ['long headline', { headline: 'x'.repeat(256) }],
    ['no form', { formId: '' }],
    ['no name', { campaignName: ' ' }],
    ['bad cta', { cta: 'BUY_NOW' }],
    ['lifetime without end', { dailyBudget: undefined, lifetimeBudget: 100, endTime: undefined }],
  ])('rejects %s', (_label, patch) => {
    const result = validateBuild({ ...input, ...patch } as BuildInput, defaults)
    expect(result.ok).toBe(false)
    expect(result.problems.length).toBeGreaterThan(0)
  })
})
