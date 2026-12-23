import { describe, expect, it } from 'vitest'
import { forecast, hasCycle, keepSettings, lateActivities, mayView, reportOpen, sanitizeConSettings, summarise, type Activity } from './constructionLib'
import { runDelayAlerts } from './alerts'

const act = (id: string, plannedStart: string, plannedEnd: string, extra: Partial<Activity> = {}): Activity =>
  ({ id, name: id, plannedStart, plannedEnd, actualStart: '', actualEnd: '', progress: 0, dependsOn: [], contractorId: '', cancelled: false, ...extra })

describe('construction rules', () => {
  const plan = [
    act('slab', '2026-12-01', '2026-12-10', { actualStart: '2026-12-01', progress: 50 }),
    act('walls', '2026-12-11', '2026-12-15', { dependsOn: ['slab'] }),
  ]
  it('forecasts started work from what is left, and pushes what depends on it', () => {
    const ahead = forecast(plan, '2026-12-22')
    expect(ahead.slab).toEqual({ start: '2026-12-01', end: '2026-12-26', delayDays: 16 })
    expect(ahead.walls).toEqual({ start: '2026-12-27', end: '2026-12-31', delayDays: 16 })
    expect(summarise(plan, '2026-12-22')).toMatchObject({ progress: 33, plannedEnd: '2026-12-15', forecastEnd: '2026-12-31', delayDays: 16 })
    expect(lateActivities(plan, '2026-12-22', 3).map(row => row.id)).toEqual(['slab', 'walls'])
    expect(lateActivities(plan, '2026-12-22', 0)).toEqual([])
  })
  it('sees activities that wait on each other', () => {
    expect(hasCycle([{ id: 'a', dependsOn: ['b'] }, { id: 'b', dependsOn: ['a'] }])).toBe(true)
    expect(hasCycle(plan)).toBe(false)
  })
  it('is admin only until roles are set, and limits late reports', () => {
    const settings = sanitizeConSettings(undefined)
    expect(mayView({ isAdmin: false, role: 'manager' }, settings)).toBe(false)
    expect([reportOpen('2026-12-20', '2026-12-22', 2, false), reportOpen('2026-12-19', '2026-12-22', 2, false), reportOpen('2026-12-19', '2026-12-22', 2, true), reportOpen('2026-12-23', '2026-12-22', 2, true)])
      .toEqual([true, false, true, false])
  })
  it('keeps a removed checklist point, switched off', () => {
    const before = sanitizeConSettings(undefined)
    const after = keepSettings(sanitizeConSettings({ checklists: [{ ...before.checklists[0], points: before.checklists[0].points.slice(1) }] }), before)
    expect(after.checklists[0].points.filter(point => !point.active)).toHaveLength(1)
  })
  it('never throws into the daily job that calls it', async () => {
    await expect(runDelayAlerts({ doc: () => { throw new Error('down') } } as never, new Date())).resolves.toBe(0)
  })
})
