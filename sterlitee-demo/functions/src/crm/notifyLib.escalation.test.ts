import { describe, expect, it } from 'vitest'
import { DEFAULT_ESCALATION, emailsWithRole, planEscalations, sanitizeEscalation, teamLeadEmail } from './notifyLib'

const NOW = new Date('2026-12-19T12:00:00.000Z')
const task = (extra: Record<string, unknown> = {}) => ({ id: 't1', data: { status: 'Open', leadId: 'L1', execEmail: 'Ravi@x.com', exec: 'Ravi', title: 'Call: Asha', start: '2026-12-19T06:00:00.000Z', ...extra } })

describe('planEscalations', () => {
  it('notifies the recipients once per task with a fixed gate id', () => {
    const [plan] = planEscalations([task()], NOW, DEFAULT_ESCALATION, () => ['lead@x.com'])
    expect(plan.gateId).toBe('esc-t1')
    expect(plan.notes).toEqual([{ id: 't1-esc-lead@x.com', data: { toEmail: 'lead@x.com', kind: 'followup_escalated', leadId: 'L1', title: 'Overdue 6h: Call: Asha (Ravi)', at: NOW.toISOString(), read: false } }])
    expect(planEscalations([task()], new Date(NOW.getTime() + 900_000), DEFAULT_ESCALATION, () => ['lead@x.com'])[0].notes[0].id).toBe(plan.notes[0].id)
  })
  it('waits until the task is overdue by more than the limit', () => {
    expect(planEscalations([task({ start: '2026-12-19T08:30:00.000Z' })], NOW, DEFAULT_ESCALATION, () => ['lead@x.com'])).toEqual([])
    expect(planEscalations([task({ start: '2026-12-19T07:59:00.000Z' })], NOW, DEFAULT_ESCALATION, () => ['lead@x.com'])).toHaveLength(1)
    expect(planEscalations([task({ start: '2026-12-19T07:59:00.000Z' })], NOW, { ...DEFAULT_ESCALATION, afterHours: 8 }, () => ['lead@x.com'])).toEqual([])
  })
  it('skips closed tasks, disabled escalation, no recipients, the owner themself and very old tasks', () => {
    expect(planEscalations([task({ status: 'Done' })], NOW, DEFAULT_ESCALATION, () => ['a@x.com'])).toEqual([])
    expect(planEscalations([task()], NOW, { ...DEFAULT_ESCALATION, enabled: false }, () => ['a@x.com'])).toEqual([])
    expect(planEscalations([task()], NOW, DEFAULT_ESCALATION, () => [])).toEqual([])
    expect(planEscalations([task()], NOW, DEFAULT_ESCALATION, () => ['ravi@x.com'])).toEqual([])
    expect(planEscalations([task({ start: '2026-11-01T00:00:00.000Z' })], NOW, DEFAULT_ESCALATION, () => ['a@x.com'])).toEqual([])
  })
})

describe('teamLeadEmail', () => {
  const staff = [{ id: 'e1', email: 'ravi@x.com', managerEmpId: 'e2' }, { id: 'e2', email: 'lead@x.com' }, { id: 'e3', email: 'meera@x.com', managerEmail: 'Boss@x.com' }]
  it('follows the HR reporting line by id, then by email', () => {
    expect(teamLeadEmail('Ravi@x.com', staff)).toBe('lead@x.com')
    expect(teamLeadEmail('meera@x.com', staff)).toBe('boss@x.com')
  })
  it('is empty with no reporting line or an unknown person', () => {
    expect(teamLeadEmail('lead@x.com', staff)).toBe('')
    expect(teamLeadEmail('nobody@x.com', staff)).toBe('')
  })
})

describe('emailsWithRole and sanitizeEscalation', () => {
  it('lists active people holding the role, honouring overrides and removals', () => {
    const access = { doc: { users: [{ email: 'a@x.com', roleId: 'manager', status: 'Active' }, { email: 'b@x.com', roleId: 'executive', status: 'Active' }, { email: 'c@x.com', roleId: 'manager', status: 'Inactive' }, { email: 'd@x.com', roleId: 'manager', status: 'Active' }], overrides: { 'b@x.com': { roleId: 'manager' } }, removed: ['d@x.com'] } }
    expect(emailsWithRole(access, 'manager')).toEqual(['a@x.com', 'b@x.com'])
  })
  it('defaults to 4 hours and the manager role, clamping bad values', () => {
    expect(sanitizeEscalation(undefined)).toEqual({ enabled: true, afterHours: 4, fallbackRole: 'manager' })
    expect(sanitizeEscalation({ afterHours: 9999, fallbackRole: 'bad role' })).toEqual({ enabled: true, afterHours: 720, fallbackRole: 'manager' })
    expect(sanitizeEscalation({ afterHours: 0, enabled: false, fallbackRole: 'sales-lead' })).toEqual({ enabled: false, afterHours: 1, fallbackRole: 'sales-lead' })
  })
})
