import { describe, expect, it } from 'vitest'
import { buildPlan, slotsFor, windowFrom } from '../m13-task-respread.mjs'

const NOW = new Date('2026-12-20T04:00:00.000Z') // Sunday 09:30 IST
const task = (id, extra = {}) => ({ id, data: { status: 'Open', backfilled: true, execEmail: 'a@x.com', start: '2026-12-18T05:30:00.000Z', end: '2026-12-18T06:00:00.000Z', ...extra } })
const istDay = iso => new Date(new Date(iso).getTime() + 330 * 60_000)

describe('m13 slotsFor', () => {
  it('skips Sunday, max 12 a day, inside 10:00-18:00 IST, 20-minute steps', () => {
    const slots = slotsFor(30, NOW)
    expect(slots).toHaveLength(30)
    const perDay = {}
    for (const slot of slots) {
      const local = istDay(slot.toISOString())
      expect(local.getUTCDay()).not.toBe(0)
      const minutes = local.getUTCHours() * 60 + local.getUTCMinutes()
      expect(minutes).toBeGreaterThanOrEqual(600)
      expect(minutes).toBeLessThan(1080)
      const key = local.toISOString().slice(0, 10)
      perDay[key] = (perDay[key] ?? 0) + 1
    }
    expect(Math.max(...Object.values(perDay))).toBe(12)
    expect(new Set(slots.map(s => s.getTime())).size).toBe(30)
  })
  it('today only offers slots still in the future', () => {
    const slots = slotsFor(3, new Date('2026-12-21T05:00:00.000Z')) // Mon 10:30 IST
    expect(slots[0].toISOString()).toBe('2026-12-21T05:10:00.000Z')
  })
})

describe('m13 buildPlan', () => {
  it('moves only Open, backfilled, overdue tasks; Done and future ones are untouched', () => {
    const tasks = [task('a'), task('b'), task('c', { status: 'Done' }), task('d', { backfilled: false }), task('e', { start: '2027-01-01T05:30:00.000Z' }), task('f', { execEmail: 'b@x.com' })]
    const { report, writes } = buildPlan({ tasks, crmSettings: null }, NOW)
    expect(report.moved.map(m => m.id).sort()).toEqual(['a', 'b', 'f'])
    expect(writes).toHaveLength(3)
    expect(writes.every(w => w.updateMask.fieldPaths.join() === 'start,end,updatedBy')).toBe(true)
    expect(report.execs).toBe(2)
  })
  it('keeps at most 12 per exec per day and a re-run finds nothing overdue', () => {
    const tasks = Array.from({ length: 45 }, (_, i) => task(`t${String(i).padStart(2, '0')}`))
    const { report } = buildPlan({ tasks, crmSettings: null }, NOW)
    for (const days of Object.values(report.perExecPerDay)) expect(Math.max(...Object.values(days))).toBeLessThanOrEqual(12)
    const moved = report.moved.map(m => ({ id: m.id, data: { status: 'Open', backfilled: true, execEmail: 'a@x.com', start: m.start, end: m.start } }))
    expect(buildPlan({ tasks: moved, crmSettings: null }, NOW).writes).toHaveLength(0)
  })
  it('reads the admin window, falling back to defaults when bad', () => {
    expect(windowFrom({ followUpWindow: { startHour: 9, endHour: 13, slotMinutes: 30 } })).toEqual({ startHour: 9, endHour: 13, slotMinutes: 30 })
    expect(windowFrom({ followUpWindow: { startHour: 20, endHour: 13, slotMinutes: 30 } })).toEqual({ startHour: 10, endHour: 18, slotMinutes: 20 })
    expect(windowFrom(undefined)).toEqual({ startHour: 10, endHour: 18, slotMinutes: 20 })
  })
})
