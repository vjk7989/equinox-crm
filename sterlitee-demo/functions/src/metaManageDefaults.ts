// Pure Meta management settings (no Node imports) so the browser bundle can share it.

export type MetaManageSettings = {
  forms: {
    privacyUrl: string
    privacyLinkText: string
    locale: string
    defaultQuestions: string[]
    allowedPrefill: string[]
    waOptIn: { enabled: boolean; key: string; text: string; required: boolean }
    thankYou: { title: string; body: string; buttonText: string; websiteUrl: string }
  }
  campaign: {
    specialAdCategories: string[]
    country: string[]
    location: { lat: number | null; lng: number | null; label: string }
    radiusKm: number
    minRadiusKmHousing: number
    defaultDailyBudget: number
    allowedCtas: string[]
    defaultCta: string
    advantagePlacements: boolean
  }
  guardrails: {
    approvalAbovePct: number
    approvalAboveRupees: number
    hardMaxDailyBudget: number
    publishAlwaysNeedsApproval: boolean
    allowedRoles: string[]
  }
  alerts: {
    enabled: boolean
    dailySpendCap: number
    cplJumpPct: number
    cplBaselineDays: number
    minLeadsForCpl: number
    autoPauseOnCap: boolean
    autoPauseOnCplJump: boolean
    notifyRoles: string[]
    notifyEmails: string[]
  }
}

export const DEFAULT_META_MANAGE: MetaManageSettings = {
  forms: {
    privacyUrl: 'https://sterlitee-website.web.app/privacy',
    privacyLinkText: 'Privacy policy',
    locale: 'EN_US',
    defaultQuestions: ['FULL_NAME', 'PHONE', 'EMAIL', 'CITY'],
    allowedPrefill: ['FULL_NAME', 'PHONE', 'EMAIL', 'CITY'],
    waOptIn: { enabled: false, key: 'wa_opt_in', text: 'I agree to receive updates on WhatsApp.', required: false },
    thankYou: { title: 'Thank you!', body: 'Our team will call you shortly.', buttonText: 'Visit website', websiteUrl: 'https://sterlitee-website.web.app' },
  },
  campaign: {
    specialAdCategories: ['HOUSING'],
    country: ['IN'],
    location: { lat: null, lng: null, label: '' },
    radiusKm: 25,
    minRadiusKmHousing: 25,
    defaultDailyBudget: 1000,
    allowedCtas: ['SIGN_UP', 'LEARN_MORE', 'APPLY_NOW', 'GET_QUOTE', 'CONTACT_US'],
    defaultCta: 'SIGN_UP',
    advantagePlacements: true,
  },
  guardrails: { approvalAbovePct: 20, approvalAboveRupees: 2000, hardMaxDailyBudget: 10000, publishAlwaysNeedsApproval: true, allowedRoles: [] },
  alerts: { enabled: true, dailySpendCap: 3000, cplJumpPct: 50, cplBaselineDays: 7, minLeadsForCpl: 3, autoPauseOnCap: false, autoPauseOnCplJump: false, notifyRoles: ['admin'], notifyEmails: [] },
}

const LIST_MAX = 50
const MAX_RUPEES = 10_000_000
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown, fallback: string, max: number) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max).trim() : fallback)
const flag = (value: unknown, fallback: boolean) => (typeof value === 'boolean' ? value : fallback)
const clamp = (value: unknown, min: number, max: number, fallback: number) => (typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback)
const httpsUrl = (value: unknown, fallback: string) => {
  if (typeof value !== 'string') return fallback
  const url = value.trim().slice(0, 300).trim()
  try {
    return new URL(url).protocol === 'https:' ? url : fallback
  } catch {
    return fallback
  }
}
// Empty or null means "not set"; anything else out of range is clamped.
const coord = (value: unknown, limit: number): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? Math.round(Math.min(limit, Math.max(-limit, value)) * 1e6) / 1e6 : null
const list = (value: unknown, fallback: string[], pick: (item: string) => string | null) => {
  if (!Array.isArray(value)) return [...fallback]
  const cleaned = value.filter((item): item is string => typeof item === 'string').map(pick).filter((item): item is string => !!item)
  return [...new Set(cleaned)].slice(0, LIST_MAX)
}
const token = (item: string) => {
  const upper = item.trim().toUpperCase()
  return /^[A-Z0-9_]{1,40}$/.test(upper) ? upper : null
}
const country = (item: string) => {
  const upper = item.trim().toUpperCase()
  return /^[A-Z]{2}$/.test(upper) ? upper : null
}
const roleId = (item: string) => {
  const lower = item.trim().toLowerCase()
  return /^[a-z0-9_-]{1,40}$/.test(lower) ? lower : null
}
const EMAIL = /^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/
const email = (item: string) => {
  const lower = item.trim().toLowerCase()
  return lower.length <= 120 && EMAIL.test(lower) ? lower : null
}

// Anything missing or malformed falls back to the defaults.
export function sanitizeMetaManage(raw: unknown): MetaManageSettings {
  const rec = isRecord(raw) ? raw : {}
  const forms = isRecord(rec.forms) ? rec.forms : {}
  const waOptIn = isRecord(forms.waOptIn) ? forms.waOptIn : {}
  const thankYou = isRecord(forms.thankYou) ? forms.thankYou : {}
  const campaign = isRecord(rec.campaign) ? rec.campaign : {}
  const location = isRecord(campaign.location) ? campaign.location : {}
  const guardrails = isRecord(rec.guardrails) ? rec.guardrails : {}
  const alerts = isRecord(rec.alerts) ? rec.alerts : {}
  const d = DEFAULT_META_MANAGE
  const questions = list(forms.defaultQuestions, d.forms.defaultQuestions, token)
  const ctas = list(campaign.allowedCtas, d.campaign.allowedCtas, token)
  const allowedCtas = ctas.length ? ctas : [...d.campaign.allowedCtas]
  const wantedCta = typeof campaign.defaultCta === 'string' ? token(campaign.defaultCta) : null
  const countries = list(campaign.country, d.campaign.country, country)
  const key = typeof waOptIn.key === 'string' && /^[a-z0-9_]{1,40}$/.test(waOptIn.key.trim()) ? waOptIn.key.trim() : d.forms.waOptIn.key
  const lat = coord(location.lat, 90)
  const lng = coord(location.lng, 180)
  // Unknown keys (from a newer server) survive; the cleaned known fields are laid over them.
  return {
    ...rec,
    forms: {
      privacyUrl: httpsUrl(forms.privacyUrl, d.forms.privacyUrl),
      privacyLinkText: text(forms.privacyLinkText, d.forms.privacyLinkText, 70),
      locale: typeof forms.locale === 'string' && /^[A-Z]{2}_[A-Z]{2}$/.test(forms.locale.trim().toUpperCase()) ? forms.locale.trim().toUpperCase() : d.forms.locale,
      defaultQuestions: questions.length ? questions : [...d.forms.defaultQuestions],
      allowedPrefill: list(forms.allowedPrefill, d.forms.allowedPrefill, token),
      waOptIn: {
          enabled: flag(waOptIn.enabled, d.forms.waOptIn.enabled),
        key,
        text: text(waOptIn.text, d.forms.waOptIn.text, 200),
        required: flag(waOptIn.required, d.forms.waOptIn.required),
      },
      thankYou: {
          title: text(thankYou.title, d.forms.thankYou.title, 60),
        body: text(thankYou.body, d.forms.thankYou.body, 200),
        buttonText: text(thankYou.buttonText, d.forms.thankYou.buttonText, 30),
        websiteUrl: httpsUrl(thankYou.websiteUrl, d.forms.thankYou.websiteUrl),
      },
    },
    campaign: {
      specialAdCategories: list(campaign.specialAdCategories, d.campaign.specialAdCategories, token),
      country: countries.length ? countries : [...d.campaign.country],
      location: { lat, lng, label: typeof location.label === 'string' ? location.label.trim().slice(0, 80) : '' },
      radiusKm: clamp(campaign.radiusKm, 1, 80, d.campaign.radiusKm),
      minRadiusKmHousing: clamp(campaign.minRadiusKmHousing, 1, 80, d.campaign.minRadiusKmHousing),
      defaultDailyBudget: clamp(campaign.defaultDailyBudget, 0, MAX_RUPEES, d.campaign.defaultDailyBudget),
      allowedCtas,
      defaultCta: wantedCta && allowedCtas.includes(wantedCta) ? wantedCta : allowedCtas.includes(d.campaign.defaultCta) ? d.campaign.defaultCta : allowedCtas[0],
      advantagePlacements: flag(campaign.advantagePlacements, d.campaign.advantagePlacements),
    },
    guardrails: {
      ...guardrails,
      approvalAbovePct: clamp(guardrails.approvalAbovePct, 0, 1000, d.guardrails.approvalAbovePct),
      approvalAboveRupees: clamp(guardrails.approvalAboveRupees, 0, MAX_RUPEES, d.guardrails.approvalAboveRupees),
      hardMaxDailyBudget: clamp(guardrails.hardMaxDailyBudget, 0, MAX_RUPEES, d.guardrails.hardMaxDailyBudget),
      publishAlwaysNeedsApproval: flag(guardrails.publishAlwaysNeedsApproval, d.guardrails.publishAlwaysNeedsApproval),
      allowedRoles: list(guardrails.allowedRoles, d.guardrails.allowedRoles, roleId),
    },
    alerts: {
      ...alerts,
      enabled: flag(alerts.enabled, d.alerts.enabled),
      dailySpendCap: clamp(alerts.dailySpendCap, 0, MAX_RUPEES, d.alerts.dailySpendCap),
      cplJumpPct: clamp(alerts.cplJumpPct, 0, 1000, d.alerts.cplJumpPct),
      cplBaselineDays: clamp(alerts.cplBaselineDays, 1, 30, d.alerts.cplBaselineDays),
      minLeadsForCpl: clamp(alerts.minLeadsForCpl, 0, 1000, d.alerts.minLeadsForCpl),
      autoPauseOnCap: flag(alerts.autoPauseOnCap, d.alerts.autoPauseOnCap),
      autoPauseOnCplJump: flag(alerts.autoPauseOnCplJump, d.alerts.autoPauseOnCplJump),
      notifyRoles: list(alerts.notifyRoles, d.alerts.notifyRoles, roleId),
      notifyEmails: list(alerts.notifyEmails, d.alerts.notifyEmails, email),
    },
  }
}
