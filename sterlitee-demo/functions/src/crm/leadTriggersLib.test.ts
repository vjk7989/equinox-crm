import { describe, expect, it } from 'vitest'
import { FRESH_VISIT_DONE, REVISIT_DONE, hourStamp, isOpenTask, parseStatusRules, planLeadChange, planVisitDone, DEFAULT_TRACKED_FIELDS, isContactActivity, planFieldChanges, planFirstSource, planLastContact, sanitizeHistory, changeBody, REVERT_MARK, planCustomRevert, revertBody } from './leadTriggersLib'
import type { FieldDef } from './customFieldsLib'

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
    expect(plan.task?.data).toMatchObject({ kind: 'call', leadId: 'L1', exec: 'Ravi', execEmail: 'ravi@x.com', status: 'Open', start: '2026-12-21T11:50:00.000Z', end: '2026-12-21T12:20:00.000Z' })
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

describe('first source stamp', () => {
  const at = new Date('2026-12-19T10:00:00Z')
  it.each([
    ['a string', '2024-01-05T08:00:00Z', '2024-01-05T08:00:00.000Z'],
    ['a Timestamp', { toDate: () => new Date('2024-01-05T08:00:00Z') }, '2024-01-05T08:00:00.000Z'],
    ['in the future', '2999-01-01T00:00:00Z', ''],
    ['unreadable', 'yesterday', ''],
    ['an invalid Timestamp', { toDate: () => new Date('x') }, ''],
    ['missing', null, ''],
  ])('dates an old lead from its creation: %s', (_name, created, expected) => {
    expect(planFirstSource({ source: 'Meta', created }, at)).toEqual({ firstSource: 'Meta', firstSourceAt: expected || at.toISOString() })
  })
  it('stamps from source when absent', () => expect(planFirstSource({ source: ' Website ' }, at)).toEqual({ firstSource: 'Website', firstSourceAt: at.toISOString() }))
  it('never restamps (no write loop)', () => expect(planFirstSource({ source: 'Meta', firstSource: 'Website' }, at)).toBeNull())
  it.each([null, {}, { source: '' }, { source: 5 }])('nothing to stamp for %p', after => expect(planFirstSource(after, at)).toBeNull())
})

describe('field change history', () => {
  const at = new Date('2026-12-19T10:00:00Z')
  const run = (before: Record<string, unknown> | null, after: Record<string, unknown> | null, tracked = DEFAULT_TRACKED_FIELDS) => planFieldChanges(before, after, tracked, 'a@x.com', at)
  it('one entry per changed tracked field with from/to/by/at', () => {
    expect(run({ exec: 'A', city: 'X', name: 'n' }, { exec: 'B', city: 'X', name: 'm' })).toEqual([{ field: 'exec', from: 'A', to: 'B', by: 'a@x.com', at: at.toISOString() }])
  })
  it('no entries when nothing tracked changed, on create or on delete', () => {
    expect(run({ status: 'a' }, { status: 'b' })).toEqual([])
    expect(run(null, { exec: 'A' })).toEqual([])
    expect(run({ exec: 'A' }, null)).toEqual([])
  })
  it('empty and missing are the same value', () => expect(run({ city: '' }, {})).toEqual([]))
  it('tracks custom fields by path, including arrays', () => {
    expect(run({ custom: { fundingSource: 'Self' } }, { custom: { fundingSource: 'Loan' } }, ['custom.fundingSource']).map(c => [c.from, c.to])).toEqual([['Self', 'Loan']])
    expect(run({ custom: { t: ['a'] } }, { custom: { t: ['a'] } }, ['custom.t'])).toEqual([])
    expect(run({}, { custom: { t: 1 } }, ['custom.t'])[0]).toMatchObject({ from: null, to: 1 })
  })
  it('body is readable', () => expect(changeBody({ field: 'exec', from: null, to: 'B', by: 'x', at: '' })).toBe('exec changed: empty -> B'))
  it('sanitizeHistory: defaults when absent, own list when array, bad names dropped', () => {
    expect(sanitizeHistory(undefined).trackedFields).toEqual(DEFAULT_TRACKED_FIELDS)
    expect(sanitizeHistory({ trackedFields: [] }).trackedFields).toEqual([])
    expect(sanitizeHistory({ trackedFields: ['exec', 'exec', 'custom.a', 'bad field', 5, 'a.b.c'] }).trackedFields).toEqual(['exec', 'custom.a'])
  })
})

describe('last contact', () => {
  const call = { kind: 'call', at: '2026-12-19T10:00:00.000Z', author_email: 'raj@x.com' }
  it('calls, notes and meetings by people count', () => {
    for (const kind of ['call', 'note', 'meeting']) expect(isContactActivity({ ...call, kind })).toBe(true)
  })
  it('system entries, status changes and integration intake notes do not', () => {
    expect(isContactActivity({ ...call, kind: 'system' })).toBe(false)
    expect(isContactActivity({ ...call, kind: 'status' })).toBe(false)
    expect(isContactActivity({ ...call, kind: 'note', author_email: 'website@sterlitee.com' })).toBe(false)
    expect(isContactActivity({ ...call, kind: 'call', author_email: 'mcube@sterlitee.com' })).toBe(true)
    expect(isContactActivity({ kind: 'call' })).toBe(false)
  })
  it('returns the time only when it is later than the stored one', () => {
    expect(planLastContact(call, undefined)).toBe(call.at)
    expect(planLastContact(call, '2026-12-18T00:00:00.000Z')).toBe(call.at)
    expect(planLastContact(call, call.at)).toBeNull()
    expect(planLastContact(call, '2026-12-20T00:00:00.000Z')).toBeNull()
  })
})

describe('custom value revert (per-field edit roles)', () => {
  const field = (id: string, over: Partial<FieldDef> = {}): FieldDef => ({ id, entity: 'leads', label: id.toUpperCase(), type: 'text', required: false, order: 0, section: '', viewRoles: [], editRoles: [], showInList: false, filterable: false, active: true, ...over })
  const defs = [field('open'), field('locked', { editRoles: ['manager'] }), field('off', { active: false })]
  const run = (before: Record<string, unknown>, after: Record<string, unknown>, role: string, d = defs) => planCustomRevert({ custom: before }, { custom: after, updatedBy: 'x@y.com' }, d, role)
  it('restores a restricted field changed by a role that cannot edit it', () => {
    expect(run({ locked: 'a' }, { locked: 'b' }, 'executive')).toEqual([{ key: 'locked', value: 'a', label: 'LOCKED' }])
  })
  it('allows the permitted role, admin, and unrestricted fields', () => {
    expect(run({ locked: 'a' }, { locked: 'b' }, 'manager')).toEqual([])
    expect(run({ locked: 'a' }, { locked: 'b' }, 'admin')).toEqual([])
    expect(run({ open: 'a' }, { open: 'b' }, 'executive')).toEqual([])
  })
  it('unknown role (missing updatedBy) may not touch restricted fields but may touch open ones', () => {
    expect(run({ locked: 'a', open: 'a' }, { locked: 'b', open: 'b' }, '').map(r => r.key)).toEqual(['locked'])
  })
  it('inactive and unknown fields are always restored, an added key is removed again (value undefined)', () => {
    const out = run({}, { off: 'x', ghost: 1 }, 'admin')
    expect(out.map(r => [r.key, r.value])).toEqual([['off', undefined], ['ghost', undefined]])
    expect(out[1].label).toBe('ghost')
  })
  it('a removed key is restored; unchanged keys and missing custom are ignored', () => {
    expect(run({ locked: 'a' }, {}, 'executive')[0].value).toBe('a')
    expect(run({ locked: 'a' }, { locked: 'a' }, 'executive')).toEqual([])
    expect(planCustomRevert({}, { updatedBy: 'x' }, defs, 'executive')).toEqual([])
  })
  it('no loop: the revert write is recognised, creates and deletes are ignored', () => {
    expect(planCustomRevert({ custom: { locked: 'b' } }, { custom: { locked: 'a' }, updatedBy: REVERT_MARK }, defs, 'executive')).toEqual([])
    expect(planCustomRevert(null, { custom: { locked: 'a' } }, defs, 'executive')).toEqual([])
    expect(planCustomRevert({ custom: { locked: 'a' } }, null, defs, 'executive')).toEqual([])
  })
  it('message names the field and role', () => expect(revertBody({ key: 'k', value: 1, label: 'Budget' }, 'executive')).toBe('Reverted change to Budget - not permitted for executive'))
})
