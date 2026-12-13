import { DEAL_STAGES } from '../data'
import { createSpec, isRecord } from './spec'

export type LeadStatus = { id: string; label: string; group: string; color: string; order: number; requiresRecording?: boolean; autoTemplateId?: string; isFinal?: boolean }
export type StageRule = { requiresRecording?: boolean; autoTemplateId?: string }
export type DealStageRules = Record<string, StageRule>
export type LeadSettingsDoc = { statuses: LeadStatus[]; groups: string[]; dealStageRules: DealStageRules }
export type StatusGroup = { name: string; statuses: LeadStatus[] }

export const STATUS_COLORS = ['blue', 'purple', 'orange', 'turquoise', 'yellow', 'green', 'red', 'pink', 'gray'] as const
export const MAX_STATUS_LABEL = 40
export const DEFAULT_PROJECT_INFO_TEMPLATE_ID = 'tpl-wa-project-info'
export const SITE_VISIT_TEMPLATE_ID = 'tpl-wa-site-visit'
export const PAYMENT_REMINDER_TEMPLATE_ID = 'tpl-wa-payment-reminder'
export const PRE_SALES = 'Pre-sales'
export const SALES_MANAGER = 'Sales manager LJ'
export const UNKNOWN_STATUS_LABEL = 'Unknown status'

const MAX_STATUSES = 100
const MAX_GROUPS = 20

const make = (id: string, label: string, group: string, color: string, order: number, extra: Partial<LeadStatus> = {}): LeadStatus => ({ id, label, group, color, order, ...extra })

export const DEFAULT_STATUSES: LeadStatus[] = [
  make('pre-fresh', 'Fresh', PRE_SALES, 'blue', 0),
  make('pre-rnr', 'RNR', PRE_SALES, 'orange', 1),
  make('pre-lost', 'Lost', PRE_SALES, 'red', 2, { isFinal: true }),
  make('pre-junk', 'Junk', PRE_SALES, 'gray', 3, { isFinal: true }),
  make('pre-callback', 'Callback', PRE_SALES, 'purple', 4),
  make('pre-interested', 'Interested', PRE_SALES, 'green', 5, { requiresRecording: true, autoTemplateId: DEFAULT_PROJECT_INFO_TEMPLATE_ID }),
  make('pre-gmeet-fixed', 'Gmeet fixed', PRE_SALES, 'turquoise', 6),
  make('pre-sv-scheduled', 'SV Scheduled', PRE_SALES, 'yellow', 7),
  make('sm-sv-scheduled', 'SV scheduled', SALES_MANAGER, 'yellow', 0),
  make('sm-gmeet-scheduled', 'GMeet Scheduled', SALES_MANAGER, 'turquoise', 1),
  make('sm-gmeet-done', 'Gmeet done', SALES_MANAGER, 'blue', 2),
  make('sm-obm-scheduled', 'OBM Scheduled', SALES_MANAGER, 'orange', 3),
  make('sm-obm-done', 'OBM done', SALES_MANAGER, 'purple', 4),
  make('sm-svdnb', 'SVDNB', SALES_MANAGER, 'pink', 5),
  make('sm-booking-fo', 'Booking FO', SALES_MANAGER, 'orange', 6),
  make('sm-revisit-scheduled', 'Revisit scheduled', SALES_MANAGER, 'turquoise', 7),
  make('sm-rvdnb', 'RVDNB', SALES_MANAGER, 'pink', 8),
  make('sm-booked', 'Booked', SALES_MANAGER, 'green', 9, { isFinal: true }),
  make('sm-lost', 'Lost', SALES_MANAGER, 'red', 10, { isFinal: true }),
]

export const DEFAULT_DEAL_STAGE_RULES: DealStageRules = {
  'Site Visit': { autoTemplateId: SITE_VISIT_TEMPLATE_ID },
  Negotiation: { requiresRecording: true },
  'Token Paid': { autoTemplateId: PAYMENT_REMINDER_TEMPLATE_ID },
}

const LEGACY_STATUS_IDS: Record<string, string> = {
  New: 'pre-fresh',
  Contacted: 'pre-callback',
  'Site Visit Scheduled': 'pre-sv-scheduled',
  'Site Visit Done': 'sm-svdnb',
  Negotiation: 'sm-booking-fo',
  Booked: 'sm-booked',
  Lost: 'pre-lost',
}

export const DEFAULT_STATUS_ID = DEFAULT_STATUSES[0].id
export const BOOKED_STATUS_ID = 'sm-booked'
export const isBookedValue = (value: unknown) => value === 'Booked' || value === BOOKED_STATUS_ID

const EMPTY: LeadSettingsDoc = { statuses: DEFAULT_STATUSES, groups: [PRE_SALES, SALES_MANAGER], dealStageRules: DEFAULT_DEAL_STAGE_RULES }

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
  for (const stage of DEAL_STAGES) {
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
    if (!merged.requiresRecording) delete merged.requiresRecording
    if (!merged.autoTemplateId) delete merged.autoTemplateId
    if (!merged.isFinal) delete merged.isFinal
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
  if (!(DEAL_STAGES as readonly string[]).includes(stage)) return doc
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
  for (const stage of DEAL_STAGES) {
    const current = next.dealStageRules[stage]?.autoTemplateId
    if (stages.includes(stage) && (!current || current === templateId)) next = updateStageRule(next, stage, { autoTemplateId: templateId })
    else if (current === templateId && !stages.includes(stage)) next = updateStageRule(next, stage, { autoTemplateId: undefined })
  }
  return next
}

export const clearTemplateTriggers = (doc: LeadSettingsDoc, templateId: string): LeadSettingsDoc => assignTemplateTriggers(doc, templateId, [], [])
