import { describe, expect, it } from 'vitest'
import { type Approval, DEFAULT_APPROVALS, buildSteps, decide, needsApproval, sanitizeApprovals } from './approvalsLib'

const who = (steps: ReturnType<typeof buildSteps>) => steps.map(step => (step.approver.kind === 'person' ? step.approver.email : `role:${step.approver.role}`))
const approval = (steps = buildSteps('discount', 200000, DEFAULT_APPROVALS, { email: 'exec@x.com' }), extra: Partial<Approval> = {}): Approval => ({
  type: 'discount', subjectId: 'd1', amount: 200000, requestedAmount: 200000, steps, approverEmails: [], approverRoles: ['manager'], requestedBy: 'exec@x.com', status: 'pending', log: [], ...extra,
})

describe('defaults and sanitize', () => {
  it('empty or junk input gives the defaults', () => {
    expect(sanitizeApprovals(undefined)).toEqual(DEFAULT_APPROVALS)
    expect(sanitizeApprovals({ chains: 'x', discountLimits: [], selfApprove: 'yes' })).toEqual(DEFAULT_APPROVALS)
  })
  it('keeps valid admin edits, sorts bands, lower-cases emails and drops bad parts', () => {
    const out = sanitizeApprovals({
      chains: { discount: [{ upTo: null, steps: [{ kind: 'role', role: 'admin' }] }, { upTo: 5000, steps: [{ kind: 'person', email: ' Boss@X.com ' }, { kind: 'bogus' }] }, { upTo: -1, steps: [{ kind: 'role', role: 'a' }] }] },
      discountLimits: { Manager: 1000, executive: -5, admin: null },
      selfApprove: true,
    })
    expect(out.chains.discount).toEqual([{ upTo: 5000, steps: [{ kind: 'person', email: 'boss@x.com' }] }, { upTo: null, steps: [{ kind: 'role', role: 'admin' }] }])
    expect(out.chains['owner-transfer']).toEqual(DEFAULT_APPROVALS.chains['owner-transfer'])
    expect(out.discountLimits).toEqual({ executive: 0, manager: 1000, admin: null })
    expect(out.selfApprove).toBe(true)
  })
})

describe('needsApproval', () => {
  const limits = DEFAULT_APPROVALS.discountLimits
  it('uses the role limit', () => {
    expect(needsApproval(1, 'executive', limits)).toBe(true)
    expect(needsApproval(0, 'executive', limits)).toBe(false)
    expect(needsApproval(50000, 'manager', limits)).toBe(false)
    expect(needsApproval(50001, 'manager', limits)).toBe(true)
    expect(needsApproval(9e9, 'admin', limits)).toBe(false)
    expect(needsApproval(1, 'accounts', limits)).toBe(true)
  })
})

describe('buildSteps', () => {
  it('picks the band by amount', () => {
    expect(who(buildSteps('discount', 100000, DEFAULT_APPROVALS, { email: 'e@x.com' }))).toEqual(['role:manager'])
    expect(who(buildSteps('discount', 100001, DEFAULT_APPROVALS, { email: 'e@x.com' }))).toEqual(['role:manager', 'role:admin'])
    expect(who(buildSteps('restriction-lift', 0, DEFAULT_APPROVALS, { email: 'e@x.com' }))).toEqual(['role:admin'])
  })
  it('drops the requester as a person approver unless selfApprove is on, falling back to admin', () => {
    const settings = sanitizeApprovals({ chains: { discount: [{ upTo: null, steps: [{ kind: 'person', email: 'me@x.com' }, { kind: 'role', role: 'manager' }] }] } })
    expect(who(buildSteps('discount', 1, settings, { email: 'ME@x.com' }))).toEqual(['role:manager'])
    expect(who(buildSteps('discount', 1, { ...settings, selfApprove: true }, { email: 'me@x.com' }))).toEqual(['me@x.com', 'role:manager'])
    const only = sanitizeApprovals({ chains: { discount: [{ upTo: null, steps: [{ kind: 'person', email: 'me@x.com' }] }] } })
    expect(who(buildSteps('discount', 1, only, { email: 'me@x.com' }))).toEqual(['role:admin'])
  })
})

describe('decide', () => {
  const manager = { email: 'm@x.com', role: 'manager' }
  const admin = { email: 'a@x.com', role: 'admin' }
  it('walks the chain and logs each step', () => {
    const first = decide(approval(), manager, 'approve', ' ok ', undefined, false, 10)
    expect(first.ok && first.approval.status).toBe('pending')
    if (!first.ok) throw new Error()
    expect(first.approval.approverRoles).toEqual(['admin'])
    const second = decide(first.approval, admin, 'approve', '', undefined, false, 20)
    if (!second.ok) throw new Error()
    expect(second.approval.status).toBe('approved')
    expect(second.approval.approverRoles).toEqual([])
    expect(second.approval.log).toEqual([{ at: 10, by: 'm@x.com', action: 'approve', note: 'ok' }, { at: 20, by: 'a@x.com', action: 'approve' }])
  })
  it('rejects a non-current approver, the requester and closed approvals', () => {
    expect(decide(approval(), admin, 'approve', '', undefined, false, 1, false).ok).toBe(false)
    expect(decide(approval(), { email: 'exec@x.com', role: 'manager' }, 'approve').ok).toBe(false)
    expect(decide(approval(undefined, { status: 'approved' }), manager, 'approve').ok).toBe(false)
    expect(decide(approval(), { email: 'exec@x.com', role: 'manager' }, 'approve', '', undefined, true).ok).toBe(true)
  })
  it('matches a person step by email', () => {
    const steps = [{ approver: { kind: 'person' as const, email: 'p@x.com' }, status: 'pending' as const }]
    expect(decide(approval(steps), { email: 'P@x.com', role: 'executive' }, 'approve').ok).toBe(true)
    expect(decide(approval(steps), manager, 'approve').ok).toBe(false)
  })
  it('reject closes it; reduce lowers the amount and logs from/to', () => {
    const rejected = decide(approval(), manager, 'reject', 'no')
    expect(rejected.ok && rejected.approval.status).toBe('rejected')
    const bad = decide(approval(), manager, 'reduce', '', 200000)
    expect(bad.ok).toBe(false)
    expect(decide(approval(), manager, 'reduce', '', 0).ok).toBe(false)
    const reduced = decide(approval(buildSteps('discount', 1, DEFAULT_APPROVALS, { email: 'exec@x.com' })), manager, 'reduce', '', 60000, false, 5)
    if (!reduced.ok) throw new Error()
    expect(reduced.approval).toMatchObject({ amount: 60000, requestedAmount: 200000, status: 'approved' })
    expect(reduced.approval.log[0]).toEqual({ at: 5, by: 'm@x.com', action: 'reduce', from: 200000, to: 60000 })
  })
})

describe('admin override', () => {
  const admin = { email: 'a@x.com', role: 'admin' }
  const lift = (requestedBy: string) => approval(buildSteps('restriction-lift', 0, DEFAULT_APPROVALS, { email: requestedBy }), { type: 'restriction-lift', requestedBy, amount: 0, requestedAmount: 0 })
  it('admin decides a manager step when override is on, and not when it is off', () => {
    const on = decide(approval(), admin, 'approve', '', undefined, false, 7, true)
    expect(on.ok && on.approval.log[0]).toEqual({ at: 7, by: 'a@x.com', action: 'approve', override: true })
    expect(decide(approval(), admin, 'approve', '', undefined, false, 7, false).ok).toBe(false)
  })
  it('admin approves their own lift with override on; off keeps it blocked', () => {
    const own = decide(lift('a@x.com'), admin, 'approve', '', undefined, false, 9, true)
    expect(own.ok && own.approval.status).toBe('approved')
    expect(own.ok && own.approval.log[0].override).toBe(true)
    expect(decide(lift('a@x.com'), admin, 'approve', '', undefined, false, 9, false).ok).toBe(false)
  })
  it('a non-admin requester stays blocked, and a normal admin step logs no override', () => {
    expect(decide(approval(undefined, { requestedBy: 'm@x.com' }), { email: 'm@x.com', role: 'manager' }, 'approve').ok).toBe(false)
    const plain = decide(lift('exec@x.com'), admin, 'approve', '', undefined, false, 1)
    expect(plain.ok && plain.approval.log[0].override).toBeUndefined()
  })
  it('sanitize defaults adminOverride on and keeps false', () => {
    expect(sanitizeApprovals({}).adminOverride).toBe(true)
    expect(sanitizeApprovals({ adminOverride: false }).adminOverride).toBe(false)
  })
})

describe('payment rows for receipts', () => {
  it('reads whole rupees, prefers exact paidPaise, and treats a missing due date as not yet due', async () => {
    const { ledgerRowOf, paymentPatch } = await import('./approvalsLib')
    expect(ledgerRowOf('P', { due: '2026-12-01T00:00:00Z', amount: 1000, paid: 250, track: 'atb' })).toEqual({ id: 'P', dueOn: '2026-12-01', amountPaise: 100000, paidPaise: 25000, track: 'atb' })
    expect(ledgerRowOf('P', { amount: 10, paid: 1, paidPaise: 150 })).toMatchObject({ dueOn: '9999-12-31', paidPaise: 150 })
    const row = ledgerRowOf('P', { due: '2026-12-01', amount: 1000, paid: 0 })
    expect(paymentPatch(row, [{ rowId: 'P', amountPaise: 100000 }], '2026-12-20')).toEqual({ paidPaise: 100000, paid: 1000, status: 'Paid' })
    expect(paymentPatch(row, [], '2026-11-01').status).toBe('Due')
  })
})
