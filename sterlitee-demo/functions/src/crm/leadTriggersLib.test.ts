import { describe, expect, it } from 'vitest'
import { FRESH_VISIT_DONE, REVISIT_DONE, hourStamp, isOpenTask, parseStatusRules, planLeadChange, planVisitDone } from './leadTriggersLib'

const stored = { doc: { statuses: [
  { id: 'pre-rnr', followUp: { kind: 'call', dueInHours: 24 } },
  { id: 'pre-task', followUp: { kind: 'task', dueInHours: 2.4 } },
  { id: 'bad-kind', followUp: { kind: 'visit', dueInHours: 5 } },
  { id: 'bad-hours', followUp: { kind: 'call', dueInHours: 721 } },
  { id: 'sm-lost', isFinal: true },
  { id: 'sm-sold', isFinal: true, dealDriven: true },
  { id: 'pre-fresh' },
] } }
const rules = parseStatusRules(stored)
const AT = new Date('2026-12-18T09:45:00.000Z')
const lead = { name: 'Asha', status: 'pre-rnr', exec: 'Ravi', execEmail: 'ravi@x.com', project: 'P' }

describe('parseStatusRules', () => {
  it('keeps valid follow-ups and final flags, drops invalid follow-ups', () => {
    expect(rules.find(rule => rule.id === 'pre-rnr')?.followUp).toEqual({ kind: 'call', dueInHours: 24 })
    expect(rules.find(rule => rule.id === 'pre-task')?.followUp).toEqual({ kind: 'task', dueInHours: 2 })
    expect(rules.find(rule => rule.id === 'bad-kind')?.followUp).toBeUndefined()
    expect(rules.find(rule => rule.id === 'bad-hours')?.followUp).toBeUndefined()
    expect(rules.filter(rule => rule.isFinal).map(rule => rule.id)).toEqual(['sm-lost', 'sm-sold'])
  })
  it('returns no rules for a missing document', () => {
    expect(parseStatusRules(undefined)).toEqual([])
    expect(parseStatusRules({ doc: {} })).toEqual([])
  })
})

describe('planLeadChange', () => {
  it('creates a deterministic follow-up task when the status changes to one with a follow-up', () => {
    const plan = planLeadChange({ ...lead, status: 'pre-fresh' }, lead, 'L1', rules, AT)
    expect(plan.task?.id).toBe('fu-L1-pre-rnr-2026121809')
    expect(plan.task?.data).toMatchObject({ kind: 'call', leadId: 'L1', exec: 'Ravi', execEmail: 'ravi@x.com', status: 'Open', start: '2026-12-19T09:45:00.000Z', end: '2026-12-19T10:15:00.000Z' })
    expect(planLeadChange({ ...lead, status: 'pre-fresh' }, lead, 'L1', rules, AT)).toEqual(plan)
  })
  it('creates a task for a newly created lead already in that status', () => {
    expect(planLeadChange(null, lead, 'L1', rules, AT).task).not.toBeNull()
  })
  it('does nothing when the status is unchanged, the lead is deleted or the status has no rule', () => {
    expect(planLeadChange(lead, { ...lead, name: 'Other' }, 'L1', rules, AT)).toEqual({ task: null, cancelOpenWork: false })
    expect(planLeadChange(lead, null, 'L1', rules, AT)).toEqual({ task: null, cancelOpenWork: false })
    expect(planLeadChange(lead, { ...lead, status: 'pre-fresh' }, 'L1', rules, AT)).toEqual({ task: null, cancelOpenWork: false })
    expect(planLeadChange(lead, { ...lead, status: 'unknown' }, 'L1', rules, AT)).toEqual({ task: null, cancelOpenWork: false })
  })
  it('cancels open work when the lead reaches a final status', () => {
    expect(planLeadChange(lead, { ...lead, status: 'sm-lost' }, 'L1', rules, AT)).toEqual({ task: null, cancelOpenWork: true })
  })
})

describe('planVisitDone', () => {
  const states = { Scheduled: 'open', Completed: 'done', c1: 'done', Cancelled: 'cancelled' } as const
  const visit = (status: string) => ({ leadId: 'L1', status })
  it('first done visit sets fresh-visit-done, later ones revisit-done', () => {
    expect(planVisitDone(visit('Scheduled'), visit('Completed'), states, 0, 'pre-fresh', rules)).toBe(FRESH_VISIT_DONE)
    expect(planVisitDone(visit('Scheduled'), visit('c1'), states, 1, FRESH_VISIT_DONE, rules)).toBe(REVISIT_DONE)
    expect(planVisitDone(null, visit('Completed'), states, 0, 'pre-fresh', rules)).toBe(FRESH_VISIT_DONE)
  })
  it('ignores legacy visits created by the backfill', () => {
    expect(planVisitDone(null, { leadId: 'L1', status: 'Completed', legacy: true }, states, 0, 'pre-fresh', rules)).toBeNull()
  })
  it('ignores visits that were already done, are not done, or whose lead is final or already there', () => {
    expect(planVisitDone(visit('Completed'), visit('c1'), states, 0, 'pre-fresh', rules)).toBeNull()
    expect(planVisitDone(visit('Scheduled'), visit('Cancelled'), states, 0, 'pre-fresh', rules)).toBeNull()
    expect(planVisitDone(visit('Scheduled'), null, states, 0, 'pre-fresh', rules)).toBeNull()
    expect(planVisitDone(visit('Scheduled'), visit('Completed'), states, 0, 'sm-lost', rules)).toBeNull()
    expect(planVisitDone(visit('Scheduled'), visit('Completed'), states, 0, FRESH_VISIT_DONE, rules)).toBeNull()
  })
})

describe('helpers', () => {
  it('hourStamp is yyyymmddhh in UTC', () => expect(hourStamp(AT)).toBe('2026121809'))
  it('open tasks have status Open or none', () => {
    expect(isOpenTask({ status: 'Open' })).toBe(true)
    expect(isOpenTask({})).toBe(true)
    expect(isOpenTask({ status: 'Done' })).toBe(false)
  })
})
