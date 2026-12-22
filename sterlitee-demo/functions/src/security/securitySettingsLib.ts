// The `security` key of crm_settings. Pure; the client mirrors it. Anything missing or invalid falls back to the default.
export type SecuritySettings = {
  idleMinutes: number
  maxHours: number
  deskTimeout: boolean
  // dataset id -> role ids; a dataset with no entry is open to every role. Admin is always allowed.
  exportRoles: Record<string, string[]>
  exportPerHour: number
  exportAlertRows: number
  maskedRoles: string[]
  teamOnlyRoles: string[]
  settingsRoles: { templates: string[]; leadStatuses: string[] }
}

export const DEFAULT_SECURITY: SecuritySettings = {
  idleMinutes: 30,
  maxHours: 12,
  deskTimeout: false,
  exportRoles: {},
  exportPerHour: 20,
  exportAlertRows: 500,
  maskedRoles: [],
  teamOnlyRoles: [],
  settingsRoles: { templates: ['manager'], leadStatuses: [] },
}

const ID = /^[\w-]{1,40}$/

const record = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {})
const whole = (value: unknown, min: number, max: number, fallback: number) => (typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : fallback)
const ids = (value: unknown, fallback: string[]): string[] => (Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === 'string' && ID.test(id)))] : [...fallback])

export function securitySettings(raw: unknown): SecuritySettings {
  const stored = record(raw)
  const pages = record(stored.settingsRoles)
  const d = DEFAULT_SECURITY
  return {
    idleMinutes: whole(stored.idleMinutes, 1, 1440, d.idleMinutes),
    maxHours: whole(stored.maxHours, 1, 168, d.maxHours),
    deskTimeout: typeof stored.deskTimeout === 'boolean' ? stored.deskTimeout : d.deskTimeout,
    exportRoles: Object.fromEntries(Object.entries(record(stored.exportRoles)).filter(([dataset, roles]) => ID.test(dataset) && Array.isArray(roles)).map(([dataset, roles]) => [dataset, ids(roles, [])])),
    exportPerHour: whole(stored.exportPerHour, 0, 1000, d.exportPerHour),
    exportAlertRows: whole(stored.exportAlertRows, 0, 1_000_000, d.exportAlertRows),
    maskedRoles: ids(stored.maskedRoles, d.maskedRoles),
    teamOnlyRoles: ids(stored.teamOnlyRoles, d.teamOnlyRoles),
    settingsRoles: { templates: ids(pages.templates, d.settingsRoles.templates), leadStatuses: ids(pages.leadStatuses, d.settingsRoles.leadStatuses) },
  }
}
