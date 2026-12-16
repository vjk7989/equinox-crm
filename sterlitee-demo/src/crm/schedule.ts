import { fmtDT } from '../data/util'

export type ScheduleKind = 'call' | 'site_visit' | 'meeting' | 'task'
export type ScheduleInput = { kind: ScheduleKind; leadId: string; leadName: string; project: string; start: string; minutes: number; exec: string; notes: string }
type Row = Record<string, string | number>
export type ScheduledRow = { table: 'tasks' | 'visits'; row: Row } | { error: string }

export const KIND_LABELS: Record<ScheduleKind, string> = { call: 'Call', site_visit: 'Site visit', meeting: 'Meeting', task: 'Task' }
export const DEFAULT_MINUTES: Record<ScheduleKind, number> = { call: 15, site_visit: 60, meeting: 30, task: 15 }
export const MIN_MINUTES = 5
export const MAX_MINUTES = 480

const MINUTE_MS = 60000

// The id carries a timestamp, so it is made here, once, and never inside a replayable mutation.
export function buildScheduledRow(input: ScheduleInput, now = Date.now()): ScheduledRow {
  const start = new Date(input.start)
  if (Number.isNaN(start.getTime())) return { error: 'Choose a date and time' }
  if (!input.exec.trim()) return { error: 'Choose who this is for' }
  if (!Number.isInteger(input.minutes) || input.minutes < MIN_MINUTES || input.minutes > MAX_MINUTES) return { error: `Duration must be ${MIN_MINUTES} to ${MAX_MINUTES} minutes` }
  const end = new Date(start.getTime() + input.minutes * MINUTE_MS).toISOString()
  const common = { leadId: input.leadId, exec: input.exec.trim(), end, calSync: '' }
  if (input.kind === 'site_visit') {
    if (!input.leadName.trim()) return { error: 'A site visit needs a lead' }
    if (!input.project.trim()) return { error: 'Choose a project' }
    return { table: 'visits', row: { ...common, id: 'V-' + now, when: start.toISOString(), lead: input.leadName.trim(), project: input.project, status: 'Scheduled', feedback: '' } }
  }
  const label = KIND_LABELS[input.kind]
  const title = input.leadName.trim() ? `${label}: ${input.leadName.trim()}` : label
  return { table: 'tasks', row: { ...common, id: 'T-' + now, title, kind: input.kind, lead: input.leadName.trim(), start: start.toISOString(), status: 'Open', notes: input.notes.trim() } }
}

// Timeline text for the lead record; the activity log is separate from the calendar event.
export const scheduleNote = (input: ScheduleInput): string =>
  `Scheduled ${KIND_LABELS[input.kind].toLowerCase()} for ${input.exec} on ${fmtDT(input.start)} (${input.minutes} min)${input.notes.trim() ? `: ${input.notes.trim()}` : ''}`
