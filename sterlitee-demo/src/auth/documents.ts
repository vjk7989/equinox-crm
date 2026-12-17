import type { DocumentId } from '../config'
import { RECORD_STORES, type RecordId, type RecordsDoc } from '../data/records'
import { TEMPLATES_SPEC, type TemplatesDoc } from '../crm/templates'
import { RATES_SPEC, type RatesDoc } from '../crm/rates'
import { CRM_SETTINGS_SPEC, type CrmSettingsDoc } from '../crm/crmSettings'
import { LEAD_SETTINGS_SPEC, type LeadSettingsDoc } from '../crm/leadStatuses'
import { HR_SETTINGS_SPEC, type HrSettings } from '../hr/settings'
import { APPEARANCE_SPEC, type AppearanceDoc } from '../theme'
import { clearAccessData, isAccessDataKey, loadAccessData, sanitizeAccessData, saveAccessData, EMPTY_DATA, type AccessData } from './directory'

export type Documents = { access: AccessData; templates: TemplatesDoc; lead_settings: LeadSettingsDoc; appearance: AppearanceDoc; hr_settings: HrSettings; rates: RatesDoc; crm_settings: CrmSettingsDoc } & Record<RecordId, RecordsDoc>

export type DocumentSpec<TData> = {
  empty: TData
  fromRemote: (raw: unknown) => TData
  toRemote: (data: TData) => object
  readLocal: () => TData
  writeLocal: (data: TData) => void
  clearLocal: () => void
  isLocalKey: (key: string | null) => boolean
}

const accessSpec: DocumentSpec<AccessData> = {
  empty: EMPTY_DATA,
  fromRemote: sanitizeAccessData,
  toRemote: data => ({ version: 1, updatedAt: Date.now(), roles: data.roles, users: data.users, overrides: data.overrides, removed: data.removed }),
  readLocal: loadAccessData,
  writeLocal: saveAccessData,
  clearLocal: clearAccessData,
  isLocalKey: isAccessDataKey,
}

export const DOCUMENT_SPECS: { [K in DocumentId]: DocumentSpec<Documents[K]> } = { access: accessSpec, templates: TEMPLATES_SPEC, lead_settings: LEAD_SETTINGS_SPEC, appearance: APPEARANCE_SPEC, rates: RATES_SPEC, hr_settings: HR_SETTINGS_SPEC, crm_settings: CRM_SETTINGS_SPEC, ...RECORD_STORES }

export const blankRemote = <K extends DocumentId>(id: K): object => DOCUMENT_SPECS[id].toRemote(DOCUMENT_SPECS[id].empty)
