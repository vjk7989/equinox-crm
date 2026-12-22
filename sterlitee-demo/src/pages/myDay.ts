import { resolveStatus, type LeadStatus } from '../crm/leadStatuses'

type Row = Record<string, any>

const IST_OFFSET_MS = 330 * 60 * 1000

// Dates in this CRM are Indian calendar days, whatever time zone the browser is in.
export const istDate = (instant: number | string | Date) => new Date(new Date(instant).getTime() + IST_OFFSET_MS).toISOString().slice(0, 10)
export const istToday = () => istDate(Date.now())
// A time saved without a zone is India time, whatever zone the browser is in.
const dayOf = (value: unknown) => (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(T[\d:.]*)?$/.test(value) ? value.slice(0, 10) : typeof value === 'string' && value !== '' && !Number.isNaN(new Date(value).getTime()) ? istDate(value) : '')

// Leads in a final status (sold, lost, ...) need no further follow-up, so they never appear here.
export function myDayItems(store: Record<string, Row[]>, person: string, statuses: LeadStatus[], today: string) {
  const open = (lead: Row) => resolveStatus(lead.status, statuses).status?.isFinal !== true
  // A blank person would match unassigned rows ('' === ''), so they see nothing instead.
  const own = (row: Row) => person.trim() !== '' && row.exec === person
  const mine = store.leads.filter(own)
  const startDay = (task: Row) => dayOf(task.start)
  // store.leads is every live lead, so a task pointing at a lead missing from it belongs to an archived lead; the task stays open for a restore.
  const liveIds = new Set(store.leads.map(lead => String(lead.id)))
  // With no leads loaded there is nothing to compare against, so nothing is hidden (App already drops tasks of archived leads).
  const tracked = (task: Row) => !task.leadId || liveIds.size === 0 || liveIds.has(String(task.leadId))
  // Statuses the admin added count as still to do.
  const pending = (task: Row) => task.status !== 'Done' && task.status !== 'Cancelled'
  return {
    visits: store.visits.filter(v => own(v) && v.status !== 'Cancelled' && String(v.when).startsWith(today)),
    tasks: store.tasks.filter(t => own(t) && tracked(t) && pending(t) && startDay(t) === today),
    newLeads: mine.filter(lead => dayOf(lead.created) === today && open(lead)),
    overdueTasks: store.tasks.filter(t => own(t) && tracked(t) && pending(t) && startDay(t) !== '' && startDay(t) < today),
    overdueLeads: mine.filter(lead => typeof lead.followUpDate === 'string' && lead.followUpDate !== '' && lead.followUpDate < today && open(lead)),
    leads: mine,
  }
}
