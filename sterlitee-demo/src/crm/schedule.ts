import { DEFAULT_SCHEDULING, type SchedulingSettings } from '../../functions/src/crm/schedulingLib'
import { fmtDT } from '../data/util'

export type ScheduleKind = 'call' | 'site_visit' | 'meeting' | 'task'
export type ScheduleInput = { kind: ScheduleKind; leadId: string; leadName: string; project: string; start: string; minutes: number; exec: string; notes: string }
type Row = Record<string, string | number>
export type ScheduledRow = { table: 'tasks' | 'visits'; row: Row } | { error: string }

// Built-in values; pass the admin's scheduling settings to the functions below to use theirs.
export const KIND_LABELS: Record<ScheduleKind, string> = { call: DEFAULT_SCHEDULING.kinds.call.label, site_visit: DEFAULT_SCHEDULING.kinds.site_visit.label, meeting: DEFAULT_SCHEDULING.kinds.meeting.label, task: DEFAULT_SCHEDULING.kinds.task.label }
export const DEFAULT_MINUTES: Record<ScheduleKind, number> = { call: DEFAULT_SCHEDULING.kinds.call.defaultMinutes, site_visit: DEFAULT_SCHEDULING.kinds.site_visit.defaultMinutes, meeting: DEFAULT_SCHEDULING.kinds.meeting.defaultMinutes, task: DEFAULT_SCHEDULING.kinds.task.defaultMinutes }
export const MIN_MINUTES = DEFAULT_SCHEDULING.minMinutes
export const MAX_MINUTES = DEFAULT_SCHEDULING.maxMinutes

export const kindLabel = (kind: ScheduleKind, scheduling: SchedulingSettings = DEFAULT_SCHEDULING) => scheduling.kinds[kind]?.label ?? kind
export const kindMinutes = (kind: ScheduleKind, scheduling: SchedulingSettings = DEFAULT_SCHEDULING) => scheduling.kinds[kind].defaultMinutes

const MINUTE_MS = 60000

// The id carries a timestamp, so it is made here, once, and never inside a replayable mutation.
export function buildScheduledRow(input: ScheduleInput, now = Date.now(), scheduling: SchedulingSettings = DEFAULT_SCHEDULING): ScheduledRow {
  const start = new Date(input.start)
  if (Number.isNaN(start.getTime())) return { error: 'Choose a date and time' }
  if (!input.exec.trim()) return { error: 'Choose who this is for' }
  if (!Number.isInteger(input.minutes) || input.minutes < scheduling.minMinutes || input.minutes > scheduling.maxMinutes) return { error: `Duration must be ${scheduling.minMinutes} to ${scheduling.maxMinutes} minutes` }
  const end = new Date(start.getTime() + input.minutes * MINUTE_MS).toISOString()
  const common = { leadId: input.leadId, exec: input.exec.trim(), end, calSync: '' }
  if (input.kind === 'site_visit') {
    if (!input.leadName.trim()) return { error: 'A site visit needs a lead' }
    if (!input.project.trim()) return { error: 'Choose a project' }
    return { table: 'visits', row: { ...common, id: 'V-' + now, when: start.toISOString(), lead: input.leadName.trim(), project: input.project, status: 'Scheduled', feedback: '' } }
  }
  const label = kindLabel(input.kind, scheduling)
  const title = input.leadName.trim() ? `${label}: ${input.leadName.trim()}` : label
  return { table: 'tasks', row: { ...common, id: 'T-' + now, title, kind: input.kind, lead: input.leadName.trim(), start: start.toISOString(), status: 'Open', notes: input.notes.trim() } }
}

// Timeline text for the lead record; the activity log is separate from the calendar event.
export const scheduleNote = (input: ScheduleInput, scheduling: SchedulingSettings = DEFAULT_SCHEDULING): string =>
  `Scheduled ${kindLabel(input.kind, scheduling).toLowerCase()} for ${input.exec} on ${fmtDT(input.start)} (${input.minutes} min)${input.notes.trim() ? `: ${input.notes.trim()}` : ''}`

// A lead has an open visit while one of its visits is still Scheduled or Rescheduled. Old visits without leadId match by name.
export const hasOpenVisit = (lead: Record<string, any>, visits: Record<string, any>[]): boolean => {
  const name = String(lead.name ?? '').trim().toLowerCase()
  return visits.some(visit => (visit.leadId ? visit.leadId === lead.id : name !== '' && String(visit.lead ?? '').trim().toLowerCase() === name) && (visit.status === 'Scheduled' || visit.status === 'Rescheduled'))
}
