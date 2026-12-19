import { describe, expect, it } from 'vitest'
import { adPayload, adsetPayload, applySpecialCategoryRules, campaignPayload, creativePayload, istIso, validateBuild, type BuildInput, type CampaignDefaults } from './metaCreateLib'

const defaults: CampaignDefaults = {
  specialAdCategories: ['HOUSING'], country: ['IN'], location: { lat: 17.4, lng: 78.4, label: 'Hyderabad' }, radiusKm: 25, minRadiusKmHousing: 25,
  defaultDailyBudget: 1000, allowedCtas: ['SIGN_UP', 'LEARN_MORE'], defaultCta: 'SIGN_UP', advantagePlacements: true,
}
const input: BuildInput = {
  campaignName: 'C', adsetName: 'S', adName: 'A', dailyBudget: 1500, startTime: '2026-03-10T00:00:00Z', endTime: '2026-03-20T00:00:00Z',
  lat: 17.4, lng: 78.4, radiusKm: 30, ageMin: 18, ageMax: 65, formId: '111', imageHash: 'hash', primaryText: 'Hello', headline: 'Head', cta: 'SIGN_UP',
}
const build = (patch: Record<string, unknown>) => ({ ...input, ...patch }) as BuildInput
const adset = (patch: Record<string, unknown> = {}) => adsetPayload({ ...build(patch), campaignId: 'c1' }, defaults, '555')
const problems = (patch: Record<string, unknown>) => validateBuild(build(patch), defaults).problems

describe('campaignPayload fixed values', () => {
  it('pins objective, status, buying type and copies categories from defaults', () => {
    const payload = campaignPayload({ name: 'C' }, { ...defaults, specialAdCategories: ['HOUSING', 'EMPLOYMENT'], country: ['IN', 'AE'] })
    expect(payload).toMatchObject({ objective: 'OUTCOME_LEADS', status: 'PAUSED', buying_type: 'AUCTION', special_ad_categories: ['HOUSING', 'EMPLOYMENT'], special_ad_category_country: ['IN', 'AE'] })
  })
  it('ignores a smuggled status, objective or budget', () => {
    const payload = campaignPayload({ name: 'C', status: 'ACTIVE', objective: 'OUTCOME_SALES', daily_budget: 99 } as unknown as { name: string }, defaults)
    expect(payload.status).toBe('PAUSED')
    expect(payload.objective).toBe('OUTCOME_LEADS')
    expect(payload).not.toHaveProperty('daily_budget')
  })
})

describe('adsetPayload budgets', () => {
  it('converts rupees to minor units, rounding 0.005 rupees up to 1 paisa', () => {
    expect(adset({ dailyBudget: 0.005 }).daily_budget).toBe('1')
  })
  it('accepts exactly 1e7 rupees', () => {
    expect(adset({ dailyBudget: 1e7 }).daily_budget).toBe('1000000000')
    expect(problems({ dailyBudget: 1e7 })).toEqual([])
  })
  it('rejects 1e7 + 1 paisa in validation', () => {
    expect(problems({ dailyBudget: 1e7 + 0.01 })).toContain('Budget is too large.')
  })
  it.each([
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['-Infinity', Number.NEGATIVE_INFINITY],
    ['negative', -1],
    ['zero', 0],
    ['a string', '1500'],
  ])('validateBuild rejects a %s daily budget', (_label, value) => {
    expect(problems({ dailyBudget: value })).toContain('Budget must be more than zero.')
  })
  it.each([
    ['NaN', Number.NaN],
    ['negative', -1],
    ['a string', '1500'],
  ])('validateBuild rejects a %s lifetime budget', (_label, value) => {
    expect(problems({ dailyBudget: undefined, lifetimeBudget: value })).toContain('Budget must be more than zero.')
  })
  // Behaviour: the builder does not validate; validateBuild is the only gate.
  it('builder passes NaN through as the string "NaN" (validateBuild must run first)', () => {
    expect(adset({ dailyBudget: Number.NaN }).daily_budget).toBe('NaN')
  })
  it('falls back to the default daily budget when none is given', () => {
    expect(adset({ dailyBudget: undefined }).daily_budget).toBe('100000')
  })
  it('with both budgets, the builder throws', () => {
    expect(() => adset({ dailyBudget: 1500, lifetimeBudget: 50000 })).toThrow('not both')
  })
  // BUG: validateBuild accepts both budgets and only checks the daily one, so the lifetime value is silently dropped.
  it('validateBuild rejects a build that gives both a daily and a lifetime budget', () => {
    expect(validateBuild(build({ dailyBudget: 1500, lifetimeBudget: 50000 }), defaults).ok).toBe(false)
  })
  // BUG: 0.004 rupees passes "budget > 0" but rounds to "0" minor units in the payload.
  it('validateBuild rejects a budget that rounds to zero minor units', () => {
    expect(adset({ dailyBudget: 0.004 }).daily_budget).toBe('0')
    expect(validateBuild(build({ dailyBudget: 0.004 }), defaults).ok).toBe(false)
  })
  it('lifetime budget without end time throws in the builder and is rejected by validation', () => {
    expect(() => adset({ dailyBudget: undefined, lifetimeBudget: 5000, endTime: undefined })).toThrow('end time')
    expect(() => adset({ dailyBudget: undefined, lifetimeBudget: 5000, endTime: '' })).toThrow('end time')
    expect(problems({ dailyBudget: undefined, lifetimeBudget: 5000, endTime: undefined })).toContain('A lifetime budget needs an end time.')
  })
})

describe('times', () => {
  it('start equal to end is rejected', () => {
    expect(problems({ startTime: '2026-03-10T00:00:00Z', endTime: '2026-03-10T00:00:00Z' })).toContain('Start must be before the end.')
  })
  it('end one second after start is accepted', () => {
    expect(problems({ startTime: '2026-03-10T00:00:00Z', endTime: '2026-03-10T00:00:01Z' })).toEqual([])
  })
  // Behaviour: there is no "start in the past" check; Meta decides what to do with it.
  it('start in the past is accepted by validateBuild', () => {
    expect(problems({ startTime: '2000-01-01T00:00:00Z', endTime: '2000-01-02T00:00:00Z' })).toEqual([])
  })
  it.each(['', 'nope', '2026-13-01T00:00:00Z', '2026-03-10T25:00:00Z'])('invalid start %j is rejected and istIso throws', (value) => {
    expect(problems({ startTime: value })).toContain('Start time is required.')
    expect(() => istIso(value)).toThrow('Invalid date')
  })
  it('invalid end is rejected and the builder throws', () => {
    expect(problems({ endTime: 'nope' })).toContain('End time is not a valid date.')
    expect(() => adset({ endTime: 'nope' })).toThrow('Invalid date')
  })
  // Behaviour: V8 rolls 30 February over to 2 March rather than rejecting it.
  it('30 February is accepted and rolls over to 2 March', () => {
    expect(istIso('2026-02-30T00:00:00Z')).toBe('2026-03-02T05:30:00+05:30')
  })
  it('a start already in +05:30 is not converted twice', () => {
    expect(istIso('2026-03-10T09:00:00+05:30')).toBe('2026-03-10T09:00:00+05:30')
  })
  it('a start in Z is shifted once', () => {
    expect(istIso('2026-03-10T03:30:00Z')).toBe('2026-03-10T09:00:00+05:30')
  })
  it('handles the 23:59 to midnight IST boundary', () => {
    expect(istIso('2026-03-10T18:29:59Z')).toBe('2026-03-10T23:59:59+05:30')
    expect(istIso('2026-03-10T18:30:00Z')).toBe('2026-03-11T00:00:00+05:30')
    expect(istIso('2026-12-31T18:30:00Z')).toBe('2027-01-01T00:00:00+05:30')
  })
  it('drops milliseconds', () => {
    expect(istIso('2026-03-10T03:30:00.999Z')).toBe('2026-03-10T09:00:00+05:30')
  })
  it('builder emits both times with +05:30', () => {
    const payload = adset()
    expect(payload.start_time).toMatch(/\+05:30$/)
    expect(payload.end_time).toMatch(/\+05:30$/)
  })
  it('omits end_time when there is none', () => {
    expect(adset({ endTime: undefined })).not.toHaveProperty('end_time')
  })
})

describe('location', () => {
  it.each([
    ['lat 0', { lat: 0 }],
    ['lng 0', { lng: 0 }],
    ['lat 90', { lat: 90 }],
    ['lat -90', { lat: -90 }],
    ['lng 180', { lng: 180 }],
    ['lng -180', { lng: -180 }],
    ['radius 1', { radiusKm: 1 }],
    ['radius 80', { radiusKm: 80 }],
  ])('accepts %s', (_label, patch) => {
    expect(problems(patch)).toEqual([])
  })
  it.each([
    ['lat 90.0001', { lat: 90.0001 }, 'Latitude'],
    ['lat -90.0001', { lat: -90.0001 }, 'Latitude'],
    ['lat NaN', { lat: Number.NaN }, 'Latitude'],
    ['lng 180.0001', { lng: 180.0001 }, 'Longitude'],
    ['lng NaN', { lng: Number.NaN }, 'Longitude'],
    ['radius 0.5', { radiusKm: 0.5 }, 'Radius'],
    ['radius 80.1', { radiusKm: 80.1 }, 'Radius'],
    ['radius NaN', { radiusKm: Number.NaN }, 'Radius'],
  ])('rejects %s', (_label, patch, word) => {
    expect(problems(patch).some((problem) => problem.startsWith(word))).toBe(true)
  })
  it('custom_locations carries lat 0 / lng 0 exactly and the kilometer unit', () => {
    expect(adset({ lat: 0, lng: 0, radiusKm: 80 }).targeting.geo_locations).toEqual({ custom_locations: [{ latitude: 0, longitude: 0, radius: 80, distance_unit: 'kilometer' }] })
  })
  it('housing raises a radius below the minimum, keeps one exactly at it', () => {
    expect(applySpecialCategoryRules({ ...input, radiusKm: 24.9 }, defaults).input.radiusKm).toBe(25)
    const atMin = applySpecialCategoryRules({ ...input, radiusKm: 25 }, defaults)
    expect(atMin.input.radiusKm).toBe(25)
    expect(atMin.warnings).toEqual([])
  })
  // Behaviour: a minimum above 80 forces a radius validateBuild then rejects. Settings clamp the minimum to 1..80, so this is unreachable through settings.
  it('a housing minimum above 80 produces a radius validateBuild rejects', () => {
    const forced = applySpecialCategoryRules({ ...input, radiusKm: 10 }, { ...defaults, minRadiusKmHousing: 100 })
    expect(forced.input.radiusKm).toBe(100)
    expect(validateBuild(forced.input, defaults).problems).toContain('Radius must be between 1 and 80 km.')
  })
  // Behaviour: NaN < min is false, so housing leaves a NaN radius alone with no warning; validateBuild catches it.
  it('housing does not repair a NaN radius', () => {
    const forced = applySpecialCategoryRules({ ...input, radiusKm: Number.NaN }, defaults)
    expect(forced.input.radiusKm).toBeNaN()
    expect(forced.warnings).toEqual([])
  })
})

describe('applySpecialCategoryRules age, gender and targeting', () => {
  it('forces age 18-65 even when age_min > age_max', () => {
    const { input: forced, warnings } = applySpecialCategoryRules({ ...input, ageMin: 50, ageMax: 20 }, defaults)
    expect(forced).toMatchObject({ ageMin: 18, ageMax: 65 })
    expect(warnings).toHaveLength(1)
  })
  it('warns when only one end of the age range is off', () => {
    expect(applySpecialCategoryRules({ ...input, ageMin: 18, ageMax: 64 }, defaults).warnings).toHaveLength(1)
    expect(applySpecialCategoryRules({ ...input, ageMin: 19, ageMax: 65 }, defaults).warnings).toHaveLength(1)
  })
  it.each([[[1]], [[2]], [[1, 2]]])('removes genders %j with one warning', (genders) => {
    const { input: forced, warnings } = applySpecialCategoryRules({ ...input, genders }, defaults)
    expect(forced).not.toHaveProperty('genders')
    expect(warnings).toHaveLength(1)
  })
  it('an empty genders array gets no warning and no genders in the payload', () => {
    const { input: forced, warnings } = applySpecialCategoryRules({ ...input, genders: [] }, defaults)
    expect(warnings).toEqual([])
    expect(adsetPayload({ ...forced, campaignId: 'c' }, defaults, '5').targeting).not.toHaveProperty('genders')
  })
  it('removes detailed targeting alone, exclusions alone, and null values, with one warning each time', () => {
    for (const patch of [{ detailedTargeting: { interests: [1] } }, { exclusions: { interests: [2] } }, { detailedTargeting: null }]) {
      const { input: forced, warnings } = applySpecialCategoryRules({ ...input, ...patch }, defaults)
      expect(forced).not.toHaveProperty('detailedTargeting')
      expect(forced).not.toHaveProperty('exclusions')
      expect(warnings).toHaveLength(1)
    }
  })
  it('warns once per forced change, four at most', () => {
    const { warnings } = applySpecialCategoryRules({ ...input, ageMin: 30, genders: [2], radiusKm: 2, detailedTargeting: {}, exclusions: {} }, defaults)
    expect(warnings).toHaveLength(4)
    expect(new Set(warnings).size).toBe(4)
  })
  // Behaviour: matching is case-sensitive. Settings upper-case categories, so lowercase cannot arrive through settings.
  it('lowercase "housing" triggers the rules', () => {
    const result = applySpecialCategoryRules({ ...input, ageMin: 30, genders: [1] }, { ...defaults, specialAdCategories: ['housing'] })
    expect(result.warnings.length).toBeGreaterThan(0)
    expect(result.input.genders).toBeUndefined()
  })
  it.each([[[]], [['NONE']], [['EMPLOYMENT']]])('categories %j leave the input untouched', (categories) => {
    const original = { ...input, ageMin: 30, genders: [1], radiusKm: 2 }
    const result = applySpecialCategoryRules(original, { ...defaults, specialAdCategories: categories })
    expect(result.input).toBe(original)
    expect(result.warnings).toEqual([])
  })
  it('does not mutate its input', () => {
    const genders = [1, 2]
    const detailedTargeting = { interests: [1] }
    const original = { ...input, ageMin: 30, ageMax: 40, radiusKm: 2, genders, detailedTargeting, exclusions: { x: 1 } }
    const snapshot = structuredClone(original)
    const result = applySpecialCategoryRules(original, defaults)
    expect(original).toEqual(snapshot)
    expect(genders).toEqual([1, 2])
    expect(result.input).not.toBe(original)
  })
})

describe('unexpected keys cannot leak', () => {
  const hostile = {
    ...input, status: 'ACTIVE', bid_amount: 500, bid_strategy: 'LOWEST_COST_WITH_BID_CAP', effective_status: 'ACTIVE',
    targeting: { publisher_platforms: ['facebook'], facebook_positions: ['feed'], age_min: 13 }, publisher_platforms: ['instagram'], genders: [1],
  }
  it('adsetPayload ignores status, bid_amount, placements and a raw targeting override', () => {
    const { input: forced } = applySpecialCategoryRules(hostile, defaults)
    const payload = adsetPayload({ ...forced, campaignId: 'c' }, defaults, '5')
    const json = JSON.stringify(payload)
    expect(payload.status).toBe('PAUSED')
    expect(payload.bid_strategy).toBe('LOWEST_COST_WITHOUT_CAP')
    expect(json).not.toContain('ACTIVE')
    expect(json).not.toContain('bid_amount')
    expect(json).not.toContain('publisher_platforms')
    expect(json).not.toContain('positions')
    expect(json).not.toContain('placements')
    expect(payload.targeting.age_min).toBe(18)
    expect(payload.targeting.targeting_automation).toEqual({ advantage_audience: 1 })
  })
  it('creativePayload and adPayload ignore a smuggled status', () => {
    const creative = creativePayload({ name: 'Cr', imageHash: 'h', primaryText: 'p', headline: 'hd', cta: 'SIGN_UP', formId: '111', status: 'ACTIVE' } as Parameters<typeof creativePayload>[0], '5', defaults)
    const ad = adPayload({ name: 'A', adsetId: 's', creativeId: 'c', status: 'ACTIVE' } as Parameters<typeof adPayload>[0])
    expect(JSON.stringify(creative)).not.toContain('ACTIVE')
    expect(ad.status).toBe('PAUSED')
    expect(JSON.stringify(ad)).not.toContain('ACTIVE')
  })
  it('no builder output contains ACTIVE for lifetime, daily, housing and non-housing builds', () => {
    const lifetime = adsetPayload({ ...build({ dailyBudget: undefined, lifetimeBudget: 9000 }), campaignId: 'c' }, defaults, '5')
    const other = { ...defaults, specialAdCategories: ['NONE'] }
    const outputs = [
      campaignPayload({ name: 'C' }, defaults), campaignPayload({ name: 'C' }, other), adset(), lifetime,
      creativePayload({ name: 'Cr', imageHash: 'h', primaryText: 'p', headline: 'hd', cta: 'LEARN_MORE', formId: '111' }, '5', defaults),
      adPayload({ name: 'A', adsetId: 's', creativeId: 'c' }),
    ]
    expect(JSON.stringify(outputs)).not.toContain('ACTIVE')
  })
})

describe('text and CTA', () => {
  const creative = (patch: Record<string, unknown>, withDefaults = true) =>
    creativePayload({ name: 'Cr', imageHash: 'h', primaryText: 'p', headline: 'hd', cta: 'SIGN_UP', formId: '111', ...patch } as Parameters<typeof creativePayload>[0], '555', withDefaults ? defaults : undefined)

  it('keeps emoji and newlines intact in the creative', () => {
    const text = 'Line one 🏠\nLine two\r\n✨ ready'
    const linkData = creative({ primaryText: text, headline: '🏡 Villas' }).object_story_spec.link_data
    expect(linkData.message).toBe(text)
    expect(linkData.name).toBe('🏡 Villas')
    expect(problems({ primaryText: text })).toEqual([])
  })
  it('builds call_to_action as {type, value: {lead_gen_form_id}}', () => {
    expect(creative({ cta: 'LEARN_MORE', formId: '123' }).object_story_spec.link_data.call_to_action).toEqual({ type: 'LEARN_MORE', value: { lead_gen_form_id: '123' } })
  })
  // Behaviour: lengths count UTF-16 code units, so an emoji counts as 2.
  it('a 2,000-unit text ending in a surrogate pair is accepted; 2,001 units is rejected', () => {
    expect('x'.repeat(1998) + '😀').toHaveLength(2000)
    expect(problems({ primaryText: 'x'.repeat(1998) + '😀' })).toEqual([])
    expect(problems({ primaryText: 'x'.repeat(1999) + '😀' })).toContain('Primary text must be 2,000 characters or fewer.')
  })
  it('primary text 2,000 and headline 255 are accepted; whitespace-only is required', () => {
    expect(problems({ primaryText: 'x'.repeat(2000), headline: 'x'.repeat(255) })).toEqual([])
    expect(problems({ primaryText: ' \n\t ' })).toContain('Primary text is required.')
    expect(problems({ headline: '   ' })).toContain('Headline is required.')
  })
  it('a lowercase CTA is rejected by both creativePayload and validateBuild', () => {
    expect(() => creative({ cta: 'sign_up' })).toThrow('not allowed')
    expect(problems({ cta: 'sign_up' })).toContain('Pick an allowed button.')
  })
  it('a CTA not in the list is rejected; without defaults creativePayload does not check', () => {
    expect(() => creative({ cta: 'BUY_NOW' })).toThrow('not allowed')
    expect(creative({ cta: 'BUY_NOW' }, false).object_story_spec.link_data.call_to_action.type).toBe('BUY_NOW')
  })
  it('an empty or blank formId is rejected', () => {
    expect(problems({ formId: '' })).toContain('Pick a lead form.')
    expect(problems({ formId: '   ' })).toContain('Pick a lead form.')
  })
  // BUG: a padded formId passes validation (it only trims for the blank check) and goes to Meta untrimmed.
  it('a formId with surrounding or inner spaces is rejected or trimmed before reaching Meta', () => {
    const sent = creative({ formId: ' 123 ' }).object_story_spec.link_data.call_to_action.value.lead_gen_form_id
    const accepted = validateBuild(build({ formId: ' 123 ' }), defaults).ok && validateBuild(build({ formId: '12 3' }), defaults).ok
    expect(accepted && sent !== '123').toBe(false)
  })
  it.each([['campaignName'], ['adsetName'], ['adName'], ['imageHash']])('requires %s', (field) => {
    expect(validateBuild(build({ [field]: undefined }), defaults).ok).toBe(false)
  })
  it('collects several problems at once', () => {
    expect(problems({ campaignName: '', formId: '', dailyBudget: 0, lat: 100, radiusKm: 0 }).length).toBeGreaterThanOrEqual(5)
  })
})
