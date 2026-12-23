import { owedPaise, scheduleAmounts, taxContext } from '../../functions/src/crm/taxSnapshot'
import { withoutLapsed } from '../../functions/src/crm/demandLib'
import type { FinanceSettings } from '../../functions/src/crm/financeSettingsLib'
import { paymentName } from '../../functions/src/crm/listsLib'
import { httpsCallable } from 'firebase/functions'
import { functions } from '../firebase'
import type { ExportDatasetId } from './crmSettings'
import { maskName, maskPhone } from './mask'
import { visibleDefs, type FieldDef } from '../../functions/src/crm/customFieldsLib'
import { labelOf, type Lists } from '../../functions/src/crm/listsLib'
import { customDisplay } from './columns'
import type { Deal, Lead, Payment } from '../data'
import { tagIds, type ReportUnit } from './inventoryReports'
import { resolveStatus, statusName, type LeadStatus } from './leadStatuses'

export type CsvColumn<TRow> = { header: string; value: (row: TRow) => unknown }
export type ExportKind = 'leads' | 'deals' | 'payments' | 'call-logs' | 'units'
// fields and role: the admin's custom fields, filtered to what this role may see (a hidden field is never exported).
export type ExportLabels = { lists: Lists; statuses: LeadStatus[]; fields?: FieldDef[]; role?: string; maskPhones?: boolean; finance?: FinanceSettings; bookings?: Record<string, unknown>[] }

// Spreadsheet apps run cells starting with these as formulas.
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/
const FORMULA_START = /^[=+\-@\t\r]/

export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value)
  if (FORMULA_START.test(text) && !PLAIN_NUMBER.test(text)) text = `'${text}`
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export function toCsv<TRow>(columns: CsvColumn<TRow>[], rows: TRow[]): string {
  const lines = [columns.map(column => csvCell(column.header)).join(','), ...rows.map(row => columns.map(column => csvCell(column.value(row))).join(','))]
  return lines.join('\r\n') + '\r\n'
}

// en-CA formats as YYYY-MM-DD; the date is India's, whatever the device clock zone.
export const csvFilename = (kind: ExportKind, date = new Date()) => `${kind}-${date.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })}.csv`

const positive = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : '')
const amount = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : '')

const customColumns = <TRow,>(entity: string, { lists, fields = [], role = '' }: ExportLabels): CsvColumn<TRow>[] =>
  visibleDefs(fields, entity, role).map(def => ({ header: def.label, value: row => customDisplay(def, (row as { custom?: Record<string, unknown> }).custom?.[def.id], lists) }))

export const leadColumns = (labels: ExportLabels): CsvColumn<Lead>[] => {
  const { lists, statuses } = labels
  return [
  { header: 'ID', value: lead => lead.id },
  { header: 'Name', value: lead => (labels.maskPhones ? maskName(true, lead.name) : lead.name) },
  { header: 'Phone', value: lead => (labels.maskPhones ? maskPhone(lead.phone) : lead.phone) },
  { header: 'Email', value: lead => lead.email },
  { header: 'Source', value: lead => (lead.source ? labelOf(lists.sources, lead.source) : '') },
  { header: 'Project', value: lead => (lead.project ? labelOf(lists.projects, lead.project) : '') },
  { header: 'Configuration', value: lead => (lead.config ? labelOf(lists.configs, lead.config) : '') },
  { header: 'Budget range', value: lead => (lead.budgetRange ? labelOf(lists.budgetRanges, lead.budgetRange) : '') },
  { header: 'Budget', value: lead => positive(lead.budget) },
  { header: 'Temperature', value: lead => (lead.temperature ? labelOf(lists.temperatures, lead.temperature) : '') },
  { header: 'Status', value: lead => { const resolved = resolveStatus(lead.status, statuses); return resolved.status ? statusName(resolved.status, statuses) : lead.status } },
  { header: 'Assigned to', value: lead => lead.exec },
  { header: 'City', value: lead => lead.city },
  { header: 'Created', value: lead => lead.created },
  { header: 'Original source', value: lead => lead.firstSource },
  { header: 'Original medium', value: lead => lead.medium },
  { header: 'Original campaign', value: lead => lead.campaign },
  { header: 'Original ad / content', value: lead => lead.adName },
  { header: 'Original keyword', value: lead => lead.term },
  { header: 'Landing page', value: lead => lead.landingPage },
  { header: 'Referrer', value: lead => lead.referrer },
  ...customColumns<Lead>('leads', labels),
  ]
}

export const dealColumns = (labels: ExportLabels): CsvColumn<Deal>[] => {
  const { lists } = labels
  return [
  { header: 'ID', value: deal => deal.id },
  { header: 'Customer', value: deal => deal.customer },
  { header: 'Phone', value: deal => deal.phone },
  { header: 'Email', value: deal => deal.email },
  { header: 'Unit', value: deal => deal.unit },
  { header: 'Project', value: deal => (deal.project ? labelOf(lists.projects, deal.project) : '') },
  { header: 'Value', value: deal => positive(deal.value) },
  { header: 'Stage', value: deal => (deal.stage ? labelOf(lists.dealStages, deal.stage) : '') },
  { header: 'Assigned to', value: deal => deal.exec },
  { header: 'Created', value: deal => deal.created },
  ...customColumns<Deal>('deals', labels),
  ]
}

export const paymentColumns = (labels: ExportLabels): CsvColumn<Payment>[] => {
  const { lists, bookings = [] } = labels
  const tax = taxContext(labels)
  // A cancelled booking owes nothing; its rows stay in the file for the accounts.
  const owed = (payment: Payment) => (withoutLapsed([payment], bookings).length ? owedPaise(payment, tax.finance, tax.taxableCharges) / 100 : 0)
  // A row's amount or money paid, before GST or including it, whatever its GST rule.
  const split = (payment: Payment, value: unknown, part: 'before' | 'total') =>
    typeof value === 'number' && Number.isFinite(value) ? scheduleAmounts({ ...payment, amount: value }, tax.finance, tax.taxableCharges)[part] / 100 : ''
  return [
  { header: 'ID', value: payment => payment.id },
  { header: 'Booking', value: payment => payment.booking },
  { header: 'Customer', value: payment => payment.customer },
  { header: 'Milestone', value: payment => (payment.kind === 'charge' ? paymentName(payment, lists.chargeTypes) : payment.milestone ? labelOf(lists.milestones, payment.milestone) : '') },
  { header: 'Due date', value: payment => payment.due },
  { header: 'Amount, before GST', value: payment => split(payment, payment.amount, 'before') },
  { header: 'Paid, before GST', value: payment => split(payment, payment.paid, 'before') },
  { header: 'Status', value: payment => payment.status },
  { header: 'Mode', value: payment => (payment.mode ? labelOf(lists.paymentModes, payment.mode) : '') },
  ...customColumns<Payment>('payments', labels),
  // Added at the end so sheets built on the earlier columns keep their order.
  { header: 'GST', value: payment => scheduleAmounts(payment, tax.finance, tax.taxableCharges).gst / 100 },
  { header: 'Balance', value: owed },
  { header: 'Paid, including GST', value: payment => split(payment, payment.paid, 'total') },
  ]
}

// Unit export. grandTotal is passed in (grandTotalOf from inventoryReports) so this file does not need the rate card.
export type UnitExportContext = { lists: Lists; types: { id: string; label: string }[]; grandTotal: (unit: ReportUnit) => number | null }
export const unitColumns = ({ lists, types, grandTotal }: UnitExportContext): CsvColumn<ReportUnit>[] => [
  { header: 'Villa', value: unit => unit.id },
  { header: 'Status', value: unit => unit.status },
  { header: 'Villa type', value: unit => (unit.villaTypeId ? types.find(type => type.id === unit.villaTypeId)?.label ?? unit.villaTypeId : '') },
  { header: 'Owner', value: unit => (unit.ownerParty ? labelOf(lists.ownerParties, unit.ownerParty) : '') },
  { header: 'Agreement', value: unit => (unit.agreementStatus ? labelOf(lists.agreementStatuses, unit.agreementStatus) : '') },
  { header: 'Registration', value: unit => (unit.registrationStatus ? labelOf(lists.registrationStatuses, unit.registrationStatus) : '') },
  { header: 'Construction', value: unit => (unit.constructionStatus ? labelOf(lists.constructionStatuses, unit.constructionStatus) : '') },
  { header: 'Tags', value: unit => tagIds(unit).map(tag => labelOf(lists.unitTags, tag)).join('; ') },
  { header: 'Plot area', value: unit => positive(unit.plotArea) },
  { header: 'Facing', value: unit => unit.facing },
  { header: 'Grand total', value: unit => amount(grandTotal(unit) ?? undefined) },
]

const REFUSALS = ['functions/permission-denied', 'functions/resource-exhausted']

// No permit, no file. The server's watermark is the last line. Returns '' once saved, else what to tell the user.
export async function downloadPermitted(dataset: ExportDatasetId, filename: string, csv: string, rows: number): Promise<string> {
  let watermark: string
  try {
    watermark = (await httpsCallable<{ dataset: string; rows: number }, { watermark: string }>(functions, 'exportPermit')({ dataset, rows })).data.watermark
    if (!watermark) throw new Error('no watermark')
  } catch (error) {
    const { code, message } = error as { code?: string; message?: string }
    return code && message && REFUSALS.includes(code) ? message : "Couldn't export. Check your connection and try again."
  }
  const url = URL.createObjectURL(new Blob(['\uFEFF', csv + csvCell(watermark) + '\r\n'], { type: 'text/csv;charset=utf-8' }))
  const link = Object.assign(document.createElement('a'), { href: url, download: filename })
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
  return ''
}
