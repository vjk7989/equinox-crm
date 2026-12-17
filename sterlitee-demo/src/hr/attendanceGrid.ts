import type { AttendanceStatus } from '../../functions/src/hr/types'
import { istInstant } from '../../functions/src/hr/attendanceLib'

export const CORRECTION_STATUSES: AttendanceStatus[] = ['present', 'late', 'half-day', 'absent', 'leave', 'half-leave', 'holiday', 'weekly-off']

// Paid fraction per status, used only for display totals; payroll recomputes from the stored status.
export const PAID_FRACTION: Record<AttendanceStatus, number> = { present: 1, late: 1, 'half-day': 0.5, absent: 0, leave: 1, 'half-leave': 1, holiday: 1, 'weekly-off': 1 }

export type DayRecord = { empId: string; date: string; status: AttendanceStatus; in?: number; out?: number; minutes?: number; late?: boolean; locked?: boolean; source?: string; correction?: { by: string; at: number; reason: string } }

// 'HH:MM' on a date in IST to an instant; blank stays undefined.
export const instantOf = (date: string, time: string): number | undefined => (/^([01]\d|2[0-3]):[0-5]\d$/.test(time) ? istInstant(date, time) : undefined)

export type CorrectionInput = { date: string; status: AttendanceStatus; inTime: string; outTime: string; reason: string }

export type CorrectionFields = { status: AttendanceStatus; late: boolean; minutes: number; in?: number; out?: number }

// Rejects what the rules would reject, so HR sees the reason before the write fails.
export function buildCorrection(input: CorrectionInput): { ok: true; fields: CorrectionFields } | { ok: false; error: string } {
  if (!input.reason.trim()) return { ok: false, error: 'A reason is required' }
  const inAt = instantOf(input.date, input.inTime)
  let outAt = instantOf(input.date, input.outTime)
  if (input.inTime && inAt === undefined) return { ok: false, error: 'Check the in time' }
  if (input.outTime && outAt === undefined) return { ok: false, error: 'Check the out time' }
  // An out time before the in time means the shift ended after midnight.
  if (inAt !== undefined && outAt !== undefined && outAt < inAt) outAt += 24 * 3600 * 1000
  const minutes = inAt !== undefined && outAt !== undefined ? Math.round((outAt - inAt) / 60000) : 0
  return { ok: true, fields: { status: input.status, late: input.status === 'late', minutes, ...(inAt !== undefined ? { in: inAt } : {}), ...(outAt !== undefined ? { out: outAt } : {}) } }
}

export type BoardPerson = { id: string; name: string; email?: string }
export type Board = { present: { person: BoardPerson; since: number }[]; onLeave: BoardPerson[]; notSeen: BoardPerson[]; manual: BoardPerson[] }

// Today at a glance: login staff are present once they pinged; staff without a login can only be marked by HR.
export function todayBoard(people: BoardPerson[], pings: Map<string, number>, leaveEmpIds: Set<string>, enteredEmpIds: Map<string, AttendanceStatus>): Board {
  const board: Board = { present: [], onLeave: [], notSeen: [], manual: [] }
  for (const person of people) {
    const entered = enteredEmpIds.get(person.id)
    const since = person.email ? pings.get(person.email.toLowerCase()) : undefined
    if (leaveEmpIds.has(person.id) || entered === 'leave' || entered === 'half-leave') board.onLeave.push(person)
    else if (since !== undefined) board.present.push({ person, since })
    else if (entered === 'present' || entered === 'late' || entered === 'half-day') board.present.push({ person, since: 0 })
    else if (!person.email) board.manual.push(person)
    else board.notSeen.push(person)
  }
  return board
}
