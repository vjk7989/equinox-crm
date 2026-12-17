import { describe, expect, it } from 'vitest'
import { buildCorrection, CORRECTION_STATUSES, instantOf, todayBoard, type BoardPerson } from './attendanceGrid'
import type { AttendanceStatus } from '../../functions/src/hr/types'

const DATE = '2026-12-14'

describe('instantOf', () => {
  it('09:30 IST -> 04:00 UTC', () => {
    expect(new Date(instantOf(DATE, '09:30') as number).toISOString()).toBe('2026-12-14T04:00:00.000Z')
  })

  it.each(['', '9:30', '24:00', '12:60', 'ab:cd'])('%p -> undefined', time => {
    expect(instantOf(DATE, time)).toBeUndefined()
  })

  it('accepts the 00:00 and 23:59 boundaries', () => {
    expect(instantOf(DATE, '00:00')).toBeDefined()
    expect(instantOf(DATE, '23:59')).toBeDefined()
  })
})

describe('buildCorrection', () => {
  const base = { date: DATE, status: 'present' as AttendanceStatus, inTime: '09:30', outTime: '18:30', reason: 'Biometric down' }

  it('lists every attendance status for correction', () => {
    expect(CORRECTION_STATUSES).toHaveLength(8)
  })

  it('09:30-18:30 -> 540 minutes with in/out instants', () => {
    const result = buildCorrection(base)
    expect(result).toEqual({ ok: true, fields: { status: 'present', late: false, minutes: 540, in: instantOf(DATE, '09:30'), out: instantOf(DATE, '18:30') } })
  })

  it('a reason is required (blank or spaces)', () => {
    expect(buildCorrection({ ...base, reason: '' })).toEqual({ ok: false, error: 'A reason is required' })
    expect(buildCorrection({ ...base, reason: '   ' })).toEqual({ ok: false, error: 'A reason is required' })
  })

  it('a malformed in or out time is rejected', () => {
    expect(buildCorrection({ ...base, inTime: '9:30' })).toEqual({ ok: false, error: 'Check the in time' })
    expect(buildCorrection({ ...base, outTime: '25:00' })).toEqual({ ok: false, error: 'Check the out time' })
  })

  it('an out time before the in time crosses midnight: 22:00-06:00 = 480 minutes', () => {
    const result = buildCorrection({ ...base, inTime: '22:00', outTime: '06:00' })
    if (!result.ok) throw new Error(result.error)
    expect(result.fields.minutes).toBe(480)
    expect(result.fields.out! - result.fields.in!).toBe(480 * 60000)
  })

  it('status late sets the late flag', () => {
    const result = buildCorrection({ ...base, status: 'late' })
    expect(result.ok && result.fields.late).toBe(true)
  })

  it('blank times give 0 minutes and no in/out (e.g. marking leave)', () => {
    expect(buildCorrection({ ...base, status: 'leave', inTime: '', outTime: '' })).toEqual({ ok: true, fields: { status: 'leave', late: false, minutes: 0 } })
  })

  it('only an in time gives 0 minutes with in set', () => {
    const result = buildCorrection({ ...base, outTime: '' })
    expect(result.ok && result.fields).toEqual({ status: 'present', late: false, minutes: 0, in: instantOf(DATE, '09:30') })
  })
})

describe('todayBoard', () => {
  const ravi: BoardPerson = { id: 'E1', name: 'Ravi', email: 'Ravi@Sterlitee.com' }
  const asha: BoardPerson = { id: 'E2', name: 'Asha', email: 'asha@sterlitee.com' }
  const guard: BoardPerson = { id: 'E3', name: 'Guard' }
  const dev: BoardPerson = { id: 'E4', name: 'Dev', email: 'dev@sterlitee.com' }

  it('sorts people into present (by ping), on leave, not seen and manual', () => {
    const board = todayBoard([ravi, asha, guard, dev], new Map([['ravi@sterlitee.com', 111]]), new Set(['E2']), new Map())
    expect(board).toEqual({ present: [{ person: ravi, since: 111 }], onLeave: [asha], notSeen: [dev], manual: [guard] })
  })

  it('leave beats a ping', () => {
    const board = todayBoard([ravi], new Map([['ravi@sterlitee.com', 111]]), new Set(['E1']), new Map())
    expect(board.onLeave).toEqual([ravi])
    expect(board.present).toEqual([])
  })

  it('an HR-entered leave or half-leave puts the person on leave', () => {
    const board = todayBoard([guard, dev], new Map(), new Set(), new Map<string, AttendanceStatus>([['E3', 'half-leave'], ['E4', 'leave']]))
    expect(board.onLeave).toEqual([guard, dev])
  })

  it('an HR-entered present/late/half-day without a ping is present since 0', () => {
    const board = todayBoard([guard, dev], new Map(), new Set(), new Map<string, AttendanceStatus>([['E3', 'present'], ['E4', 'half-day']]))
    expect(board.present).toEqual([{ person: guard, since: 0 }, { person: dev, since: 0 }])
  })

  it('an HR-entered absent leaves a no-login person in manual', () => {
    expect(todayBoard([guard], new Map(), new Set(), new Map<string, AttendanceStatus>([['E3', 'absent']])).manual).toEqual([guard])
  })

  it('nobody -> empty board', () => {
    expect(todayBoard([], new Map(), new Set(), new Map())).toEqual({ present: [], onLeave: [], notSeen: [], manual: [] })
  })
})
