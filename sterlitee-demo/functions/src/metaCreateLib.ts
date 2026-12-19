// Pure payload builders and housing rules for creating Meta campaigns. Nothing here ever produces ACTIVE: publishing is a separate step.

// TODO import from metaManageSettings
export type CampaignDefaults = {
  specialAdCategories: string[]
  country: string[]
  location: { lat: number; lng: number; label: string }
  radiusKm: number
  minRadiusKmHousing: number
  defaultDailyBudget: number
  allowedCtas: string[]
  defaultCta: string
  advantagePlacements: boolean
}

// Budgets are in rupees here; the payloads carry minor units.
export type BuildInput = {
  campaignName: string
  adsetName: string
  adName: string
  dailyBudget?: number
  lifetimeBudget?: number
  startTime: string
  endTime?: string
  lat: number
  lng: number
  radiusKm: number
  ageMin: number
  ageMax: number
  genders?: number[]
  detailedTargeting?: unknown
  exclusions?: unknown
  formId: string
  imageHash: string
  primaryText: string
  headline: string
  cta: string
}

const MAX_BUDGET_RUPEES = 10_000_000
const HOUSING = 'HOUSING'
const minor = (rupees: number): string => String(Math.round(rupees * 100))

// ISO with an explicit +05:30 offset, the way Meta reads schedule times for an India account.
// A time with no offset is India time, so the server's own timezone never matters.
const NO_OFFSET = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?)?$/
const parseIst = (when: string): number => {
  const raw = String(when).trim()
  if (!NO_OFFSET.test(raw)) return Date.parse(raw)
  return Date.parse(raw.includes('T') ? `${raw}+05:30` : `${raw}T00:00:00+05:30`)
}

export function istIso(when: string): string {
  const time = parseIst(when)
  if (!Number.isFinite(time)) throw new Error('Invalid date')
  return new Date(time + 19_800_000).toISOString().replace(/\.\d{3}Z$/, '+05:30')
}

export function campaignPayload(input: { name: string }, defaults: CampaignDefaults) {
  return {
    name: input.name,
    objective: 'OUTCOME_LEADS',
    status: 'PAUSED',
    special_ad_categories: defaults.specialAdCategories,
    special_ad_category_country: defaults.country,
    buying_type: 'AUCTION',
    // Budget lives on the ad set; v23 requires saying so when the campaign has none. Verify this field on v23.
    is_adset_budget_sharing_enabled: false,
  }
}

export function adsetPayload(input: BuildInput & { campaignId: string }, defaults: CampaignDefaults, pageId: string) {
  if (input.dailyBudget !== undefined && input.lifetimeBudget !== undefined) throw new Error('Choose a daily or a lifetime budget, not both.')
  const lifetime = input.lifetimeBudget !== undefined && input.dailyBudget === undefined
  if (lifetime && !input.endTime) throw new Error('A lifetime budget needs an end time')
  // No `publisher_platforms` key: leaving it out is what turns on Advantage+ placements.
  return {
    name: input.adsetName,
    campaign_id: input.campaignId,
    billing_event: 'IMPRESSIONS',
    optimization_goal: 'LEAD_GENERATION',
    destination_type: 'ON_AD',
    promoted_object: { page_id: pageId },
    bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
    status: 'PAUSED',
    ...(lifetime ? { lifetime_budget: minor(input.lifetimeBudget as number) } : { daily_budget: minor(input.dailyBudget ?? defaults.defaultDailyBudget) }),
    start_time: istIso(input.startTime),
    ...(input.endTime ? { end_time: istIso(input.endTime) } : {}),
    targeting: {
      geo_locations: { custom_locations: [{ latitude: input.lat, longitude: input.lng, radius: input.radiusKm, distance_unit: 'kilometer' }] },
      age_min: input.ageMin,
      age_max: input.ageMax,
      ...(input.genders && input.genders.length > 0 ? { genders: input.genders } : {}),
      targeting_automation: { advantage_audience: 1 },
    },
  }
}

// Special ad category HOUSING: Meta rejects age/gender/small-radius/detailed targeting, so force it and say what changed.
export function applySpecialCategoryRules<TInput extends Pick<BuildInput, 'ageMin' | 'ageMax' | 'radiusKm' | 'genders' | 'detailedTargeting' | 'exclusions'>>(
  input: TInput,
  defaults: CampaignDefaults,
): { input: TInput; warnings: string[] } {
  if (!defaults.specialAdCategories.some(category => category.trim().toUpperCase() === HOUSING)) return { input, warnings: [] }
  const warnings: string[] = []
  const next = { ...input }
  if (next.ageMin !== 18 || next.ageMax !== 65) {
    next.ageMin = 18
    next.ageMax = 65
    warnings.push('Housing ads cannot target by age, so the age range was set to 18 to 65+.')
  }
  if (next.genders && next.genders.length > 0) {
    delete next.genders
    warnings.push('Housing ads cannot target by gender, so all genders are included.')
  }
  if (next.radiusKm < defaults.minRadiusKmHousing) {
    next.radiusKm = defaults.minRadiusKmHousing
    warnings.push(`Housing ads need a location radius of at least ${defaults.minRadiusKmHousing} km, so the radius was increased.`)
  }
  if (next.detailedTargeting !== undefined || next.exclusions !== undefined) {
    delete next.detailedTargeting
    delete next.exclusions
    warnings.push('Housing ads cannot use interest or exclusion targeting, so it was removed.')
  }
  return { input: next, warnings }
}

export function creativePayload(
  input: { name: string; imageHash: string; primaryText: string; headline: string; cta: string; formId: string },
  pageId: string,
  defaults?: Pick<CampaignDefaults, 'allowedCtas'>,
) {
  if (defaults && !defaults.allowedCtas.includes(input.cta)) throw new Error(`Button ${input.cta} is not allowed`)
  const formId = input.formId.trim()
  return {
    name: input.name,
    object_story_spec: {
      page_id: pageId,
      link_data: {
        image_hash: input.imageHash,
        link: 'http://fb.me/',
        message: input.primaryText,
        name: input.headline,
        call_to_action: { type: input.cta, value: { lead_gen_form_id: formId } },
      },
    },
  }
}

export const adPayload = (input: { name: string; adsetId: string; creativeId: string }) => ({
  name: input.name,
  adset_id: input.adsetId,
  creative: { creative_id: input.creativeId },
  status: 'PAUSED',
})

export function validateBuild(input: BuildInput, defaults: CampaignDefaults): { ok: boolean; problems: string[] } {
  const problems: string[] = []
  const blank = (value: unknown) => typeof value !== 'string' || value.trim() === ''
  if (blank(input.campaignName)) problems.push('Campaign name is required.')
  if (blank(input.adsetName)) problems.push('Ad set name is required.')
  if (blank(input.adName)) problems.push('Ad name is required.')
  if (blank(input.formId) || !/^\d+$/.test(input.formId)) problems.push('Pick a lead form.')
  if (blank(input.imageHash)) problems.push('Upload an image.')
  if (blank(input.primaryText)) problems.push('Primary text is required.')
  else if (input.primaryText.length > 2000) problems.push('Primary text must be 2,000 characters or fewer.')
  if (blank(input.headline)) problems.push('Headline is required.')
  else if (input.headline.length > 255) problems.push('Headline must be 255 characters or fewer.')
  if (!defaults.allowedCtas.includes(input.cta)) problems.push('Pick an allowed button.')
  const budget = input.dailyBudget ?? input.lifetimeBudget
  if (input.dailyBudget !== undefined && input.lifetimeBudget !== undefined) problems.push('Choose a daily or a lifetime budget, not both.')
  if (typeof budget !== 'number' || !Number.isFinite(budget) || Math.round(budget * 100) < 1) problems.push('Budget must be more than zero.')
  else if (budget > MAX_BUDGET_RUPEES) problems.push('Budget is too large.')
  const start = parseIst(input.startTime)
  const end = input.endTime ? parseIst(input.endTime) : NaN
  if (Number.isNaN(start)) problems.push('Start time is required.')
  if (input.endTime && Number.isNaN(end)) problems.push('End time is not a valid date.')
  else if (!Number.isNaN(start) && !Number.isNaN(end) && start >= end) problems.push('Start must be before the end.')
  if (input.dailyBudget === undefined && input.lifetimeBudget !== undefined && !input.endTime) problems.push('A lifetime budget needs an end time.')
  if (!(input.lat >= -90 && input.lat <= 90)) problems.push('Latitude must be between -90 and 90.')
  if (!(input.lng >= -180 && input.lng <= 180)) problems.push('Longitude must be between -180 and 180.')
  if (!(input.radiusKm >= 1 && input.radiusKm <= 80)) problems.push('Radius must be between 1 and 80 km.')
  return { ok: problems.length === 0, problems }
}
