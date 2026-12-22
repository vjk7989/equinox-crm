import { istDate } from '../pages/myDay'
import { dataIssueLeadIds } from './leadQuality'
import { DEFAULT_NEGLECTED_DAYS, type LeadViewId, type LeadViews } from './crmSettings'

type Row = Record<string, any>

export type LeadViewContext = {
  email: string
  today: string
  weekStart: string
  weekEnd: string
  overdueTaskLeadIds: Set<string>
  visitedLeadIds: Set<string>
  isFinal: (lead: Row) => boolean
  neglectedDays: number
  now: number
  // Leads in a status the admin flagged reactivatable.
  isReactivatable: (lead: Row) => boolean
  // Lead ids that break a data-quality rule (set when the view is built from the full lead list).
  dataIssueLeadIds?: Set<string>
}

const DAY_MS = 86_400_000

// Monday to Sunday of the IST week containing `today` (YYYY-MM-DD).
export function istWeek(today: string): { start: string; end: string } {
  const day = new Date(today + 'T00:00:00Z')
  const sinceMonday = (day.getUTCDay() + 6) % 7
  const start = new Date(day.getTime() - sinceMonday * DAY_MS)
  return { start: start.toISOString().slice(0, 10), end: new Date(start.getTime() + 6 * DAY_MS).toISOString().slice(0, 10) }
}

const dayOf = (value: unknown) => (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : typeof value === 'string' && value !== '' && !Number.isNaN(new Date(value).getTime()) ? istDate(value) : '')

export function buildLeadViewContext(input: { email: string; today: string; tasks: Row[]; visits: Row[]; doneVisitStatuses: string[]; isFinal: (lead: Row) => boolean; neglectedDays?: number; now?: number; isReactivatable?: (lead: Row) => boolean; leads?: Row[] }): LeadViewContext {
  const week = istWeek(input.today)
  const now = input.now ?? Date.now()
  const overdueTaskLeadIds = new Set(input.tasks.filter(task => task.status !== 'Done' && task.status !== 'Cancelled' && task.leadId && dayOf(task.start) !== '' && dayOf(task.start) < input.today).map(task => String(task.leadId)))
  const visitedLeadIds = new Set(input.visits.filter(visit => input.doneVisitStatuses.includes(String(visit.status)) && visit.leadId && dayOf(visit.when) >= week.start && dayOf(visit.when) <= week.end).map(visit => String(visit.leadId)))
  return { email: input.email.trim().toLowerCase(), today: input.today, weekStart: week.start, weekEnd: week.end, overdueTaskLeadIds, visitedLeadIds, isFinal: input.isFinal, neglectedDays: input.neglectedDays ?? DEFAULT_NEGLECTED_DAYS, now, isReactivatable: input.isReactivatable ?? (() => false), ...(input.leads ? { dataIssueLeadIds: dataIssueLeadIds(input.leads, now) } : {}) }
}

// The last real contact, else the day the lead arrived; a lead with neither date is never called neglected.
export function isNeglected(lead: Row, days: number, now: number): boolean {
  const limit = days >= 0 ? days : DEFAULT_NEGLECTED_DAYS
  const since = parseDate(lead.lastContactAt) ?? parseDate(lead.created)
  return since !== null && now - since > limit * DAY_MS
}

// ISO dates and timestamps, or DD/MM/YYYY read day-first (India); anything else is unusable.
function parseDate(value: unknown): number | null {
  if (typeof value !== 'string' || value.trim() === '') return null
  const text = value.trim()
  const dayFirst = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text)
  const time = dayFirst ? Date.UTC(Number(dayFirst[3]), Number(dayFirst[2]) - 1, Number(dayFirst[1])) : /^\d{4}-\d{2}-\d{2}/.test(text) ? new Date(text).getTime() : NaN
  return Number.isFinite(time) ? time : null
}

// firstSource the front desk stamps on the leads it creates (functions/src/crm/greCheckinLib.ts).
export const GRE_DESK_SOURCE = 'GRE desk'
export const isArchived = (lead: Row) => lead.archived === 1 || lead.archived === true

export function matchesLeadView(id: LeadViewId, lead: Row, ctx: LeadViewContext): boolean {
  switch (id) {
    case 'my-leads': return ctx.email !== '' && String(lead.execEmail ?? '').trim().toLowerCase() === ctx.email
    case 'new-today': return dayOf(lead.created) === ctx.today
    case 'overdue': {
      if (ctx.isFinal(lead)) return false
      const follow = dayOf(lead.followUpDate)
      return (follow !== '' && follow < ctx.today) || ctx.overdueTaskLeadIds.has(String(lead.id))
    }
    case 'visited-week': return ctx.visitedLeadIds.has(String(lead.id))
    case 'neglected': return !isArchived(lead) && !ctx.isFinal(lead) && isNeglected(lead, ctx.neglectedDays, ctx.now)
    case 'data-issues': return ctx.dataIssueLeadIds?.has(String(lead.id)) === true
    case 'gre-desk': return !isArchived(lead) && lead.firstSource === GRE_DESK_SOURCE
    case 'reactivation': return !isArchived(lead) && ctx.isReactivatable(lead)
  }
}

// Admin-only views are hidden unless isAdmin is passed.
const ADMIN_ONLY_VIEWS: LeadViewId[] = ['data-issues']
export const visibleLeadViews = (views: LeadViews, isAdmin = false): { id: LeadViewId; label: string }[] =>
  (Object.keys(views) as LeadViewId[]).filter(id => views[id].visible && (isAdmin || !ADMIN_ONLY_VIEWS.includes(id))).map(id => ({ id, label: views[id].label }))
