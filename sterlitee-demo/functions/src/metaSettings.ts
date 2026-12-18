// Pure Meta settings (no Node imports) so the browser bundle can share it.
export const GRAPH_VERSION = 'v23.0'
export const FIELD_TARGETS = ['name', 'phone', 'email', 'city', 'note'] as const
export type FieldTarget = (typeof FIELD_TARGETS)[number]

export type MetaSettings = {
  enabled: boolean
  pausedBehaviour: 'refuse' | 'keepUnassigned'
  assignees?: string[] // undefined means the same people as Google Ads
  skipAway: boolean
  defaultProject: string
  defaultStatus: string
  sourceLabel: string
  instagramSourceLabel: string
  formProjects: Record<string, string>
  fieldMap: Record<string, FieldTarget>
}

export const DEFAULT_META: MetaSettings = {
  enabled: true, pausedBehaviour: 'refuse', skipAway: true, defaultProject: 'Sterlitee Regal Park', defaultStatus: 'pre-fresh',
  sourceLabel: 'Meta Lead Ad', instagramSourceLabel: 'Instagram Lead Ad', formProjects: {}, fieldMap: {},
}

const text = (value: unknown, fallback: string, max = 80): string => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : fallback)
const MAX_ROWS = 50
const has = (record: object, key: string) => Object.prototype.hasOwnProperty.call(record, key)
export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

// Anything missing or malformed falls back to the defaults, so a damaged setting never stops leads arriving.
export function sanitizeMeta(raw: unknown): MetaSettings {
  const rec = isRecord(raw) ? raw : {}
  const assignees = Array.isArray(rec.assignees) ? rec.assignees.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map(item => item.trim()).slice(0, 100) : undefined
  const formProjects: Record<string, string> = {}
  if (isRecord(rec.formProjects)) {
    for (const [form, project] of Object.entries(rec.formProjects).slice(0, MAX_ROWS)) {
      const key = form.trim().slice(0, 40)
      if (key && typeof project === 'string' && project.trim()) formProjects[key] = project.trim().slice(0, 80)
    }
  }
  const fieldMap: Record<string, FieldTarget> = {}
  if (isRecord(rec.fieldMap)) {
    for (const [field, target] of Object.entries(rec.fieldMap).slice(0, MAX_ROWS)) {
      const key = field.trim().toLowerCase().slice(0, 80)
      if (key && FIELD_TARGETS.includes(target as FieldTarget)) fieldMap[key] = target as FieldTarget
    }
  }
  return {
    enabled: rec.enabled === undefined ? true : rec.enabled === true,
    ...(assignees ? { assignees } : {}),
    pausedBehaviour: rec.pausedBehaviour === 'keepUnassigned' ? 'keepUnassigned' : 'refuse',
    skipAway: rec.skipAway !== false,
    defaultProject: text(rec.defaultProject, DEFAULT_META.defaultProject),
    defaultStatus: text(rec.defaultStatus, DEFAULT_META.defaultStatus, 60),
    sourceLabel: text(rec.sourceLabel, DEFAULT_META.sourceLabel, 40),
    instagramSourceLabel: text(rec.instagramSourceLabel, DEFAULT_META.instagramSourceLabel, 40),
    formProjects,
    fieldMap,
  }
}

export { has as hasOwn }
