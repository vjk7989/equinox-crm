import { describe, expect, it } from 'vitest'
import { planLeadChange, staggerDue, type StatusRule } from './leadTriggersLib'
import { DEFAULT_FOLLOW_UP_WINDOW, DEFAULT_SCHEDULING, sanitizeFollowUpWindow, sanitizeScheduling } from './schedulingLib'

const rules: StatusRule[] = [{ id: 'pre-rnr', isFinal: false, followUp: { kind: 'call', dueInHours: 24 } }]
// IST wall-clock minutes of day
const istMinutes = (iso: string) => { const date = new Date(new Date(iso).getTime() + 330 * 60_000); return date.getUTCHours() * 60 + date.getUTCMinutes() }
const at = new Date('2026-12-18T05:05:18.000Z')
const dueFor = (leadId: string, when = at) => String(planLeadChange({ status: 'x' }, { status: 'pre-rnr', name: 'N' }, leadId, rules, when).task?.data.start)

describe('follow-up stagger', () => {
  it('spreads 30 leads changed in the same second over >= 10 due times, all inside 10:00-18:00 IST', () => {
    const dues = Array.from({ length: 30 }, (_, index) => dueFor(`L-RP-${(index * 7919).toString(16).padStart(10, '0')}`))
    expect(new Set(dues).size).toBeGreaterThanOrEqual(10)
    for (const due of dues) { const minutes = istMinutes(due); expect(minutes).toBeGreaterThanOrEqual(600); expect(minutes).toBeLessThan(1080) }
  })
  it('is deterministic', () => {
    expect(dueFor('L-1')).toBe(dueFor('L-1'))
    expect(planLeadChange(null, { status: 'pre-rnr' }, 'L-1', rules, at)).toEqual(planLeadChange(null, { status: 'pre-rnr' }, 'L-1', rules, at))
  })
  it('moves a night-time or early-morning due into the next window start (+ slot offset)', () => {
    const night = staggerDue(new Date('2026-12-18T18:00:00Z'), 'L-1') // 23:30 IST on the 18th
    expect(night.toISOString().startsWith('2026-12-19')).toBe(true)
    expect(istMinutes(night.toISOString())).toBeGreaterThanOrEqual(600)
    const early = staggerDue(new Date('2026-12-18T01:00:00Z'), 'L-1') // 06:30 IST same day
    expect(early.toISOString().startsWith('2026-12-18')).toBe(true)
    expect(istMinutes(early.toISOString())).toBeGreaterThanOrEqual(600)
  })
  it('rolls over the window end into the next day', () => {
    for (let index = 0; index < 60; index++) {
      const out = staggerDue(new Date('2026-12-18T12:05:00Z'), `L-${index}`) // 17:35 IST
      const minutes = istMinutes(out.toISOString())
      expect(minutes).toBeGreaterThanOrEqual(600)
      expect(minutes).toBeLessThan(1080)
    }
  })
  it('a bad or missing window falls back to the defaults', () => {
    expect(sanitizeFollowUpWindow(undefined)).toEqual(DEFAULT_FOLLOW_UP_WINDOW)
    expect(sanitizeFollowUpWindow({ startHour: 18, endHour: 10, slotMinutes: 20 })).toEqual(DEFAULT_FOLLOW_UP_WINDOW)
    expect(sanitizeFollowUpWindow({ startHour: 9, endHour: 17 })).toEqual(DEFAULT_FOLLOW_UP_WINDOW)
    expect(sanitizeFollowUpWindow({ startHour: 9, endHour: 17, slotMinutes: 30 })).toEqual({ startHour: 9, endHour: 17, slotMinutes: 30 })
    expect(sanitizeScheduling({}).followUpWindow).toEqual(DEFAULT_SCHEDULING.followUpWindow)
  })
})
