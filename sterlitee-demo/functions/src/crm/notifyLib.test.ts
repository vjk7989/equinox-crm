import { describe, expect, it } from 'vitest'
import { planAssignment, planDueTasks, startMs } from './notifyLib'

const AT = new Date('2026-12-18T09:45:00.000Z')

describe('planAssignment', () => {
  it('notifies the new owner on create and on reassignment, with a deterministic id', () => {
    const created = planAssignment(null, { name: 'Asha', execEmail: 'Ravi@X.com' }, 'L1', AT)
    expect(created).toEqual({ id: 'L1-assign-ravi@x.com-2026121809', data: { toEmail: 'ravi@x.com', kind: 'lead_assigned', leadId: 'L1', title: 'New lead assigned: Asha', at: AT.toISOString(), read: false } })
    expect(planAssignment({ execEmail: 'a@x.com' }, { execEmail: 'ravi@x.com' }, 'L1', AT)?.data.toEmail).toBe('ravi@x.com')
    expect(planAssignment(null, { name: 'Asha', execEmail: 'ravi@x.com' }, 'L1', AT)?.id).toBe(planAssignment(null, { name: 'Asha', execEmail: 'ravi@x.com' }, 'L1', AT)?.id)
  })
  it('does nothing without a change, an owner, or a document', () => {
    expect(planAssignment({ execEmail: 'ravi@x.com' }, { execEmail: 'RAVI@x.com', name: 'n' }, 'L1', AT)).toBeNull()
    expect(planAssignment(null, { name: 'Asha', execEmail: '' }, 'L1', AT)).toBeNull()
    expect(planAssignment({ execEmail: 'ravi@x.com' }, null, 'L1', AT)).toBeNull()
  })
})

describe('planDueTasks', () => {
  const task = (id: string, extra: Record<string, unknown> = {}) => ({ id, data: { title: 'Call: Asha', leadId: 'L1', execEmail: 'ravi@x.com', status: 'Open', start: '2026-12-18T09:50:00.000Z', ...extra } })
  it('notifies open tasks starting within the next 15 minutes, once per task id', () => {
    const planned = planDueTasks([task('T1'), task('T2', { start: '2026-12-18T10:00:00.000Z' }), task('T3', { start: '2026-12-18T09:44:00.000Z' }), task('T4', { status: 'Done' }), task('T5', { execEmail: '' })], AT)
    expect(planned.map(note => note.id)).toEqual(['T1-due'])
    expect(planned[0].data).toMatchObject({ toEmail: 'ravi@x.com', kind: 'task_due', leadId: 'L1', title: 'Call: Asha', read: false })
  })
  it('reads zone-less starts as India time', () => {
    expect(startMs('2026-12-18T15:20')).toBe(Date.parse('2026-12-18T09:50:00.000Z'))
    expect(planDueTasks([task('T1', { start: '2026-12-18T15:20' })], AT)).toHaveLength(1)
  })
})
