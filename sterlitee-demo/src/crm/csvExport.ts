import { labelOf, type Lists } from '../../functions/src/crm/listsLib'
import type { Deal, Lead, Payment } from '../data'
import { resolveStatus, statusName, type LeadStatus } from './leadStatuses'

export type CsvColumn<TRow> = { header: string; value: (row: TRow) => unknown }
export type ExportKind = 'leads' | 'deals' | 'payments' | 'call-logs'
export type ExportLabels = { lists: Lists; statuses: LeadStatus[] }

// Spreadsheet apps run cells starting with these as formulas.
const FORMULA_START = /^[=+\-@\t\r]/

export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value)
  if (FORMULA_START.test(text)) text = `'${text}`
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

export const leadColumns = ({ lists, statuses }: ExportLabels): CsvColumn<Lead>[] => [
  { header: 'ID', value: lead => lead.id },
  { header: 'Name', value: lead => lead.name },
  { header: 'Phone', value: lead => lead.phone },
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
]

export const dealColumns = ({ lists }: ExportLabels): CsvColumn<Deal>[] => [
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
]

export const paymentColumns = ({ lists }: ExportLabels): CsvColumn<Payment>[] => [
  { header: 'ID', value: payment => payment.id },
  { header: 'Booking', value: payment => payment.booking },
  { header: 'Customer', value: payment => payment.customer },
  { header: 'Milestone', value: payment => (payment.milestone ? labelOf(lists.milestones, payment.milestone) : '') },
  { header: 'Due date', value: payment => payment.due },
  { header: 'Amount', value: payment => amount(payment.amount) },
  { header: 'Paid', value: payment => amount(payment.paid) },
  { header: 'Status', value: payment => payment.status },
  { header: 'Mode', value: payment => (payment.mode ? labelOf(lists.paymentModes, payment.mode) : '') },
]
