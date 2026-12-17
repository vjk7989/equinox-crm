import { createContext, useContext } from 'react'
import { DEFAULT_WEBSITE, sanitizeWebsite, type WebsiteSettings } from '../../functions/src/websiteLib'
import { DEFAULT_GOOGLE_ADS, sanitizeGoogleAds, type GoogleAdsSettings } from '../../functions/src/googleAdsLib'
import { freshDefaultLists, sanitizeLists, type Lists } from '../../functions/src/crm/listsLib'
import { DEFAULT_CRM_BASE_URL, DEFAULT_SCHEDULING, sanitizeScheduling, type SchedulingSettings } from '../../functions/src/crm/schedulingLib'
import { DEFAULT_PERMISSIONS, sanitizePermissions, type RolePermissions } from '../auth/roles'
import { DEFAULT_DASHBOARD, sanitizeDashboard, type DashboardSettings } from './dashboardSettings'
import { DEFAULT_FORMS, sanitizeForms, type FormSettings } from './formSettings'
import { createSpec, isRecord } from './spec'

// The one admin-editable document behind CRM Settings. Every section falls back to today's behaviour when it is missing or damaged,
// so with no document at all the CRM looks and works exactly as before.
export type SystemSettings = { crmBaseUrl: string }
export type CrmSettings = {
  lists: Lists
  scheduling: SchedulingSettings
  googleAds: GoogleAdsSettings
  website: WebsiteSettings
  permissions: RolePermissions
  forms: FormSettings
  dashboard: DashboardSettings
  system: SystemSettings
}
export type CrmSettingsDoc = CrmSettings

export const DEFAULT_CRM_SETTINGS: CrmSettings = {
  lists: freshDefaultLists(),
  scheduling: DEFAULT_SCHEDULING,
  googleAds: DEFAULT_GOOGLE_ADS,
  website: DEFAULT_WEBSITE,
  permissions: DEFAULT_PERMISSIONS,
  forms: DEFAULT_FORMS,
  dashboard: DEFAULT_DASHBOARD,
  system: { crmBaseUrl: DEFAULT_CRM_BASE_URL },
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
    permissions: sanitizePermissions(stored.permissions),
    forms: sanitizeForms(stored.forms),
    dashboard: sanitizeDashboard(stored.dashboard),
    system: { crmBaseUrl: system },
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
