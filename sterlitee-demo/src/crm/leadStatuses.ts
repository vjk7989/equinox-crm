import { acceptsId } from '../../functions/src/crm/listsLib'
import { DEAL_STAGES } from '../data'
import { createSpec, isRecord } from './spec'
import defaultsJson from './leadSettingsDefaults.json'

export const FOLLOW_UP_KINDS = ['call', 'task'] as const
export type StatusFollowUp = { kind: (typeof FOLLOW_UP_KINDS)[number]; dueInHours: number }
export const MIN_FOLLOW_UP_HOURS = 1
export const MAX_FOLLOW_UP_HOURS = 720
export type LeadStatus = { id: string; label: string; group: string; color: string; order: number; requiresRecording?: boolean; autoTemplateId?: string; isFinal?: boolean; followUp?: StatusFollowUp; dealDriven?: boolean; schedulesVisit?: boolean; needsLossReason?: boolean; reactivatable?: boolean; probability?: number; bookInMonths?: number }
export type StageRule = { requiresRecording?: boolean; autoTemplateId?: string }
export type DealStageRules = Record<string, StageRule>
export type LeadSettingsDoc = { statuses: LeadStatus[]; groups: string[]; dealStageRules: DealStageRules }
export type StatusGroup = { name: string; statuses: LeadStatus[] }

export const STATUS_COLORS = ['blue', 'purple', 'orange', 'turquoise', 'yellow', 'green', 'red', 'pink', 'gray'] as const
export const MAX_STATUS_LABEL = 40
export const DEFAULT_PROJECT_INFO_TEMPLATE_ID = 'tpl-wa-project-info'
export const SITE_VISIT_TEMPLATE_ID = 'tpl-wa-site-visit'
export const PAYMENT_REMINDER_TEMPLATE_ID = 'tpl-wa-payment-reminder'
export const UNKNOWN_STATUS_LABEL = 'Unknown status'

const MAX_STATUSES = 100
const MAX_GROUPS = 20

const defaults = defaultsJson as LeadSettingsDoc

export function sanitizeFollowUp(value: unknown): StatusFollowUp | undefined {
  if (!isRecord(value) || !FOLLOW_UP_KINDS.includes(value.kind as never)) return undefined
  const raw = value.dueInHours
  const hours = Math.round(typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN)
  if (!Number.isFinite(hours) || hours < MIN_FOLLOW_UP_HOURS || hours > MAX_FOLLOW_UP_HOURS) return undefined
  return { kind: value.kind as StatusFollowUp['kind'], dueInHours: hours }
}
// Chance (0-100 %) that a lead sitting in this status books; unset counts as 0 in the forecast.
export function sanitizeProbability(value: unknown): number | undefined {
  const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN
  return Number.isFinite(number) && number >= 0 && number <= 100 ? Math.round(number) : undefined
}
// Which forecast month the status books in: 0 this month, 1 next, 2 the one after; unset counts as next month.
export const FORECAST_MONTHS = 3
export function sanitizeBookInMonths(value: unknown): number | undefined {
  const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN
  return Number.isInteger(number) && number >= 0 && number < FORECAST_MONTHS ? number : undefined
}
// Deal-driven statuses are set by deals, never picked by hand on a lead.
export const handSelectableStatuses = (statuses: LeadStatus[]): LeadStatus[] => statuses.filter(status => !status.dealDriven)
export const DEFAULT_STATUSES: LeadStatus[] = defaults.statuses
export const DEFAULT_DEAL_STAGE_RULES: DealStageRules = defaults.dealStageRules

// Old ids/labels stored on existing records map to the current statuses.
const LEGACY_STATUS_IDS: Record<string, string> = {
  New: 'pre-fresh',
  Contacted: 'pre-callback',
  'Site Visit Scheduled': 'sm-sv-scheduled',
  'Site Visit Done': 'sm-fresh-visit-done',
  Negotiation: 'sm-negotiation',
  Booked: 'sm-sold',
  Lost: 'sm-lost',
  'pre-lost': 'pre-not-interested',
  'pre-junk': 'pre-false-enquiry',
  'pre-gmeet-fixed': 'sm-sv-scheduled',
  'pre-sv-scheduled': 'sm-sv-scheduled',
  'sm-svdnb': 'sm-fresh-visit-done',
  'sm-rvdnb': 'sm-revisit-done',
  'sm-booking-fo': 'sm-negotiation',
  'sm-booked': 'sm-sold',
}

export const DEFAULT_STATUS_ID = DEFAULT_STATUSES[0].id
export const BOOKED_STATUS_ID = 'sm-sold'
export const isBookedValue = (value: unknown) => value === 'Booked' || value === BOOKED_STATUS_ID

const EMPTY: LeadSettingsDoc = { statuses: DEFAULT_STATUSES, groups: defaults.groups, dealStageRules: DEFAULT_DEAL_STAGE_RULES }

const clip = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')

export function orderStatuses(statuses: LeadStatus[], groups: string[]): LeadStatus[] {
  const rank = (group: string) => {
    const index = groups.indexOf(group)
    return index < 0 ? groups.length : index
  }
  return [...statuses].sort((a, b) => rank(a.group) - rank(b.group) || a.order - b.order)
}

export function groupNames(doc: LeadSettingsDoc): string[] {
  const names = [...doc.groups]
  for (const status of doc.statuses) if (!names.includes(status.group)) names.push(status.group)
  return names
}

export function buildGroups(doc: LeadSettingsDoc): StatusGroup[] {
  const names = groupNames(doc)
  const ordered = orderStatuses(doc.statuses, names)
  return names.map(name => ({ name, statuses: ordered.filter(status => status.group === name) }))
}

function normalize(doc: LeadSettingsDoc): LeadSettingsDoc {
  const groups = groupNames(doc)
  const statuses: LeadStatus[] = []
  for (const group of groups) {
    orderStatuses(doc.statuses.filter(status => status.group === group), groups).forEach((status, index) => statuses.push({ ...status, order: index }))
  }
  return { statuses, groups, dealStageRules: doc.dealStageRules }
}

function cleanStageRule(raw: unknown): StageRule {
  const rule: StageRule = {}
  if (!isRecord(raw)) return rule
  if (raw.requiresRecording === true) rule.requiresRecording = true
  if (typeof raw.autoTemplateId === 'string' && raw.autoTemplateId) rule.autoTemplateId = raw.autoTemplateId.slice(0, 60)
  return rule
}

function cleanStageRules(raw: unknown): DealStageRules {
  if (!isRecord(raw)) return DEFAULT_DEAL_STAGE_RULES
  const rules: DealStageRules = {}
  // Built-in stages first, then any admin-added stage (a custom id) that has a rule.
  for (const stage of [...DEAL_STAGES, ...Object.keys(raw).filter(key => !(DEAL_STAGES as readonly string[]).includes(key) && acceptsId(DEAL_STAGES, key))]) {
    const rule = cleanStageRule(raw[stage])
    if (rule.requiresRecording || rule.autoTemplateId) rules[stage] = rule
  }
  return rules
}

function fromRemote(raw: unknown): LeadSettingsDoc {
  if (!isRecord(raw) || !Array.isArray(raw.statuses)) return EMPTY
  const seen = new Set<string>()
  const statuses: LeadStatus[] = []
  for (const item of raw.statuses) {
    if (!isRecord(item) || statuses.length >= MAX_STATUSES) continue
    const id = clip(item.id, 60)
    const label = clip(item.label, MAX_STATUS_LABEL)
    const group = clip(item.group, MAX_STATUS_LABEL)
    if (!id || !label || !group || seen.has(id)) continue
    seen.add(id)
    const status: LeadStatus = { id, label, group, color: STATUS_COLORS.includes(item.color as never) ? (item.color as string) : 'gray', order: typeof item.order === 'number' && Number.isFinite(item.order) ? item.order : statuses.length }
    if (item.requiresRecording === true) status.requiresRecording = true
    if (typeof item.autoTemplateId === 'string' && item.autoTemplateId) status.autoTemplateId = item.autoTemplateId.slice(0, 60)
    if (item.isFinal === true) status.isFinal = true
    if (item.dealDriven === true) status.dealDriven = true
    if (item.schedulesVisit === true) status.schedulesVisit = true
    if (item.needsLossReason === true) status.needsLossReason = true
    if (item.reactivatable === true) status.reactivatable = true
    const probability = sanitizeProbability(item.probability)
    if (probability !== undefined) status.probability = probability
    const bookInMonths = sanitizeBookInMonths(item.bookInMonths)
    if (bookInMonths !== undefined) status.bookInMonths = bookInMonths
    const followUp = sanitizeFollowUp(item.followUp)
    if (followUp) status.followUp = followUp
    statuses.push(status)
  }
  if (!statuses.length) return EMPTY
  const groups = Array.isArray(raw.groups) ? [...new Set(raw.groups.map(group => clip(group, MAX_STATUS_LABEL)).filter(Boolean))].slice(0, MAX_GROUPS) : []
  return normalize({ statuses, groups, dealStageRules: cleanStageRules(raw.dealStageRules) })
}

export const LEAD_SETTINGS_SPEC = createSpec<LeadSettingsDoc>({
  storageKey: 'sterlitee.leadSettings',
  empty: EMPTY,
  fromRemote,
  toRemote: doc => ({ version: 1, updatedAt: Date.now(), statuses: doc.statuses, groups: doc.groups, dealStageRules: doc.dealStageRules }),
})

export type ResolvedStatus = { id: string; status: LeadStatus | null }

export function resolveStatus(value: unknown, statuses: LeadStatus[]): ResolvedStatus {
  const raw = typeof value === 'string' ? value : ''
  const direct = statuses.find(status => status.id === raw)
  if (direct) return { id: direct.id, status: direct }
  const legacyId = LEGACY_STATUS_IDS[raw]
  const legacy = legacyId ? statuses.find(status => status.id === legacyId) : undefined
  return legacy ? { id: legacy.id, status: legacy } : { id: raw, status: null }
}

export function statusName(status: LeadStatus | null, statuses: LeadStatus[]): string {
  if (!status) return UNKNOWN_STATUS_LABEL
  const duplicated = statuses.some(other => other.id !== status.id && other.label.toLowerCase() === status.label.toLowerCase())
  return duplicated ? `${status.label} (${status.group})` : status.label
}

export function validateStatusLabel(label: string, group: string, statuses: LeadStatus[], ignoreId?: string): string {
  const name = label.trim()
  if (!name) return 'Label is required'
  if (name.length > MAX_STATUS_LABEL) return `Label must be at most ${MAX_STATUS_LABEL} characters`
  if (statuses.some(status => status.id !== ignoreId && status.group === group && status.label.toLowerCase() === name.toLowerCase())) return 'This group already has a status with that label'
  return ''
}

export function validateGroupName(name: string, groups: string[], ignore?: string): string {
  const value = name.trim()
  if (!value) return 'Group name is required'
  if (value.length > MAX_STATUS_LABEL) return `Group name must be at most ${MAX_STATUS_LABEL} characters`
  if (groups.some(group => group !== ignore && group.toLowerCase() === value.toLowerCase())) return 'A group with this name already exists'
  return ''
}

export const newStatusId = () => 'st-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)

export const addStatus = (doc: LeadSettingsDoc, label: string, group: string, id: string): LeadSettingsDoc => {
  if (doc.statuses.length >= MAX_STATUSES || validateStatusLabel(label, group, doc.statuses)) return doc
  const order = Math.max(-1, ...doc.statuses.filter(status => status.group === group).map(status => status.order)) + 1
  return normalize({ ...doc, groups: groupNames(doc).includes(group) ? doc.groups : [...doc.groups, group], statuses: [...doc.statuses.filter(item => item.id !== id), { id, label: label.trim(), group, color: 'gray', order }] })
}

export const updateStatus = (doc: LeadSettingsDoc, id: string, changes: Partial<Omit<LeadStatus, 'id'>>): LeadSettingsDoc => {
  const statuses = doc.statuses.map(status => {
    if (status.id !== id) return status
    const merged = { ...status, ...changes }
    if (!sanitizeFollowUp(merged.followUp)) delete merged.followUp
    else merged.followUp = sanitizeFollowUp(merged.followUp)
    if (!merged.dealDriven) delete merged.dealDriven
    if (!merged.schedulesVisit) delete merged.schedulesVisit
    if (!merged.requiresRecording) delete merged.requiresRecording
    if (!merged.autoTemplateId) delete merged.autoTemplateId
    if (!merged.isFinal) delete merged.isFinal
    if (!merged.needsLossReason) delete merged.needsLossReason
    if (!merged.reactivatable) delete merged.reactivatable
    const probability = sanitizeProbability(merged.probability)
    if (probability === undefined) delete merged.probability
    else merged.probability = probability
    if (sanitizeBookInMonths(merged.bookInMonths) === undefined) delete merged.bookInMonths
    return merged
  })
  return normalize({ ...doc, statuses })
}

export const moveStatus = (doc: LeadSettingsDoc, id: string, direction: -1 | 1): LeadSettingsDoc => {
  const status = doc.statuses.find(item => item.id === id)
  if (!status) return doc
  const siblings = orderStatuses(doc.statuses.filter(item => item.group === status.group), groupNames(doc))
  const index = siblings.findIndex(item => item.id === id)
  const other = siblings[index + direction]
  if (!other) return doc
  return normalize({ ...doc, statuses: doc.statuses.map(item => (item.id === id ? { ...item, order: other.order } : item.id === other.id ? { ...item, order: status.order } : item)) })
}

export const moveStatusToGroup = (doc: LeadSettingsDoc, id: string, group: string): LeadSettingsDoc => {
  const status = doc.statuses.find(item => item.id === id)
  if (!status || status.group === group || validateStatusLabel(status.label, group, doc.statuses, id)) return doc
  const order = Math.max(-1, ...doc.statuses.filter(item => item.group === group).map(item => item.order)) + 1
  return normalize({ ...doc, statuses: doc.statuses.map(item => (item.id === id ? { ...item, group, order } : item)) })
}

export const removeStatus = (doc: LeadSettingsDoc, id: string): LeadSettingsDoc => (doc.statuses.length <= 1 ? doc : normalize({ ...doc, statuses: doc.statuses.filter(status => status.id !== id) }))

export const addGroup = (doc: LeadSettingsDoc, name: string): LeadSettingsDoc => (doc.groups.length >= MAX_GROUPS || validateGroupName(name, groupNames(doc)) ? doc : { ...doc, groups: [...groupNames(doc), name.trim()] })

export const renameGroup = (doc: LeadSettingsDoc, from: string, to: string): LeadSettingsDoc => {
  if (validateGroupName(to, groupNames(doc), from)) return doc
  const name = to.trim()
  return normalize({ dealStageRules: doc.dealStageRules, groups: groupNames(doc).map(group => (group === from ? name : group)), statuses: doc.statuses.map(status => (status.group === from ? { ...status, group: name } : status)) })
}

export const removeGroup = (doc: LeadSettingsDoc, name: string): LeadSettingsDoc => (doc.statuses.some(status => status.group === name) ? doc : { ...doc, groups: groupNames(doc).filter(group => group !== name) })

export const updateStageRule = (doc: LeadSettingsDoc, stage: string, changes: StageRule): LeadSettingsDoc => {
  if (!acceptsId(DEAL_STAGES, stage)) return doc
  const rule = cleanStageRule({ ...doc.dealStageRules[stage], ...changes })
  const { [stage]: _removed, ...rest } = doc.dealStageRules
  return { ...doc, dealStageRules: rule.requiresRecording || rule.autoTemplateId ? { ...rest, [stage]: rule } : rest }
}

// A status or stage sends at most one template, so a template only claims entries that are free or already its own.
export function assignTemplateTriggers(doc: LeadSettingsDoc, templateId: string, statusIds: string[], stages: string[]): LeadSettingsDoc {
  const wantedStatuses = new Set(statusIds)
  const statuses = doc.statuses.map(status => {
    if (wantedStatuses.has(status.id) && (!status.autoTemplateId || status.autoTemplateId === templateId)) return { ...status, autoTemplateId: templateId }
    if (status.autoTemplateId === templateId && !wantedStatuses.has(status.id)) {
      const { autoTemplateId: _removed, ...rest } = status
      return rest
    }
    return status
  })
  let next: LeadSettingsDoc = { ...doc, statuses }
  const known = new Set<string>([...DEAL_STAGES, ...stages, ...Object.keys(doc.dealStageRules)])
  for (const stage of known) {
    const current = next.dealStageRules[stage]?.autoTemplateId
    if (stages.includes(stage) && (!current || current === templateId)) next = updateStageRule(next, stage, { autoTemplateId: templateId })
    else if (current === templateId && !stages.includes(stage)) next = updateStageRule(next, stage, { autoTemplateId: undefined })
  }
  return next
}

export const clearTemplateTriggers = (doc: LeadSettingsDoc, templateId: string): LeadSettingsDoc => assignTemplateTriggers(doc, templateId, [], [])
