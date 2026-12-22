import { idsWhere, type Lists } from '../../functions/src/crm/listsLib'
import { istDate } from '../../functions/src/command/commandLib'
import { leadItems, openTasksOf, overdueTasksOf, staleLeadsOf, taskItems, visitItems, type DrillItem } from '../command/commandDrill'

type Row = Record<string, any>
export type TileStore = { leads: Row[]; visits: Row[]; tasks: Row[] }
type TileContext = { lists: Lists; taskOverdueDays: number; staleLeadDays: number; isLive: (lead: Row) => boolean; now: number }

// Every status that means cancelled, the admin's own included.
const cancelled = (lists: Lists) => ['Cancelled', ...idsWhere(lists.visitStatuses, item => item.state === 'cancelled')]

// The figures a person can put on their dashboard; each is counted from the records they already have.
export const FIGURE_TILES: { id: string; label: string; items: (store: TileStore, context: TileContext) => DrillItem[] }[] = [
  { id: 'open-tasks', label: 'Open tasks', items: (store, { lists }) => taskItems(openTasksOf(store.tasks), lists) },
  { id: 'overdue-tasks', label: 'Overdue tasks', items: (store, { lists, taskOverdueDays, now }) => taskItems(overdueTasksOf(store.tasks, taskOverdueDays, now), lists) },
  { id: 'visits-today', label: 'Visits today', items: (store, { lists, now }) => visitItems(store.visits.filter(visit => !cancelled(lists).includes(visit.status) && Date.parse(visit.when) > 0 && istDate(Date.parse(visit.when)) === istDate(now)), lists) },
  { id: 'live-leads', label: 'Live leads', items: (store, { lists, isLive }) => leadItems(store.leads.filter(isLive), lists) },
  { id: 'stale-leads', label: 'Leads without contact', items: (store, { lists, isLive, staleLeadDays, now }) => leadItems(staleLeadsOf(store.leads.filter(isLive), staleLeadDays, now), lists) },
]
