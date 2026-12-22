import { describe, expect, it } from 'vitest'
import { DEFAULT_ESCALATION, ESCALATION_WINDOW_DAYS, emailsWithRole, planEscalations, sanitizeEscalation, startMs, teamLeadEmail } from './notifyLib'

// Phase 2b edge cases for overdue follow-up escalation.
const NOW = new Date('2026-12-19T12:00:00.000Z')
const HOUR = 3_600_000
const iso = (ms: number) => new Date(ms).toISOString()
const task = (extra: Record<string, unknown> = {}, id = 't1') => ({ id, data: { status: 'Open', leadId: 'L1', execEmail: 'ravi@x.com', exec: 'Ravi', title: 'Call back', start: iso(NOW.getTime() - 6 * HOUR), ...extra } })
const lead = () => ['lead@x.com']

describe('the overdue limit', () => {
  // AC: "overdue by more than X hours" — exactly X hours is not yet more than X.
  it('exactly 4h overdue is not escalated', () => {
    expect(planEscalations([task({ start: iso(NOW.getTime() - 4 * HOUR) })], NOW, DEFAULT_ESCALATION, lead)).toEqual([])
  })
  it('4h minus 1ms is not escalated, 4h plus 1ms is', () => {
    expect(planEscalations([task({ start: iso(NOW.getTime() - 4 * HOUR + 1) })], NOW, DEFAULT_ESCALATION, lead)).toEqual([])
    expect(planEscalations([task({ start: iso(NOW.getTime() - 4 * HOUR - 1) })], NOW, DEFAULT_ESCALATION, lead)).toHaveLength(1)
  })
  it('a task in the future is never escalated', () => {
    expect(planEscalations([task({ start: iso(NOW.getTime() + HOUR) })], NOW, DEFAULT_ESCALATION, lead)).toEqual([])
  })
  it('the 14-day window: exactly 14 days is still looked at, a millisecond older is not', () => {
    const edge = NOW.getTime() - ESCALATION_WINDOW_DAYS * 86_400_000
    expect(planEscalations([task({ start: iso(edge) })], NOW, DEFAULT_ESCALATION, lead)).toHaveLength(1)
    expect(planEscalations([task({ start: iso(edge - 1) })], NOW, DEFAULT_ESCALATION, lead)).toEqual([])
  })
  it('a zone-less start is India time (fixed +05:30, no DST in June or December)', () => {
    // 12:00Z is 17:30 IST; 13:29 IST is 4h01m earlier.
    expect(planEscalations([task({ start: '2026-12-19T13:29:00' })], NOW, DEFAULT_ESCALATION, lead)).toHaveLength(1)
    expect(planEscalations([task({ start: '2026-12-19T13:31:00' })], NOW, DEFAULT_ESCALATION, lead)).toEqual([])
    expect(startMs('2026-06-19T10:00:00')).toBe(Date.parse('2026-06-19T04:30:00Z'))
    expect(startMs('2026-12-19T10:00:00')).toBe(Date.parse('2026-12-19T04:30:00Z'))
    expect(startMs('2026-12-19T10:00:00+0530')).toBe(Date.parse('2026-12-19T04:30:00Z'))
  })
  it('hoursLate is whole hours rounded down', () => {
    expect(planEscalations([task({ start: iso(NOW.getTime() - 5 * HOUR - 59 * 60_000) })], NOW, DEFAULT_ESCALATION, lead)[0].hoursLate).toBe(5)
  })
})

describe('which tasks', () => {
  it('done and cancelled are ignored; any other status, or none, counts as open', () => {
    for (const status of ['Done', 'Cancelled']) expect(planEscalations([task({ status })], NOW, DEFAULT_ESCALATION, lead)).toEqual([])
    for (const status of [undefined, 'c-review1', 'Completed']) expect(planEscalations([task({ status })], NOW, DEFAULT_ESCALATION, lead)).toHaveLength(1)
  })
  it('no lead id, blank or unreadable start are skipped', () => {
    expect(planEscalations([task({ leadId: '' }), task({ leadId: '   ' }, 't2'), task({ start: '' }, 't3'), task({ start: 'soon' }, 't4'), task({ start: null }, 't5')], NOW, DEFAULT_ESCALATION, lead)).toEqual([])
  })
  it('a task with no owner still escalates to the fallback', () => {
    const seen: string[] = []
    const plan = planEscalations([task({ execEmail: '' })], NOW, DEFAULT_ESCALATION, owner => { seen.push(owner); return ['boss@x.com'] })
    expect(seen).toEqual([''])
    expect(plan[0].recipients).toEqual(['boss@x.com'])
  })
  it('recipients are de-duplicated case-insensitively and the owner is dropped', () => {
    const plan = planEscalations([task({ execEmail: 'Ravi@X.com' })], NOW, DEFAULT_ESCALATION, () => ['Boss@x.com', 'boss@x.com', 'RAVI@x.com', ''])
    expect(plan[0].recipients).toEqual(['boss@x.com'])
    expect(plan[0].notes.map(note => note.id)).toEqual(['t1-esc-boss@x.com'])
  })
  it('one gate per task, so two tasks on the same lead each escalate once', () => {
    const plan = planEscalations([task({}, 'a'), task({}, 'b')], NOW, DEFAULT_ESCALATION, lead)
    expect(plan.map(item => item.gateId)).toEqual(['esc-a', 'esc-b'])
  })
})

describe('sanitizeEscalation', () => {
  it('clamps hours to 1..720, rounds, and defaults junk to 4', () => {
    expect(sanitizeEscalation({ afterHours: 0 }).afterHours).toBe(1)
    expect(sanitizeEscalation({ afterHours: -3 }).afterHours).toBe(1)
    expect(sanitizeEscalation({ afterHours: '4.6' }).afterHours).toBe(5)
    expect(sanitizeEscalation({ afterHours: 10_000 }).afterHours).toBe(720)
    for (const afterHours of [NaN, '', null, 'abc', undefined, Infinity]) expect(sanitizeEscalation({ afterHours }).afterHours).toBe(4)
    expect(sanitizeEscalation(null)).toEqual(DEFAULT_ESCALATION)
  })
  it('a bad fallback role becomes manager', () => {
    expect(sanitizeEscalation({ fallbackRole: 'team lead' }).fallbackRole).toBe('manager')
    expect(sanitizeEscalation({ fallbackRole: 'x'.repeat(31) }).fallbackRole).toBe('manager')
    expect(sanitizeEscalation({ fallbackRole: ' sales-head ' }).fallbackRole).toBe('sales-head')
  })
})

describe('teamLeadEmail', () => {
  it('an owner with no employee record has no team lead', () => {
    expect(teamLeadEmail('ghost@x.com', [{ id: 'e1', email: 'ravi@x.com', managerEmail: 'lead@x.com' }])).toBe('')
    expect(teamLeadEmail('', [{ id: 'e1', email: '', managerEmail: 'lead@x.com' }])).toBe('')
    expect(teamLeadEmail('ravi@x.com', [])).toBe('')
  })
  it('a manager id pointing nowhere, or at someone without email, falls back to the manager email', () => {
    expect(teamLeadEmail('ravi@x.com', [{ id: 'e1', email: 'ravi@x.com', managerEmpId: 'gone', managerEmail: 'Lead@x.com' }])).toBe('lead@x.com')
    expect(teamLeadEmail('ravi@x.com', [{ id: 'e1', email: 'ravi@x.com', managerEmpId: 'e2', managerEmail: 'lead@x.com' }, { id: 'e2' }])).toBe('lead@x.com')
  })
  it('the owner as their own manager means no team lead', () => {
    expect(teamLeadEmail('ravi@x.com', [{ id: 'e1', email: 'ravi@x.com', managerEmpId: 'e1' }])).toBe('')
  })
  it('owner email case and spaces do not matter', () => {
    expect(teamLeadEmail(' RAVI@x.com ', [{ id: 'e1', email: 'ravi@x.com', managerEmail: 'lead@x.com' }])).toBe('lead@x.com')
  })
  // Edge: a team lead who has left (HR status exited) should not be the only person told.
  it('a team lead who has exited is not returned', () => {
    const staff = [{ id: 'e1', email: 'ravi@x.com', managerEmpId: 'e2' }, { id: 'e2', email: 'lead@x.com', status: 'exited' }] as Parameters<typeof teamLeadEmail>[1]
    expect(teamLeadEmail('ravi@x.com', staff)).toBe('')
  })
})

describe('emailsWithRole', () => {
  const access = (users: unknown[], extra: Record<string, unknown> = {}) => ({ doc: { users, ...extra } })
  it('only Active people with the role; overrides can deactivate or promote', () => {
    const doc = access([
      { email: 'a@x.com', roleId: 'manager', status: 'Active' },
      { email: 'b@x.com', roleId: 'manager', status: 'Inactive' },
      { email: 'c@x.com', roleId: 'manager', status: 'Active' },
      { email: 'd@x.com', roleId: 'executive', status: 'Active' },
    ], { overrides: { 'c@x.com': { status: 'Inactive' }, 'd@x.com': { roleId: 'manager' } } })
    expect(emailsWithRole(doc, 'manager')).toEqual(['a@x.com', 'd@x.com'])
  })
  it('removed people, blank emails and duplicates are dropped; junk docs give []', () => {
    const doc = access([{ email: 'A@x.com', roleId: 'manager', status: 'Active' }, { email: 'a@x.com', roleId: 'manager', status: 'Active' }, { email: '', roleId: 'manager', status: 'Active' }, { email: 'r@x.com', roleId: 'manager', status: 'Active' }, null], { removed: ['R@x.com'] })
    expect(emailsWithRole(doc, 'manager')).toEqual(['a@x.com'])
    expect(emailsWithRole(null, 'manager')).toEqual([])
    expect(emailsWithRole({ doc: { users: 'x' } }, 'manager')).toEqual([])
  })
  it('no one with the fallback role means nobody is told', () => {
    expect(planEscalations([task()], NOW, DEFAULT_ESCALATION, () => emailsWithRole(access([]), 'manager'))).toEqual([])
  })
})
