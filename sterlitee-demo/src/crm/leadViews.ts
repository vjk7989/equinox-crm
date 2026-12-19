import { istDate } from '../pages/myDay'
import type { LeadViewId, LeadViews } from './crmSettings'

type Row = Record<string, any>

export type LeadViewContext = {
  email: string
  today: string
  weekStart: string
  weekEnd: string
  overdueTaskLeadIds: Set<string>
  visitedLeadIds: Set<string>
  isFinal: (lead: Row) => boolean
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

export function buildLeadViewContext(input: { email: string; today: string; tasks: Row[]; visits: Row[]; doneVisitStatuses: string[]; isFinal: (lead: Row) => boolean }): LeadViewContext {
  const week = istWeek(input.today)
  const overdueTaskLeadIds = new Set(input.tasks.filter(task => task.status !== 'Done' && task.status !== 'Cancelled' && task.leadId && dayOf(task.start) !== '' && dayOf(task.start) < input.today).map(task => String(task.leadId)))
  const visitedLeadIds = new Set(input.visits.filter(visit => input.doneVisitStatuses.includes(String(visit.status)) && visit.leadId && dayOf(visit.when) >= week.start && dayOf(visit.when) <= week.end).map(visit => String(visit.leadId)))
  return { email: input.email.trim().toLowerCase(), today: input.today, weekStart: week.start, weekEnd: week.end, overdueTaskLeadIds, visitedLeadIds, isFinal: input.isFinal }
}

export const isArchived = (lead: Row) => lead.archived === 1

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
  }
}

export const visibleLeadViews = (views: LeadViews): { id: LeadViewId; label: string }[] =>
  (Object.keys(views) as LeadViewId[]).filter(id => views[id].visible).map(id => ({ id, label: views[id].label }))
