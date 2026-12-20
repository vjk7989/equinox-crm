// Pure WhatsApp settings (no Node imports) so the browser bundle can share it.
export type WhatsAppSettings = {
  enabled: boolean
  wabaId: string
  // How automated messages treat channel-partner leads: 'allow' all, 'utility_only' skips marketing, 'block' skips everything but cp_registration.
  cpRule: 'allow' | 'utility_only' | 'block'
  appId: string // Meta App ID (digits), needed for the resumable upload behind media template headers; not a secret
  quietHours: { enabled: boolean; start: string; end: string; appliesTo: 'automated' | 'all' } // IST
  limits: { dailyRecipientCap: number; perLeadMarketingPerWeek: number; minGapSeconds: number }
  optInRequiredForMarketing: boolean
  optOutKeywords: string[]
  optInKeywords: string[]
  optOutReply: string
  inbound: { createLeadsFromUnknown: boolean; source: string; project: string; status: string }
}

export const DEFAULT_WHATSAPP: WhatsAppSettings = {
  enabled: false,
  wabaId: '',
  appId: '',
  cpRule: 'utility_only',
  quietHours: { enabled: true, start: '21:00', end: '09:00', appliesTo: 'automated' },
  limits: { dailyRecipientCap: 200, perLeadMarketingPerWeek: 2, minGapSeconds: 10 },
  optInRequiredForMarketing: true,
  optOutKeywords: ['STOP', 'UNSUBSCRIBE', 'BAND KARO'],
  optInKeywords: ['START'],
  optOutReply: 'You have been unsubscribed and will not receive further messages. Reply START to subscribe again.',
  inbound: { createLeadsFromUnknown: true, source: 'WhatsApp', project: 'Sterlitee Regal Park', status: 'pre-fresh' },
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown, fallback: string, max: number) => (typeof value === 'string' && value.trim() ? value.slice(0, max).trim() : fallback)
const flag = (value: unknown, fallback: boolean) => (typeof value === 'boolean' ? value : fallback)
const clamp = (value: unknown, min: number, max: number, fallback: number) => (typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback)
const hhmm = (value: unknown, fallback: string) => (typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value.trim()) ? value.trim() : fallback)
const keywords = (value: unknown, fallback: string[]) => {
  if (!Array.isArray(value)) return [...fallback]
  const list = value.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map(item => item.trim().toUpperCase().slice(0, 40))
  return [...new Set(list)].slice(0, 20)
}

// Anything missing or malformed falls back to the defaults.
export function sanitizeWhatsApp(raw: unknown): WhatsAppSettings {
  const rec = isRecord(raw) ? raw : {}
  const quiet = isRecord(rec.quietHours) ? rec.quietHours : {}
  const limits = isRecord(rec.limits) ? rec.limits : {}
  const inbound = isRecord(rec.inbound) ? rec.inbound : {}
  const d = DEFAULT_WHATSAPP
  const optOut = keywords(rec.optOutKeywords, d.optOutKeywords)
  // Unknown keys (from a newer server) survive; the cleaned known fields are laid over them.
  return {
    ...rec,
    enabled: flag(rec.enabled, d.enabled),
    wabaId: typeof rec.wabaId === 'string' ? rec.wabaId.replace(/\D/g, '').slice(0, 30) : '',
    cpRule: rec.cpRule === 'allow' || rec.cpRule === 'block' ? rec.cpRule : 'utility_only',
    appId: typeof rec.appId === 'string' ? rec.appId.replace(/\D/g, '').slice(0, 30) : '',
    quietHours: {
      ...quiet,
      enabled: flag(quiet.enabled, d.quietHours.enabled),
      start: hhmm(quiet.start, d.quietHours.start),
      end: hhmm(quiet.end, d.quietHours.end),
      appliesTo: quiet.appliesTo === 'all' ? 'all' : 'automated',
    },
    limits: {
      ...limits,
      dailyRecipientCap: clamp(limits.dailyRecipientCap, 0, 100000, d.limits.dailyRecipientCap),
      perLeadMarketingPerWeek: clamp(limits.perLeadMarketingPerWeek, 0, 14, d.limits.perLeadMarketingPerWeek),
      minGapSeconds: clamp(limits.minGapSeconds, 6, 3600, d.limits.minGapSeconds),
    },
    optInRequiredForMarketing: flag(rec.optInRequiredForMarketing, d.optInRequiredForMarketing),
    optOutKeywords: optOut.length ? optOut : [...d.optOutKeywords],
    optInKeywords: keywords(rec.optInKeywords, d.optInKeywords),
    optOutReply: text(rec.optOutReply, d.optOutReply, 300),
    inbound: {
      ...inbound,
      createLeadsFromUnknown: flag(inbound.createLeadsFromUnknown, d.inbound.createLeadsFromUnknown),
      source: text(inbound.source, d.inbound.source, 40),
      project: text(inbound.project, d.inbound.project, 80),
      status: text(inbound.status, d.inbound.status, 60),
    },
  }
}
