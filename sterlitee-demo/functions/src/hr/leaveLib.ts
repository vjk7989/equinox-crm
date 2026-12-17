import type { Employee, HrSettings, LeaveType } from './types'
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

export const COMPOFF_ID = 'compoff'

// Comp-off is built in: it has no yearly allowance, only credits earned by approved claims.
export const withCompOff = (leaveTypes: LeaveType[]): LeaveType[] =>
  leaveTypes.some(type => type.id === COMPOFF_ID) ? leaveTypes : [...leaveTypes, { id: COMPOFF_ID, name: 'Comp-off', perYear: 0, accrual: 'yearly', carryForwardCap: 0, paid: true, probationAllowed: true }]

export type LeaveRequestLike = { type?: unknown; status?: unknown; payload?: Record<string, unknown> }

const addDaysTo = (date: string, days: number): string => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10)
const leaveOf = (requests: LeaveRequestLike[], typeId: string) => requests.filter(item => item.type === 'leave' && item.status !== 'rejected' && item.payload?.leaveTypeId === typeId)
const daysOf = (items: LeaveRequestLike[]) => items.reduce((sum, item) => sum + (typeof item.payload?.days === 'number' ? item.payload.days : 0), 0)

// What the employee can still take of one leave type on `asOf`, counting pending requests as taken. Normal types carry the previous years'
// balance forward year by year from the joining year; comp-off is credits (1 day, or 0.5 for a half day) from approved claims minus comp-off
// leave, with credits lapsing `expiryDays` after the worked date (0 = never).
export function leaveAvailable(type: LeaveType, employee: Pick<Employee, 'joinDate'>, requests: LeaveRequestLike[], asOf: string, policy: { expiryDays?: number } = {}): LeaveBalance {
  const own = leaveOf(requests, type.id)
  if (type.id === COMPOFF_ID) {
    const expiry = policy.expiryDays ?? 0
    const credits = requests
      .filter(item => item.type === 'compoff' && item.status === 'approved' && typeof item.payload?.date === 'string')
      .map(item => ({ date: item.payload!.date as string, left: item.payload?.halfDay === true ? 0.5 : 1 }))
      .sort((a, b) => a.date.localeCompare(b.date))
    const total = credits.reduce((sum, credit) => sum + credit.left, 0)
    // Leave is charged to the oldest usable credit first; a credit is usable from its worked date until it lapses.
    let unmet = 0
    const leaves = own.map(item => ({ on: String(item.payload?.from ?? ''), days: typeof item.payload?.days === 'number' ? item.payload.days : 0 })).sort((a, b) => a.on.localeCompare(b.on))
    for (const leave of leaves) {
      let need = leave.days
      for (const credit of credits) {
        if (need <= 0) break
        const usable = credit.left > 0 && credit.date <= leave.on && (expiry <= 0 || leave.on <= addDaysTo(credit.date, expiry))
        if (!usable) continue
        const used = Math.min(credit.left, need)
        credit.left -= used
        need -= used
      }
      unmet += need
    }
    // Only what is still unused can lapse; a credit that was already spent does not expire again.
    const unused = credits.filter(credit => expiry <= 0 || addDaysTo(credit.date, expiry) >= asOf).reduce((sum, credit) => sum + credit.left, 0)
    return { opening: 0, carried: 0, accrued: total, taken: daysOf(own), balance: round2(unused - unmet) }
  }
  const takenIn = (year: number) => daysOf(own.filter(item => String(item.payload?.from ?? '').startsWith(String(year))))
  const year = Number(asOf.slice(0, 4))
  let opening = 0
  for (let earlier = Number(employee.joinDate.slice(0, 4)); earlier < year; earlier++) opening = carryForward(type, employee.joinDate, `${earlier}-12-31`, takenIn(earlier), opening)
  return balance(type, employee.joinDate, asOf, takenIn(year), opening)
}
