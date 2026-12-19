import * as D from '../data'
import { validEmail, validPhone } from '../data/util'
import { useCrm, type CrmValue } from './context'
import { resolveStatus } from './leadStatuses'
import { dealContext, leadContext, type TemplateContext } from './templates'

type Row = Record<string, any>

// Phones are digits only, with the length the admin set; anything else is dropped as it is typed.
export const digitsOnly = (value: string, length: number) => value.replace(/\D/g, '').slice(0, length)
export const phoneProblem = (value: string, length: number) => (value && !(/^\d+$/.test(value) && value.length === length) ? `Phone must be ${length} digits` : '')
// +91 and 0 prefixes and spaces must not hide a duplicate, so numbers are compared by their last 10 digits.
const phoneKey = (value: unknown) => String(value ?? '').replace(/\D/g, '').slice(-10)
export const findDuplicatePhone = (phone: string, leads: Row[], selfId?: string): Row | undefined => (phoneKey(phone) ? leads.find(lead => lead.id !== selfId && phoneKey(lead.phone) === phoneKey(phone)) : undefined)
// 'undefined' and 'null' are leftovers from old records; they read as empty.
export const isBlank = (value: unknown) => value == null || value === '' || value === 'undefined' || value === 'null'

export type RecordModule = 'leads' | 'deals'

export type DetailField =
  | { kind: 'text'; key: string; label: string; maxLength?: number; required?: boolean; validate?: (value: string) => string }
  | { kind: 'number'; key: string; label: string }
  | { kind: 'date'; key: string; label: string }
  | { kind: 'select'; key: string; label: string; options: readonly string[] }
  | { kind: 'readonly'; key: string; label: string }
  | { kind: 'status' }
  | { kind: 'assignee' }

export type RecordConfig = {
  module: RecordModule
  singular: string
  plural: string
  titleKey: string
  statusKey: string
  statusLabel: string
  subtitle: (record: Row) => string
  templateContext: (record: Row, visits: Row[], rangeLabels?: Record<string, string>) => TemplateContext
  recordingLabel: (record: Row, crm: Pick<CrmValue, 'statuses' | 'dealStageRules'>) => string | null
  details: DetailField[]
}

const optionalPhone = (value: string) => (value && !validPhone(value) ? 'Enter a valid phone number (8 to 16 digits)' : '')
const optionalEmail = (value: string) => (value && !validEmail(value) ? 'Enter a valid email address' : '')

// Follow-up and revisit dates run from today to one year ahead; stored legacy dates stay shown until edited.
// "Today" is the Indian date whatever the device clock says; 29 Feb plus a year clamps to 28 Feb.
const isoDay = (date: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(date)
export const dateWindow = (now = new Date()) => {
  const min = isoDay(now)
  const [year, month, day] = min.split('-').map(Number)
  const lastDay = new Date(Date.UTC(year + 1, month, 0)).getUTCDate()
  return { min, max: `${year + 1}-${String(month).padStart(2, '0')}-${String(Math.min(day, lastDay)).padStart(2, '0')}` }
}
export const dateWindowProblem = (value: string, now = new Date()) => {
  const { min, max } = dateWindow(now)
  return value && (value < min || value > max) ? 'Date must be from today to one year ahead' : ''
}
export const findDuplicateEmail = (email: string, leads: Row[], selfId?: string): Row | undefined => {
  const key = isBlank(String(email).trim()) ? '' : email.trim().toLowerCase()
  return key ? leads.find(lead => lead.id !== selfId && !isBlank(String(lead.email ?? '').trim()) && String(lead.email).trim().toLowerCase() === key) : undefined
}
// A lead keeps at least one way to be reached: clearing the last of phone and email is refused.
export const lastContactProblem = (record: Row, key: 'phone' | 'email', next: string) => {
  const other = key === 'phone' ? record.email : record.phone
  return next.trim() === '' && isBlank(String(other ?? '').trim()) ? 'Keep a phone or an email' : ''
}

// Written by the server only (firestore.rules locks them); shown read-only, hidden while empty.
export const ORIGINAL_SOURCE_FIELDS: DetailField[] = [
  { kind: 'readonly', key: 'firstSource', label: 'Original source' },
  { kind: 'readonly', key: 'firstSourceAt', label: 'Original source date' },
  { kind: 'readonly', key: 'medium', label: 'Original medium' },
  { kind: 'readonly', key: 'campaign', label: 'Original campaign' },
  { kind: 'readonly', key: 'adName', label: 'Original ad / content' },
  { kind: 'readonly', key: 'term', label: 'Original keyword' },
  { kind: 'readonly', key: 'landingPage', label: 'Landing page' },
  { kind: 'readonly', key: 'referrer', label: 'Referrer' },
]

export const LEAD_CONFIG: RecordConfig = {
  module: 'leads',
  singular: 'Lead',
  plural: 'Leads',
  titleKey: 'name',
  statusKey: 'status',
  statusLabel: 'Status',
  subtitle: record => `Lead · ${record.id}`,
  templateContext: leadContext,
  recordingLabel: (record, crm) => {
    const { status } = resolveStatus(record.status, crm.statuses)
    return status?.requiresRecording ? status.label : null
  },
  details: [
    { kind: 'text', key: 'name', label: 'Name', maxLength: 120, required: true },
    { kind: 'text', key: 'phone', label: 'Phone' },
    { kind: 'text', key: 'email', label: 'Email', validate: optionalEmail },
    { kind: 'select', key: 'budgetRange', label: 'Budget', options: [] },
    { kind: 'readonly', key: 'budget', label: 'Budget (earlier entry)' },
    { kind: 'select', key: 'config', label: 'Config', options: D.CONFIGS },
    { kind: 'select', key: 'project', label: 'Project', options: D.PROJECTS },
    { kind: 'select', key: 'city', label: 'Location', options: [] },
    { kind: 'select', key: 'source', label: 'Source', options: D.SOURCES },
    { kind: 'select', key: 'partner', label: 'CP company', options: [] },
    { kind: 'select', key: 'temperature', label: 'Temperature', options: D.TEMPERATURES },
    { kind: 'text', key: 'altPhone', label: 'Alternate phone' },
    { kind: 'date', key: 'followUpDate', label: 'Follow-up date' },
    { kind: 'date', key: 'revisitDate', label: 'Revisit date' },
    { kind: 'text', key: 'calledBy', label: 'Called by' },
    { kind: 'text', key: 'visitHandledBy', label: 'Visit handled by' },
    { kind: 'text', key: 'cpName', label: 'CP name' },
    { kind: 'text', key: 'cpPhone', label: 'CP phone' },
    { kind: 'assignee' },
    ...ORIGINAL_SOURCE_FIELDS,
  ],
}

export const DEAL_CONFIG: RecordConfig = {
  module: 'deals',
  singular: 'Deal',
  plural: 'Deals',
  titleKey: 'customer',
  statusKey: 'stage',
  statusLabel: 'Stage',
  subtitle: record => `Deal · ${record.id} · ${record.unit}`,
  templateContext: dealContext,
  recordingLabel: (record, crm) => (crm.dealStageRules[String(record.stage)]?.requiresRecording ? String(record.stage) : null),
  details: [
    { kind: 'text', key: 'customer', label: 'Customer', maxLength: 120, required: true },
    { kind: 'text', key: 'unit', label: 'Unit', maxLength: 120, required: true },
    { kind: 'select', key: 'project', label: 'Project', options: D.PROJECTS },
    { kind: 'number', key: 'value', label: 'Value (₹)' },
    { kind: 'text', key: 'phone', label: 'Phone', validate: optionalPhone },
    { kind: 'text', key: 'email', label: 'Email', validate: optionalEmail },
    { kind: 'status' },
    { kind: 'assignee' },
  ],
}

export const RECORD_CONFIGS: Record<RecordModule, RecordConfig> = { leads: LEAD_CONFIG, deals: DEAL_CONFIG }

export const isRecordModule = (value: string): value is RecordModule => value in RECORD_CONFIGS

export const recordHash = (module: RecordModule, id: string) => `#/${module}/${encodeURIComponent(id)}`

export function useRecordControls(config: RecordConfig) {
  const crm = useCrm()
  return config.module === 'leads'
    ? { canWrite: crm.canWriteLeads, patch: crm.patchLead, changeStatus: crm.changeLeadStatus }
    : { canWrite: crm.canWriteDeals, patch: crm.patchDeal, changeStatus: crm.changeDealStage }
}
