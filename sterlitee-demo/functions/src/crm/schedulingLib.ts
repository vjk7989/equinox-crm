// Pure scheduling settings shared by the calendar sync and the schedule form: no imports, so both sides can use them.
export const SCHEDULE_KINDS = ['call', 'site_visit', 'meeting', 'task'] as const
export type ScheduleKindId = (typeof SCHEDULE_KINDS)[number]

export type SchedulingKind = { label: string; defaultMinutes: number; fallbackMinutes: number; reminders: number[] }
// Generated follow-up tasks land inside this window (IST hours), spread over slots so a bulk change does not stack one time.
export type FollowUpWindow = { startHour: number; endHour: number; slotMinutes: number }
export type SchedulingSettings = { kinds: Record<ScheduleKindId, SchedulingKind>; minMinutes: number; maxMinutes: number; crmBaseUrl: string; followUpWindow: FollowUpWindow }

// Timezone and the owner address are security/infra roots and stay in code.
export const TIME_ZONE = 'Asia/Kolkata'
export const DEFAULT_CRM_BASE_URL = 'https://regal-park-crm.web.app'

export const DEFAULT_FOLLOW_UP_WINDOW: FollowUpWindow = { startHour: 10, endHour: 18, slotMinutes: 20 }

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
  followUpWindow: DEFAULT_FOLLOW_UP_WINDOW,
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

// A bad or partial window falls back to the defaults as a whole, so the window is never half-valid.
export function sanitizeFollowUpWindow(raw: unknown): FollowUpWindow {
  const item = isRecord(raw) ? raw : {}
  const startHour = whole(item.startHour, -1, 0, 23)
  const endHour = whole(item.endHour, -1, 1, 24)
  const slotMinutes = whole(item.slotMinutes, -1, 5, 240)
  return startHour >= 0 && endHour > startHour && slotMinutes > 0 && slotMinutes <= (endHour - startHour) * 60 ? { startHour, endHour, slotMinutes } : DEFAULT_FOLLOW_UP_WINDOW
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
  return { kinds, minMinutes, maxMinutes, crmBaseUrl: cleanBaseUrl(source.crmBaseUrl), followUpWindow: sanitizeFollowUpWindow(source.followUpWindow) }
}
