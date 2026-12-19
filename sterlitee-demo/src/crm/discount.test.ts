import { describe, expect, it } from 'vitest'
import { DEFAULT_APPROVALS } from '../../functions/src/crm/approvalsLib'
import { checkDiscount, discountState, limitFor, netValue } from './discount'
import type { ApprovalRow } from './approvalsClient'

const limits = DEFAULT_APPROVALS.discountLimits
const row = (extra: Partial<ApprovalRow> = {}): ApprovalRow => ({ id: 'a1', type: 'discount', subjectId: 'D1', amount: 60000, requestedAmount: 60000, steps: [], approverEmails: [], approverRoles: ['manager'], requestedBy: 'e@x.com', status: 'pending', log: [{ at: 1, by: 'e@x.com', action: 'submit' }], ...extra })

describe('limitFor', () => {
  it('reads the role limit, null for unlimited, 0 for an unknown role or a prototype name', () => {
    expect(limitFor('Manager', limits)).toBe(50000)
    expect(limitFor('admin', limits)).toBeNull()
    expect(limitFor('executive', limits)).toBe(0)
    expect(limitFor('intern', limits)).toBe(0)
    expect(limitFor('constructor', limits)).toBe(0)
  })
})

describe('checkDiscount', () => {
  it('applies within the limit and asks above it', () => {
    expect(checkDiscount('50000', 900000, 'manager', limits)).toEqual({ ok: true, amount: 50000, needsApproval: false })
    expect(checkDiscount('50001', 900000, 'manager', limits)).toEqual({ ok: true, amount: 50001, needsApproval: true })
    expect(checkDiscount('1', 900000, 'executive', limits)).toMatchObject({ needsApproval: true })
    expect(checkDiscount('9999999', 0, 'admin', limits)).toMatchObject({ needsApproval: false })
  })
  it('refuses blanks, junk, zero, negatives, fractions and more than the deal value', () => {
    for (const raw of ['', ' ', 'abc', '0', '-5', 'Infinity']) expect(checkDiscount(raw, 1000, 'admin', limits).ok).toBe(false)
    expect(checkDiscount('10.5', 1000, 'admin', limits)).toEqual({ ok: false, error: 'Use whole rupees' })
    expect(checkDiscount('1001', 1000, 'admin', limits)).toEqual({ ok: false, error: 'The discount cannot be more than the deal value' })
    expect(checkDiscount('1000', 1000, 'admin', limits).ok).toBe(true)
  })
})

describe('discountState', () => {
  it('open request first, then the approved figure, else none', () => {
    expect(discountState({}, [], 'D1')).toEqual({ kind: 'none' })
    expect(discountState({ approvedDiscount: 0 }, [], 'D1')).toEqual({ kind: 'none' })
    expect(discountState({ approvedDiscount: 40000, discountApprovedBy: 'm@x.com', discountApprovalId: 'a0' }, [], 'D1')).toEqual({ kind: 'approved', amount: 40000, by: 'm@x.com', approvalId: 'a0' })
    expect(discountState({ approvedDiscount: 40000 }, [row({ approverEmails: ['p@x.com'] })], 'D1')).toEqual({ kind: 'waiting', amount: 60000, approvalId: 'a1', waitingOn: ['p@x.com', 'manager'] })
  })
  it('ignores other deals, other types and closed requests', () => {
    expect(discountState({}, [row({ subjectId: 'D2' }), row({ type: 'owner-transfer' }), row({ status: 'rejected' }), row({ status: 'approved' })], 'D1')).toEqual({ kind: 'none' })
  })
})

describe('netValue', () => {
  it('takes the approved discount off, never below zero', () => {
    expect(netValue(900000, 40000)).toBe(860000)
    expect(netValue(900000, undefined)).toBe(900000)
    expect(netValue(900000, -5)).toBe(900000)
    expect(netValue(1000, 5000)).toBe(0)
  })
})
