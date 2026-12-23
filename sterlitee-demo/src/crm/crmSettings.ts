import { createContext, useContext } from 'react'
import { DEFAULT_MARKETING, sanitizeMarketing, type MarketingSettings } from '../../functions/src/marketing/mktLib'
import { DEFAULT_PARTNERS, partnerSettings, type PartnerSettings } from '../../functions/src/partners/partnerSettingsLib'
import { DEFAULT_SECURITY, securitySettings, type SecuritySettings } from '../../functions/src/security/securitySettingsLib'
import { DEFAULT_WEBSITE, sanitizeWebsite, type WebsiteSettings } from '../../functions/src/websiteLib'
import { DEFAULT_TELEPHONY, sanitizeTelephony, type Telephony } from '../../functions/src/mcubeLib'
import { DEFAULT_META, sanitizeMeta, type MetaSettings } from '../../functions/src/metaSettings'
import { DEFAULT_WHATSAPP, sanitizeWhatsApp, type WhatsAppSettings } from '../../functions/src/waSettings'
import { DEFAULT_MAIL, sanitizeMail, type MailSettings } from '../../functions/src/mailSettings'
import { DEFAULT_WA_BOT, sanitizeBot, type WaBotSettings } from '../../functions/src/waBotLib'
import { DEFAULT_META_MANAGE, sanitizeMetaManage, type MetaManageSettings } from '../../functions/src/metaManageDefaults'
import { DEFAULT_GOOGLE_ADS, sanitizeGoogleAds, type GoogleAdsSettings } from '../../functions/src/googleAdsLib'
import { DEFAULT_FINANCE, sanitizeFinance, type FinanceSettings } from '../../functions/src/crm/financeSettingsLib'
import { DEFAULT_TASK_SETTINGS, sanitizeTaskSettings, type TaskSettings } from '../../functions/src/tasks/taskSettingsLib'
import { sanitizeCommission, type CommissionSettings } from '../../functions/src/crm/commissionLib'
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
import { DEFAULT_ENTITY, sanitizeEntities, sanitizeProjectMeta, type Entity, type ProjectMeta } from '../../functions/src/crm/entityLib'
import { DEFAULT_BOOKINGS, sanitizeBookings, type BookingSettings } from '../../functions/src/crm/bookingSettingsLib'
import { DEFAULT_PERMISSIONS, sanitizePermissions, type RolePermissions } from '../auth/roles'
import { runningRelease } from '../release'
import { DEFAULT_DASHBOARD, sanitizeDashboard, type DashboardSettings } from './dashboardSettings'
import { DEFAULT_FORMS, sanitizeForms, type FormSettings } from './formSettings'
import { createSpec, isRecord } from './spec'

// The one admin-editable document behind CRM Settings. Every section falls back to today's behaviour when it is missing or damaged,
// so with no document at all the CRM looks and works exactly as before.
export type SystemSettings = { crmBaseUrl: string }
export type ValidationSettings = { phoneLength: number; countryCode: string }
export type LeadViewId = 'my-leads' | 'new-today' | 'overdue' | 'visited-week' | 'neglected' | 'reactivation' | 'data-issues' | 'gre-desk'
// days: how many quiet days make a lead neglected (only the neglected view uses it).
export type LeadViews = Record<LeadViewId, { label: string; visible: boolean; days?: number }>
export const DEFAULT_NEGLECTED_DAYS = 7
export type SupportContact = { email: string; phone: string }
export type CrmSettings = {
  security: SecuritySettings
  partners: PartnerSettings
  marketing: MarketingSettings
  lists: Lists
  entities: Entity[]
  projectMeta: Record<string, ProjectMeta>
  bookings: BookingSettings
  scheduling: SchedulingSettings
  googleAds: GoogleAdsSettings
  website: WebsiteSettings
  meta: MetaSettings
  whatsapp: WhatsAppSettings
  waBot: WaBotSettings
  mail: MailSettings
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
  callOutcomes: QuickItem[]
  followUpShortcuts: FollowUpShortcut[]
  finance: FinanceSettings
  commission: CommissionSettings
  tasks: TaskSettings
}
// Small admin-editable pick lists (call outcomes, follow-up shortcuts). An item is hidden by unticking active, never lost.
export type QuickItem = { id: string; label: string; active: boolean }
// days after today at time (HH:MM, 24h): { days: 0, time: '18:00' } is "Today evening".
export type FollowUpShortcut = QuickItem & { days: number; time: string }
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
  'data-issues': { label: 'Data issues', visible: true },
  'gre-desk': { label: 'Walk-in (GRE)', visible: true },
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

const MAX_QUICK_ITEMS = 30
const item = (id: string, label: string): QuickItem => ({ id, label, active: true })
export const DEFAULT_CALL_OUTCOMES: QuickItem[] = [item('connected', 'Connected'), item('no_answer', 'No answer'), item('busy', 'Busy'), item('wrong_number', 'Wrong number')]
export const DEFAULT_FOLLOW_UP_SHORTCUTS: FollowUpShortcut[] = [
  { ...item('today_evening', 'Today evening'), days: 0, time: '18:00' },
  { ...item('tomorrow', 'Tomorrow'), days: 1, time: '10:00' },
  { ...item('in_3_days', 'In 3 days'), days: 3, time: '10:00' },
  { ...item('next_week', 'Next week'), days: 7, time: '10:00' },
]

// Stored entries with a usable id and name are kept in the admin's order (repeat ids dropped). Nothing usable, or nothing active, falls back to the defaults.
function sanitizeQuick<T extends QuickItem>(raw: unknown, defaults: T[], extra: (entry: Record<string, unknown>, base: T | undefined) => Omit<T, keyof QuickItem> | null): T[] {
  if (!Array.isArray(raw)) return defaults.map(entry => ({ ...entry }))
  const seen = new Set<string>()
  const result: T[] = []
  for (const entry of raw) {
    if (!isRecord(entry) || result.length >= MAX_QUICK_ITEMS) continue
    const id = text(entry.id, 40)
    const label = text(entry.label, 40)
    const more = extra(entry, defaults.find(base => base.id === id))
    if (!/^[a-z0-9_-]+$/i.test(id) || !label || seen.has(id) || !more) continue
    seen.add(id)
    result.push({ id, label, active: entry.active !== false, ...more } as T)
  }
  return result.some(entry => entry.active) ? result : defaults.map(entry => ({ ...entry }))
}
export const sanitizeQuickItems = (raw: unknown, defaults: QuickItem[]): QuickItem[] => sanitizeQuick(raw, defaults, () => ({}))
export const sanitizeFollowUpShortcuts = (raw: unknown): FollowUpShortcut[] => sanitizeQuick(raw, DEFAULT_FOLLOW_UP_SHORTCUTS, (entry, base) => {
  const days = Number(entry.days ?? base?.days)
  const time = typeof entry.time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(entry.time) ? entry.time : base?.time ?? '10:00'
  return Number.isInteger(days) && days >= 0 && days <= 365 ? { days, time } : null
})

export const DEFAULT_CRM_SETTINGS: CrmSettings = {
  lists: freshDefaultLists(),
  entities: [{ ...DEFAULT_ENTITY, numbering: {} }],
  projectMeta: {},
  bookings: structuredClone(DEFAULT_BOOKINGS),
  scheduling: DEFAULT_SCHEDULING,
  googleAds: DEFAULT_GOOGLE_ADS,
  website: DEFAULT_WEBSITE,
  meta: DEFAULT_META,
  whatsapp: DEFAULT_WHATSAPP,
  waBot: DEFAULT_WA_BOT,
  mail: DEFAULT_MAIL,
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
  callOutcomes: DEFAULT_CALL_OUTCOMES,
  followUpShortcuts: DEFAULT_FOLLOW_UP_SHORTCUTS,
  finance: DEFAULT_FINANCE,
  commission: sanitizeCommission(undefined),
  tasks: DEFAULT_TASK_SETTINGS,
  security: DEFAULT_SECURITY,
  partners: DEFAULT_PARTNERS,
  marketing: DEFAULT_MARKETING,
}

// Every CSV export that asks exportPermit passes one of these ids. adminOnly screens have no roles to choose.
export const EXPORT_DATASETS = [
  { id: 'leads', label: 'Leads', adminOnly: false },
  { id: 'call-logs', label: 'Call logs', adminOnly: false },
  { id: 'inventory-reports', label: 'Inventory reports', adminOnly: false },
  { id: 'meta-ads', label: 'Meta ads', adminOnly: false },
  { id: 'deals', label: 'Deals', adminOnly: true },
  { id: 'payments', label: 'Payments', adminOnly: true },
  { id: 'gre-register', label: 'GRE register', adminOnly: true },
] as const
export type ExportDatasetId = (typeof EXPORT_DATASETS)[number]['id']
// The parts of a scheduled report. The server mails them, so no screen downloads these; roles are chosen as for the exports.
export const REPORT_DATASETS = [
  { id: 'report-sales', label: 'Scheduled sales report', adminOnly: false },
  { id: 'report-collections', label: 'Scheduled collections report', adminOnly: false },
  { id: 'report-marketing', label: 'Scheduled marketing report', adminOnly: false },
  { id: 'report-people', label: 'Scheduled people report', adminOnly: false },
  { id: 'report-exceptions', label: 'Scheduled exceptions report', adminOnly: false },
] as const

// sanitizeCommission rejects bad rules; a stored bad value must not break loading, so it falls back to the default.
function loadCommission(raw: unknown): CommissionSettings {
  try { return sanitizeCommission(raw) } catch { return sanitizeCommission(undefined) }
}

export function sanitizeCrmSettings(raw: unknown): CrmSettings {
  // Saving replaces the whole document, so keys unknown here are carried through. version and updatedAt are written anew.
  const { version: _version, updatedAt: _updatedAt, ...stored }: Record<string, unknown> = isRecord(raw) ? raw : {}
  const scheduling = sanitizeScheduling(stored.scheduling)
  // The server reads the link base from scheduling, the settings page edits it under System: keep the two in step.
  const system = isRecord(stored.system) && stored.system.crmBaseUrl !== undefined ? sanitizeScheduling({ crmBaseUrl: stored.system.crmBaseUrl }).crmBaseUrl : scheduling.crmBaseUrl
  const entities = sanitizeEntities(stored.entities)
  return {
    ...stored,
    lists: sanitizeLists(stored.lists),
    entities,
    projectMeta: sanitizeProjectMeta(stored.projectMeta, entities),
    bookings: sanitizeBookings(stored.bookings),
    scheduling: { ...scheduling, crmBaseUrl: system },
    googleAds: sanitizeGoogleAds(stored.googleAds),
    website: sanitizeWebsite(stored.website),
    meta: sanitizeMeta(stored.meta),
    whatsapp: sanitizeWhatsApp(stored.whatsapp),
    waBot: sanitizeBot(stored.waBot),
    mail: sanitizeMail(stored.mail),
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
    callOutcomes: sanitizeQuickItems(stored.callOutcomes, DEFAULT_CALL_OUTCOMES),
    followUpShortcuts: sanitizeFollowUpShortcuts(stored.followUpShortcuts),
    finance: sanitizeFinance(stored.finance),
    commission: loadCommission(stored.commission),
    tasks: { ...(isRecord(stored.tasks) ? stored.tasks : {}), ...sanitizeTaskSettings(stored.tasks) },
    security: securitySettings(stored.security),
    partners: partnerSettings(stored.partners),
    marketing: sanitizeMarketing(stored.marketing),
  }
}

const COPY_KEY = 'sterlitee.crm_settings'
// The local copy is kept per release, because an older tab writes it without the fields it does not know.
// The copy without a release id stays: a tab from before this would fall back to default settings, and could save them.
const copyKey = () => {
  const release = runningRelease()
  if (!release) return COPY_KEY
  const key = `${COPY_KEY}.${release}`
  try {
    Object.keys(localStorage).filter(other => other !== key && other.startsWith(`${COPY_KEY}.`)).forEach(other => localStorage.removeItem(other))
  } catch {
    // No storage, so there is nothing to clear.
  }
  return key
}

export const CRM_SETTINGS_SPEC = createSpec<CrmSettings>({
  storageKey: copyKey(),
  empty: DEFAULT_CRM_SETTINGS,
  fromRemote: sanitizeCrmSettings,
  toRemote: settings => ({ version: 1, updatedAt: Date.now(), ...settings }),
})

export const CrmSettingsContext = createContext<CrmSettings>(DEFAULT_CRM_SETTINGS)
export const useCrmSettings = (): CrmSettings => useContext(CrmSettingsContext)
