import type { AttendanceDay, Shift } from './types'

const MINUTE = 60000
const DAY = 86400000
const IST_OFFSET = 330 * MINUTE

export type Presence = { firstSeen?: number; lastSeen?: number } | null
export type LeaveCover = { half: boolean; paid: boolean } | null
export type DeriveInput = { date: string; shift: Shift; presence: Presence; leave: LeaveCover; holiday: boolean; existing?: AttendanceDay | null }

const parts = (date: string) => date.split('-').map(Number) as [number, number, number]

// Epoch ms of an IST wall-clock time ('HH:MM') on an IST calendar date; India has no daylight saving.
export function istInstant(date: string, time: string): number {
  const [y, m, d] = parts(date)
  const [h, min] = time.split(':').map(Number)
  return Date.UTC(y, m - 1, d, h, min) - IST_OFFSET
}

export const weekdayOf = (date: string): number => {
  const [y, m, d] = parts(date)
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay()
}

// A shift belongs to the date it starts on; one that ends earlier than it starts finishes the next morning.
export function shiftWindow(date: string, shift: Shift): { start: number; end: number } {
  const start = istInstant(date, shift.start)
  const end = istInstant(date, shift.end)
  return { start, end: end > start ? end : end + DAY }
}

const day = (date: string, status: AttendanceDay['status'], paid: number, extra: Partial<AttendanceDay> = {}): AttendanceDay => ({ date, status, minutes: 0, late: false, paid, source: 'auto', ...extra })

// Corrected or locked days are never recomputed. Order: weekly off, holiday, full leave, then presence.
export function deriveDay({ date, shift, presence, leave, holiday, existing }: DeriveInput): AttendanceDay {
  if (existing && (existing.locked || existing.correction)) return existing
  if (shift.weeklyOffs.includes(weekdayOf(date))) return day(date, 'weekly-off', 1)
  if (holiday) return day(date, 'holiday', 1)
  if (leave && !leave.half) return day(date, 'leave', leave.paid ? 1 : 0)
  const first = presence?.firstSeen
  const last = presence?.lastSeen
  const worked = first !== undefined && last !== undefined && last >= first ? Math.round((last - first) / MINUTE) : 0
  const seen = first !== undefined ? { in: first, ...(last !== undefined ? { out: last } : {}) } : {}
  const late = first !== undefined && first > shiftWindow(date, shift).start + shift.graceMinutes * MINUTE
  if (leave) {
    const leaveHalf = leave.paid ? 0.5 : 0
    return day(date, 'half-leave', leaveHalf + (worked >= shift.halfDayMinutes ? 0.5 : 0), { ...seen, minutes: worked, late })
  }
  if (worked >= shift.fullDayMinutes) return day(date, late ? 'late' : 'present', 1, { ...seen, minutes: worked, late })
  if (worked >= shift.halfDayMinutes) return day(date, 'half-day', 0.5, { ...seen, minutes: worked, late })
  return day(date, 'absent', 0, { ...seen, minutes: worked, late })
}

export type MonthSummary = { calendarDays: number; paidDays: number; lopDays: number; presentDays: number; halfDays: number; absentDays: number; leaveDays: number; holidays: number; weeklyOffs: number; lateCount: number; lateDeduction: number }

// LOP runs on calendar days: weekly offs and holidays are paid, every missing paid fraction is loss of pay.
export function summariseMonth(days: AttendanceDay[], shift: Pick<Shift, 'latesPerHalfDay'>): MonthSummary {
  const count = (...statuses: AttendanceDay['status'][]) => days.filter(item => statuses.includes(item.status)).length
  const lateCount = days.filter(item => item.late && (item.status === 'late' || item.status === 'half-day')).length
  const per = shift.latesPerHalfDay ?? 0
  const lateDeduction = per > 0 ? Math.floor(lateCount / per) * 0.5 : 0
  const paid = days.reduce((sum, item) => sum + item.paid, 0)
  const paidDays = Math.max(0, paid - lateDeduction)
  return { calendarDays: days.length, paidDays, lopDays: days.length - paidDays, presentDays: count('present', 'late'), halfDays: count('half-day', 'half-leave'), absentDays: count('absent'), leaveDays: count('leave', 'half-leave'), holidays: count('holiday'), weeklyOffs: count('weekly-off'), lateCount, lateDeduction }
}
