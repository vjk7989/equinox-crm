import type { HrSettings, LeaveType } from './types'
import { weekdayOf } from './attendanceLib'

const parts = (date: string) => date.split('-').map(Number) as [number, number, number]
const pad = (n: number) => String(n).padStart(2, '0')
const round2 = (n: number) => Math.round(n * 100) / 100

function* eachDate(from: string, to: string): Generator<string> {
  const [fy, fm, fd] = parts(from)
  const end = Date.UTC(...(parts(to).map((v, i) => (i === 1 ? v - 1 : v)) as [number, number, number]))
  for (let t = Date.UTC(fy, fm - 1, fd); t <= end; t += 86400000) {
    const d = new Date(t)
    yield `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
  }
}

// Weekly offs and holidays inside the range are not leave. A half day only applies to a single date.
export function countLeaveDays(from: string, to: string, halfDay: boolean, weeklyOffs: number[], holidays: string[]): number {
  if (to < from) return 0
  const off = new Set(holidays)
  let days = 0
  for (const date of eachDate(from, to)) if (!weeklyOffs.includes(weekdayOf(date)) && !off.has(date)) days += 1
  return halfDay && from === to ? days * 0.5 : days
}

export type LeaveBalance = { opening: number; carried: number; accrued: number; taken: number; balance: number }

// Leave year = calendar year. Joining on or before the 15th earns that month. Monthly types credit at the start of each month, yearly
// types credit the whole year (pro-rata from the joining month) on 1 January or at joining.
export function balance(type: LeaveType, joinDate: string, asOf: string, taken: number, opening: number): LeaveBalance {
  const [asYear, asMonth] = parts(asOf)
  const [jy, jm, jd] = parts(joinDate)
  const firstMonth = jy < asYear ? 1 : jy === asYear ? (jd <= 15 ? jm : jm + 1) : 13
  const eligible = Math.max(0, 12 - firstMonth + 1)
  const elapsed = Math.max(0, Math.min(asMonth, 12) - firstMonth + 1)
  const accrued = type.accrual === 'monthly' ? round2((type.perYear / 12) * elapsed) : eligible > 0 && elapsed > 0 ? round2((type.perYear * eligible) / 12) : 0
  const carried = Math.min(Math.max(0, opening), Math.max(0, type.carryForwardCap))
  return { opening, carried, accrued, taken, balance: round2(carried + accrued - taken) }
}

export type LeaveCheck = { ok: true } | { ok: false; error: string }

export function checkLeaveRequest(type: LeaveType, available: number, days: number): LeaveCheck {
  if (!(days > 0)) return { ok: false, error: 'The selected dates have no working days' }
  if (type.paid && days > available) return { ok: false, error: `Only ${available} day${available === 1 ? '' : 's'} of ${type.name} available` }
  return { ok: true }
}

// What carries into a new year: the previous year's closing balance up to the cap; nothing when the cap is zero.
export const carryForward = (type: LeaveType, joinDate: string, prevYearEnd: string, prevYearTaken: number, prevOpening: number): number =>
  type.carryForwardCap > 0 ? Math.max(0, Math.min(type.carryForwardCap, balance(type, joinDate, prevYearEnd, prevYearTaken, prevOpening).balance)) : 0

export const allowedDuringProbation = (typeId: string, settings: Pick<HrSettings, 'leaveTypes'>): boolean => settings.leaveTypes.find(type => type.id === typeId)?.probationAllowed === true
