// Pure scheduling settings shared by the calendar sync and the schedule form: no imports, so both sides can use them.
export const SCHEDULE_KINDS = ['call', 'site_visit', 'meeting', 'task'] as const
export type ScheduleKindId = (typeof SCHEDULE_KINDS)[number]

export type SchedulingKind = { label: string; defaultMinutes: number; fallbackMinutes: number; reminders: number[] }
export type SchedulingSettings = { kinds: Record<ScheduleKindId, SchedulingKind>; minMinutes: number; maxMinutes: number; crmBaseUrl: string }

// Timezone and the owner address are security/infra roots and stay in code.
export const TIME_ZONE = 'Asia/Kolkata'
export const DEFAULT_CRM_BASE_URL = 'https://regal-park-crm.web.app'

export const DEFAULT_SCHEDULING: SchedulingSettings = {
  kinds: {
    call: { label: 'Call', defaultMinutes: 15, fallbackMinutes: 30, reminders: [10] },
    site_visit: { label: 'Site visit', defaultMinutes: 60, fallbackMinutes: 60, reminders: [60, 15] },
    meeting: { label: 'Meeting', defaultMinutes: 30, fallbackMinutes: 30, reminders: [10] },
    task: { label: 'Task', defaultMinutes: 15, fallbackMinutes: 30, reminders: [10] },
  },
  minMinutes: 5,
  maxMinutes: 480,
  crmBaseUrl: DEFAULT_CRM_BASE_URL,
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const whole = (value: unknown, fallback: number, min: number, max: number): number => (typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : fallback)

// Reminders are minutes before the event; an explicit empty list means "no reminders".
function reminders(raw: unknown, fallback: number[]): number[] {
  if (!Array.isArray(raw)) return fallback
  return [...new Set(raw.filter((item): item is number => Number.isInteger(item) && item >= 0 && item <= 40320))].slice(0, 5)
}

function cleanBaseUrl(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_CRM_BASE_URL
  const trimmed = raw.trim().replace(/\/+$/, '')
  return /^https:\/\/[^\s/]+(\/[^\s]*)?$/.test(trimmed) && trimmed.length <= 120 ? trimmed : DEFAULT_CRM_BASE_URL
}

export function sanitizeScheduling(raw: unknown): SchedulingSettings {
  const source = isRecord(raw) ? raw : {}
  const given = isRecord(source.kinds) ? source.kinds : {}
  const wantedMin = whole(source.minMinutes, DEFAULT_SCHEDULING.minMinutes, 1, 240)
  const wantedMax = whole(source.maxMinutes, DEFAULT_SCHEDULING.maxMinutes, wantedMin, 1440)
  // Equal bounds would allow only one duration, so they fall back to the built-in range.
  const valid = wantedMin < wantedMax
  const minMinutes = valid ? wantedMin : DEFAULT_SCHEDULING.minMinutes
  const maxMinutes = valid ? wantedMax : DEFAULT_SCHEDULING.maxMinutes
  const clamp = (value: number) => Math.min(maxMinutes, Math.max(minMinutes, value))
  const kinds = {} as Record<ScheduleKindId, SchedulingKind>
  for (const id of SCHEDULE_KINDS) {
    const base = DEFAULT_SCHEDULING.kinds[id]
    const item = isRecord(given[id]) ? (given[id] as Record<string, unknown>) : {}
    const label = typeof item.label === 'string' ? item.label.trim().slice(0, 30) : ''
    kinds[id] = {
      label: label || base.label,
      defaultMinutes: clamp(whole(item.defaultMinutes, base.defaultMinutes, minMinutes, maxMinutes)),
      fallbackMinutes: whole(item.fallbackMinutes, base.fallbackMinutes, 1, 1440),
      reminders: reminders(item.reminders, base.reminders),
    }
  }
  return { kinds, minMinutes, maxMinutes, crmBaseUrl: cleanBaseUrl(source.crmBaseUrl) }
}
