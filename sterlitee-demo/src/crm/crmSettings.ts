import { createContext, useContext } from 'react'
import { DEFAULT_WEBSITE, sanitizeWebsite, type WebsiteSettings } from '../../functions/src/websiteLib'
import { DEFAULT_TELEPHONY, sanitizeTelephony, type Telephony } from '../../functions/src/mcubeLib'
import { DEFAULT_META, sanitizeMeta, type MetaSettings } from '../../functions/src/metaSettings'
import { DEFAULT_WHATSAPP, sanitizeWhatsApp, type WhatsAppSettings } from '../../functions/src/waSettings'
import { DEFAULT_META_MANAGE, sanitizeMetaManage, type MetaManageSettings } from '../../functions/src/metaManageDefaults'
import { DEFAULT_GOOGLE_ADS, sanitizeGoogleAds, type GoogleAdsSettings } from '../../functions/src/googleAdsLib'
import { freshDefaultLists, sanitizeLists, type Lists } from '../../functions/src/crm/listsLib'
import { freshDefaultFieldDefs, sanitizeFieldDefs, type FieldDef } from '../../functions/src/crm/customFieldsLib'
import { DEFAULT_GRE, sanitizeGre, type GreSettings } from '../../functions/src/crm/greLib'
import { DEFAULT_HISTORY, sanitizeHistory, type HistorySettings } from '../../functions/src/crm/leadTriggersLib'
import { DEFAULT_ASSIGN, sanitizeAssign, type AssignSettings } from '../../functions/src/crm/assignLib'
import { DEFAULT_ESCALATION, sanitizeEscalation, type EscalationSettings } from '../../functions/src/crm/notifyLib'
import { DEFAULT_SCORING, sanitizeScoring, type ScoringSettings } from '../../functions/src/crm/scoringLib'
import { DEFAULT_CRM_BASE_URL, DEFAULT_SCHEDULING, sanitizeScheduling, type SchedulingSettings } from '../../functions/src/crm/schedulingLib'
import { DEFAULT_APPROVALS, sanitizeApprovals, type ApprovalSettings } from '../../functions/src/crm/approvalsLib'
import { DEFAULT_INVENTORY_CONTROLS, sanitizeInventoryControls, type InventoryControls } from '../../functions/src/crm/unitControlsLib'
import { DEFAULT_VILLA_TYPES, sanitizeVillaTypes, type VillaType } from '../../functions/src/crm/villaTypesLib'
import { DEFAULT_PERMISSIONS, sanitizePermissions, type RolePermissions } from '../auth/roles'
import { DEFAULT_DASHBOARD, sanitizeDashboard, type DashboardSettings } from './dashboardSettings'
import { DEFAULT_FORMS, sanitizeForms, type FormSettings } from './formSettings'
import { createSpec, isRecord } from './spec'

// The one admin-editable document behind CRM Settings. Every section falls back to today's behaviour when it is missing or damaged,
// so with no document at all the CRM looks and works exactly as before.
export type SystemSettings = { crmBaseUrl: string }
export type ValidationSettings = { phoneLength: number; countryCode: string }
export type LeadViewId = 'my-leads' | 'new-today' | 'overdue' | 'visited-week' | 'neglected' | 'reactivation'
// days: how many quiet days make a lead neglected (only the neglected view uses it).
export type LeadViews = Record<LeadViewId, { label: string; visible: boolean; days?: number }>
export const DEFAULT_NEGLECTED_DAYS = 7
export type SupportContact = { email: string; phone: string }
export type CrmSettings = {
  lists: Lists
  scheduling: SchedulingSettings
  googleAds: GoogleAdsSettings
  website: WebsiteSettings
  meta: MetaSettings
  whatsapp: WhatsAppSettings
  metaManage: MetaManageSettings
  permissions: RolePermissions
  gre: GreSettings
  forms: FormSettings
  fields: FieldDef[]
  history: HistorySettings
  dashboard: DashboardSettings
  system: SystemSettings
  validation: ValidationSettings
  leadViews: LeadViews
  inventory: { siteMapPath: string; totalLabel: string }
  support: SupportContact
  telephony: TelephonySettings
  scoring: ScoringSettings
  escalation: EscalationSettings
  assignment: AssignSettings
  approvals: ApprovalSettings
  inventoryControls: InventoryControls
  villaTypes: VillaType[]
}
export type TelephonySettings = Telephony
export { DEFAULT_TELEPHONY, sanitizeTelephony }
export type CrmSettingsDoc = CrmSettings

export const DEFAULT_VALIDATION: ValidationSettings = { phoneLength: 10, countryCode: '91' }
export const DEFAULT_LEAD_VIEWS: LeadViews = {
  'my-leads': { label: 'My leads', visible: true },
  'new-today': { label: 'New today', visible: true },
  overdue: { label: 'Overdue', visible: true },
  'visited-week': { label: 'Visited this week', visible: true },
  neglected: { label: 'Neglected', visible: true, days: DEFAULT_NEGLECTED_DAYS },
  reactivation: { label: 'Reactivation', visible: true },
}
const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')

export function sanitizeValidation(raw: unknown): ValidationSettings {
  const stored = isRecord(raw) ? raw : {}
  const length = Number(stored.phoneLength)
  const code = typeof stored.countryCode === 'string' ? stored.countryCode.replace(/^\+/, '').trim() : ''
  return { phoneLength: Number.isInteger(length) && length >= 7 && length <= 15 ? length : DEFAULT_VALIDATION.phoneLength, countryCode: /^\d{1,4}$/.test(code) ? code : DEFAULT_VALIDATION.countryCode }
}

export function sanitizeLeadViews(raw: unknown): LeadViews {
  const stored = isRecord(raw) ? raw : {}
  return Object.fromEntries((Object.keys(DEFAULT_LEAD_VIEWS) as LeadViewId[]).map(id => {
    const item = isRecord(stored[id]) ? stored[id] : {}
    const view: LeadViews[LeadViewId] = { label: text(item.label, 40) || DEFAULT_LEAD_VIEWS[id].label, visible: typeof item.visible === 'boolean' ? item.visible : true }
    if (id === 'neglected') { const days = Math.round(Number(item.days)); view.days = Number.isFinite(days) && days >= 1 && days <= 365 ? days : DEFAULT_NEGLECTED_DAYS }
    return [id, view]
  })) as LeadViews
}

export const DEFAULT_TOTAL_LABEL = 'Total Villas'
export const sanitizeTotalLabel = (raw: unknown): string => text(raw, 40) || DEFAULT_TOTAL_LABEL

// A Storage object path: no leading slash or '..', so it can never point outside the bucket.
export const sanitizeSiteMapPath = (raw: unknown): string => {
  const path = typeof raw === 'string' ? raw.trim() : ''
  if (path.length > 200) return ''
  return /^[A-Za-z0-9_\-./]+$/.test(path) && !path.includes('..') && !path.startsWith('/') ? path : ''
}

export function sanitizeSupport(raw: unknown): SupportContact {
  const stored = isRecord(raw) ? raw : {}
  const email = text(stored.email, 100)
  const phone = text(stored.phone, 30)
  return { email: /^[^\s@:<>]+@[^\s@:<>]+\.[^\s@:<>]+$/.test(email) ? email : '', phone: /^[+\d\s()-]*$/.test(phone) ? phone : '' }
}

export const DEFAULT_CRM_SETTINGS: CrmSettings = {
  lists: freshDefaultLists(),
  scheduling: DEFAULT_SCHEDULING,
  googleAds: DEFAULT_GOOGLE_ADS,
  website: DEFAULT_WEBSITE,
  meta: DEFAULT_META,
  whatsapp: DEFAULT_WHATSAPP,
  metaManage: DEFAULT_META_MANAGE,
  permissions: DEFAULT_PERMISSIONS,
  gre: DEFAULT_GRE,
  forms: DEFAULT_FORMS,
  fields: sanitizeFieldDefs(undefined),
  history: DEFAULT_HISTORY,
  dashboard: DEFAULT_DASHBOARD,
  system: { crmBaseUrl: DEFAULT_CRM_BASE_URL },
  validation: DEFAULT_VALIDATION,
  leadViews: DEFAULT_LEAD_VIEWS,
  inventory: { siteMapPath: '', totalLabel: DEFAULT_TOTAL_LABEL },
  support: { email: '', phone: '' },
  telephony: DEFAULT_TELEPHONY,
  scoring: DEFAULT_SCORING,
  escalation: DEFAULT_ESCALATION,
  assignment: DEFAULT_ASSIGN,
  approvals: DEFAULT_APPROVALS,
  inventoryControls: DEFAULT_INVENTORY_CONTROLS,
  villaTypes: DEFAULT_VILLA_TYPES,
}

export function sanitizeCrmSettings(raw: unknown): CrmSettings {
  const stored = isRecord(raw) ? raw : {}
  const scheduling = sanitizeScheduling(stored.scheduling)
  // The server reads the link base from scheduling, the settings page edits it under System: keep the two in step.
  const system = isRecord(stored.system) && stored.system.crmBaseUrl !== undefined ? sanitizeScheduling({ crmBaseUrl: stored.system.crmBaseUrl }).crmBaseUrl : scheduling.crmBaseUrl
  return {
    lists: sanitizeLists(stored.lists),
    scheduling: { ...scheduling, crmBaseUrl: system },
    googleAds: sanitizeGoogleAds(stored.googleAds),
    website: sanitizeWebsite(stored.website),
    meta: sanitizeMeta(stored.meta),
    whatsapp: sanitizeWhatsApp(stored.whatsapp),
    metaManage: sanitizeMetaManage(stored.metaManage),
    permissions: sanitizePermissions(stored.permissions),
    gre: sanitizeGre(stored.gre),
    forms: sanitizeForms(stored.forms),
    fields: sanitizeFieldDefs(stored.fields),
    history: sanitizeHistory(stored.history),
    dashboard: sanitizeDashboard(stored.dashboard),
    system: { crmBaseUrl: system },
    validation: sanitizeValidation(stored.validation),
    leadViews: sanitizeLeadViews(stored.leadViews),
    inventory: { siteMapPath: sanitizeSiteMapPath(isRecord(stored.inventory) ? stored.inventory.siteMapPath : ''), totalLabel: sanitizeTotalLabel(isRecord(stored.inventory) ? stored.inventory.totalLabel : '') },
    support: sanitizeSupport(stored.support),
    telephony: sanitizeTelephony(stored.telephony),
    scoring: sanitizeScoring(stored.scoring),
    escalation: sanitizeEscalation(stored.escalation),
    assignment: sanitizeAssign(stored.assignment),
    approvals: sanitizeApprovals(stored.approvals),
    inventoryControls: sanitizeInventoryControls(stored.inventoryControls),
    villaTypes: [...sanitizeVillaTypes(stored.villaTypes)],
  }
}

export const CRM_SETTINGS_SPEC = createSpec<CrmSettings>({
  storageKey: 'sterlitee.crm_settings',
  empty: DEFAULT_CRM_SETTINGS,
  fromRemote: sanitizeCrmSettings,
  toRemote: settings => ({ version: 1, updatedAt: Date.now(), ...settings }),
})

export const CrmSettingsContext = createContext<CrmSettings>(DEFAULT_CRM_SETTINGS)
export const useCrmSettings = (): CrmSettings => useContext(CrmSettingsContext)
