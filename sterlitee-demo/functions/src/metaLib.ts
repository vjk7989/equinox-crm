import { createHmac } from 'node:crypto'
import { normalisePhone } from './googleAdsLib'
import { sameKey } from './leadIntake'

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
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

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

// Removes the token in every form it can appear in an error message or URL.
export const scrubToken = (message: string, token: string): string => {
  let out = message
  for (const form of [token, encodeURIComponent(token)]) if (form) out = out.split(form).join('***')
  return out.replace(/access_token=[^&\s"]+/g, 'access_token=***')
}

export type Leadgen = { leadgenId: string; formId: string; pageId: string; adId: string }

const str = (value: unknown): string => (typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '')

// Only leadgen changes on page entries matter; anything else in a delivery is ignored.
export function parseLeadgens(body: unknown): Leadgen[] {
  if (!isRecord(body) || body.object !== 'page' || !Array.isArray(body.entry)) return []
  const out: Leadgen[] = []
  for (const entry of body.entry) {
    if (!isRecord(entry) || !Array.isArray(entry.changes)) continue
    for (const change of entry.changes) {
      if (!isRecord(change) || change.field !== 'leadgen' || !isRecord(change.value)) continue
      const leadgenId = str(change.value.leadgen_id)
      if (leadgenId) out.push({ leadgenId, formId: str(change.value.form_id), pageId: str(change.value.page_id) || str(entry.id), adId: str(change.value.ad_id) })
    }
  }
  return out
}

export function verifySignature(rawBody: Buffer | undefined, header: string | undefined, appSecret: string): boolean {
  if (!rawBody || !header || !appSecret) return false
  return sameKey(header, 'sha256=' + createHmac('sha256', appSecret).update(rawBody).digest('hex'))
}

export type MetaLead = {
  id: string
  created_time?: string
  form_id?: string
  ad_id?: string
  ad_name?: string
  campaign_name?: string
  platform?: string
  field_data?: { name?: string; values?: string[] }[]
}

const BUILT_IN: Record<string, FieldTarget | 'firstName' | 'lastName'> = { full_name: 'name', first_name: 'firstName', last_name: 'lastName', phone_number: 'phone', email: 'email', city: 'city' }

export function mapFieldData(fieldData: MetaLead['field_data'], fieldMap: Record<string, FieldTarget>, phoneLength = 10) {
  const got = { name: '', firstName: '', lastName: '', phone: '', email: '', city: '' }
  const notes: { q: string; a: string }[] = []
  for (const field of Array.isArray(fieldData) ? fieldData : []) {
    const key = str(field?.name).toLowerCase()
    const value = (Array.isArray(field?.values) ? field.values : []).map(str).filter(Boolean).join(', ')
    if (!key || !value) continue
    const target = has(fieldMap, key) ? fieldMap[key] : has(BUILT_IN, key) ? BUILT_IN[key] : 'note'
    if (target === 'note') notes.push({ q: str(field.name).replace(/_/g, ' '), a: value })
    else if (!got[target]) got[target] = value
  }
  const digits = normalisePhone(got.phone, '91', phoneLength)
  // Same bounds as the website path; a bad number still makes a lead, with the original kept for correction.
  const phone = digits.length >= 8 && digits.length <= 15 ? digits : ''
  const flags: string[] = []
  if (got.phone && !phone) flags.push(`Phone needs correction (was ${got.phone})`)
  const email = got.email.toLowerCase()
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  if (email && !emailOk) flags.push(`Email given: ${got.email}`)
  const name = got.name || [got.firstName, got.lastName].filter(Boolean).join(' ') || (phone ? `Meta lead ${phone.slice(-4)}` : 'Meta lead')
  return { name, phone, email: emailOk ? email : '', city: got.city, notes, flags }
}
