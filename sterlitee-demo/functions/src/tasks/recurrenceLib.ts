// The dates a recurring task falls on, and what a saved definition may hold. Dates are India dates, YYYY-MM-DD.
import { isDay } from './workReportLib'

export const FREQUENCIES = ['daily', 'weekly', 'monthly', 'yearly'] as const
export type Schedule = { frequency: (typeof FREQUENCIES)[number]; interval: number; startDate: string; endDate: string; time: string }
export type Recurrence = Schedule & {
  title: string; notes: string; kind: string; priority: string; departmentId: string; projectId: string; leadId: string
  people: string[]; approvalRequired: boolean; paused: boolean
}

// A job that was down catches up on at most this many dates.
export const MAX_CATCH_UP = 31
const DAY_MS = 86_400_000

export const addDays = (day: string, count: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + count * DAY_MS).toISOString().slice(0, 10)

// Counted from the start date each time, so a short month never shifts later ones: the 31st (or 29 February) falls on the month's last day.
const addMonths = (day: string, count: number): string => {
  const [year, month, date] = day.split('-').map(Number)
  const last = new Date(Date.UTC(year, month - 1 + count + 1, 0))
  return new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth(), Math.min(date, last.getUTCDate()))).toISOString().slice(0, 10)
}

const nth = ({ frequency, interval, startDate }: Schedule, index: number): string =>
  frequency === 'daily' ? addDays(startDate, index * interval)
    : frequency === 'weekly' ? addDays(startDate, index * interval * 7)
      : addMonths(startDate, index * interval * (frequency === 'yearly' ? 12 : 1))

// Dates after `after` up to and including `upTo`, within the start and end dates.
export function occurrences(schedule: Schedule, after: string, upTo: string): string[] {
  const end = schedule.endDate && schedule.endDate < upTo ? schedule.endDate : upTo
  const dates: string[] = []
  for (let index = 0, day = schedule.startDate; day <= end; day = nth(schedule, ++index)) if (day > after) dates.push(day)
  return dates.slice(-MAX_CATCH_UP)
}

const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.trim().slice(0, max) : '')

export function parseRecurrence(raw: Record<string, unknown>): { ok: true; value: Recurrence } | { ok: false; error: string } {
  const fail = (error: string) => ({ ok: false as const, error })
  const title = text(raw.title, 200)
  if (!title) return fail('Give the task a title')
  const frequency = FREQUENCIES.find(item => item === raw.frequency)
  if (!frequency) return fail('Choose daily, weekly, monthly or yearly')
  const interval = raw.interval ?? 1
  if (!Number.isInteger(interval) || (interval as number) < 1 || (interval as number) > 365) return fail('Repeat every 1 to 365')
  if (!isDay(raw.startDate)) return fail('Choose a start date')
  const endDate = raw.endDate ?? ''
  if (endDate !== '' && (!isDay(endDate) || endDate < raw.startDate)) return fail('The end date must not be before the start date')
  const time = raw.time === undefined || raw.time === '' ? '10:00' : String(raw.time)
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return fail('Time must be HH:mm')
  const people = [...new Set((Array.isArray(raw.people) ? raw.people : []).map(item => text(item, 200).toLowerCase()).filter(Boolean))]
  if (!people.length || people.length > 20) return fail('Choose 1 to 20 people')
  const leadId = text(raw.leadId, 200)
  if (leadId.includes('/')) return fail('Lead is not valid')
  return {
    ok: true,
    value: {
      title, frequency, interval: interval as number, startDate: raw.startDate, endDate: endDate as string, time, people, leadId,
      notes: text(raw.notes, 2000), kind: text(raw.kind, 80) || 'task', priority: text(raw.priority, 80) || 'normal', departmentId: text(raw.departmentId, 80), projectId: text(raw.projectId, 200),
      approvalRequired: raw.approvalRequired === true, paused: raw.paused === true,
    },
  }
}
