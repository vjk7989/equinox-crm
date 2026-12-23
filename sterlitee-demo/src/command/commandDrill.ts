// The records behind each command centre figure, built from what the viewer may already read. The rules match functions/src/command/summary.ts.
import { paymentName } from '../../functions/src/crm/listsLib'
import { ledgerRowOf } from '../../functions/src/crm/approvalsLib'
import { CLOSED_TASK_STATUSES } from '../../functions/src/crm/notifyLib'
import { labelOf, type Lists } from '../../functions/src/crm/listsLib'
import { outstandingPaise } from '../../functions/src/crm/receiptLib'
import { computeKpis } from '../../functions/src/crm/summaryLib'
import { grossLedger, ruleOfRow } from '../../functions/src/crm/taxSnapshot'
import { addDays, istDate, msOf } from '../../functions/src/command/commandLib'
import type { TaxContext } from '../crm/receivablesClient'
import type { DashboardSettings } from '../crm/dashboardSettings'
import { recordHash } from '../crm/recordConfig'

type Row = Record<string, any>
// who tells apart two people with one name: their email.
export type DrillItem = { id: string; who?: string; project: string; person: string; customer: string; label: string; date: string; paise?: number; href: string }
export const LEVELS = ['project', 'person', 'customer'] as const
export type Level = (typeof LEVELS)[number]
export type DrillGroup = { key: string; count: number; paise: number }

// Adds the email to a name that two people share.
export function withPeople(items: DrillItem[]): DrillItem[] {
  const seen = new Map<string, Set<string>>()
  for (const item of items) seen.set(item.person, (seen.get(item.person) ?? new Set()).add(item.who ?? ''))
  return items.map(item => (item.who && seen.get(item.person)!.size > 1 ? { ...item, person: `${item.person} (${item.who})`, who: undefined } : item))
}

export function groupItems(items: DrillItem[], level: Level): DrillGroup[] {
  const groups = new Map<string, DrillGroup>()
  for (const item of withPeople(items)) {
    const group = groups.get(item[level]) ?? { key: item[level], count: 0, paise: 0 }
    groups.set(group.key, { key: group.key, count: group.count + 1, paise: group.paise + (item.paise ?? 0) })
  }
  return [...groups.values()].sort((a, b) => b.paise - a.paise || b.count - a.count || a.key.localeCompare(b.key))
}

const dayOf = (value: unknown) => istDate(msOf(value))
const within = (day: string, today: string, days: number) => day >= addDays(today, 1 - days) && day <= today
const projectName = (lists: Lists, id: unknown) => (id ? labelOf(lists.projects, String(id)) : 'No project')
const whoOf = (email: unknown) => String(email ?? '').trim().toLowerCase()
const dealIdOf = (bookingId: unknown) => String(bookingId ?? '').replace(/^B-/, '')

export function salesItems(deals: Row[], bookings: Row[], lists: Lists, dashboard: DashboardSettings, today: string, days: number, now = new Date()): DrillItem[] {
  const off = new Set(bookings.filter(booking => booking.status === 'cancelled').map(booking => dealIdOf(booking.id)))
  // The record store keeps these flags as 1; the shared count looks for true.
  const dated = deals.map(deal => ({ ...deal, needsVerification: Boolean(deal.needsVerification), placeholder: Boolean(deal.placeholder), archived: Boolean(deal.archived), created: dayOf(deal.created) && new Date(msOf(deal.created)).toISOString() }))
  return (computeKpis({ leads: [], deals: dated, inventory: [], visits: [] }, lists, dashboard, now, 'Asia/Kolkata').bookings as Row[])
    .filter(deal => !off.has(String(deal.id)) && !['lost', 'cancelled'].includes(String(deal.status ?? '').trim().toLowerCase()) && within(dayOf(deal.created), today, days))
    .map(deal => ({ id: String(deal.id), who: whoOf(deal.execEmail), project: projectName(lists, deal.project), person: String(deal.exec || 'Not assigned'), customer: String(deal.customer), label: `Booking ${deal.unit ?? ''}`.trim(), date: dayOf(deal.created), paise: Math.round((Number(deal.value) || 0) * 100), href: recordHash('deals', String(deal.id)) }))
}

// Payments and receipts name a booking; its deal gives the project, person and customer when the row does not.
const moneyItem = (row: Row, deals: Map<string, Row>, lists: Lists) => {
  const deal = deals.get(dealIdOf(row.bookingId))
  return { id: String(row.id), who: whoOf(deal?.execEmail || row.execEmail), project: projectName(lists, row.projectId || deal?.project), person: String(deal?.exec || row.execEmail || 'Not assigned'), customer: String(row.customer || deal?.customer || 'Not known') }
}
const byId = (rows: Row[]) => new Map(rows.map(row => [String(row.id), row]))

export function receiptItems(receipts: Row[], deals: Row[], lists: Lists, today: string, days: number): DrillItem[] {
  const found = byId(deals)
  return receipts
    .filter(receipt => receipt.status === 'active' && !receipt.reversalOf && within(String(receipt.receivedOn), today, days))
    .map(receipt => ({ ...moneyItem(receipt, found, lists), label: `Receipt ${receipt.number ?? ''}`.trim(), date: String(receipt.receivedOn), paise: Number(receipt.amountPaise) || 0, href: '#/receivables' }))
}

export type DueRange = { overdueBefore: string } | { from: string; to: string }

// What is still owed, GST included; `certified` narrows a window to what can or cannot be asked for yet.
export function dueItems(payments: Row[], deals: Row[], lists: Lists, tax: TaxContext, certs: Row[], range: DueRange, certified?: boolean): DrillItem[] {
  const found = byId(deals)
  const done = new Set(certs.map(cert => `${cert.projectId}_${cert.rowKey}`))
  return payments.filter(row => row.archived !== true).flatMap(row => {
    const due = typeof row.due === 'string' ? row.due.slice(0, 10) : ''
    const balance = outstandingPaise(grossLedger([ledgerRowOf(row.id, row)], new Map([[row.id, ruleOfRow(row, tax.finance, tax.taxableCharges)]]))[0])
    const inRange = due !== '' && ('overdueBefore' in range ? due < range.overdueBefore : due >= range.from && due <= range.to)
    const waiting = row.needsCertification === true && !done.has(`${row.projectId}_${row.rowKey}`)
    if (balance <= 0 || !inRange || (certified !== undefined && certified === waiting)) return []
    return [{ ...moneyItem(row, found, lists), label: paymentName(row, lists.chargeTypes) || 'Payment', date: due, paise: balance, href: '#/payments' }]
  })
}

export const taskItems = (tasks: Row[], lists: Lists): DrillItem[] =>
  tasks.map(task => ({ id: String(task.id), who: whoOf(task.execEmail), project: projectName(lists, task.projectId), person: String(task.exec || 'Not assigned'), customer: String(task.lead || 'No customer'), label: String(task.title), date: msOf(task.start) > 0 ? dayOf(task.start) : '', href: '#/tasks' }))

export const leadItems = (leads: Row[], lists: Lists): DrillItem[] =>
  leads.map(lead => ({ id: String(lead.id), who: whoOf(lead.execEmail), project: projectName(lists, lead.project), person: String(lead.exec || 'Not assigned'), customer: String(lead.name), label: `Lead: ${lead.name}`, date: dayOf(lead.created), href: recordHash('leads', String(lead.id)) }))

export const visitItems = (visits: Row[], lists: Lists): DrillItem[] =>
  visits.map(visit => ({ id: String(visit.id), who: whoOf(visit.execEmail), project: projectName(lists, visit.project), person: String(visit.exec || 'Not assigned'), customer: String(visit.lead), label: 'Site visit', date: dayOf(visit.when), href: '#/visits' }))

export const openTasksOf = (tasks: Row[]) => tasks.filter(task => !CLOSED_TASK_STATUSES.includes(String(task.status)) && task.archived !== 1)
export const overdueTasksOf = (tasks: Row[], days: number, now = Date.now()) => openTasksOf(tasks).filter(task => msOf(task.start) > 0 && msOf(task.start) < now - days * 86_400_000)
export const staleLeadsOf = (live: Row[], days: number, now = Date.now()) => live.filter(lead => msOf(lead.lastContactAt ?? lead.created) < now - days * 86_400_000)
