import { describe, expect, it } from 'vitest'
import { type Approval, type ApprovalSettings, type ApprovalStepState, DEFAULT_APPROVALS, buildSteps, decide, needsApproval, sanitizeApprovals } from './approvalsLib'

const who = (steps: ApprovalStepState[]) => steps.map(step => (step.approver.kind === 'person' ? step.approver.email : `role:${step.approver.role}`))
const withDiscount = (bands: ApprovalSettings['chains']['discount'], extra: Partial<ApprovalSettings> = {}): ApprovalSettings => ({
  ...DEFAULT_APPROVALS, chains: { ...DEFAULT_APPROVALS.chains, discount: bands }, ...extra,
})
const pending = (steps: ApprovalStepState['approver'][]): ApprovalStepState[] => steps.map(approver => ({ approver, status: 'pending' }))
const approval = (steps: ApprovalStepState[], extra: Partial<Approval> = {}): Approval => ({
  type: 'discount', subjectId: 'd1', amount: 1000, requestedAmount: 1000, steps, approverEmails: [], approverRoles: [], requestedBy: 'exec@x.com', status: 'pending', log: [], ...extra,
})
const deepFreeze = <TValue,>(value: TValue): TValue => {
  if (value && typeof value === 'object') {
    Object.values(value as Record<string, unknown>).forEach(deepFreeze)
    Object.freeze(value)
  }
  return value
}
const manager = { email: 'm@x.com', role: 'manager' }
const admin = { email: 'a@x.com', role: 'admin' }
const requester = { email: 'exec@x.com', role: 'executive' }
const threeSteps = () => approval(pending([{ kind: 'role', role: 'manager' }, { kind: 'person', email: 'cfo@x.com' }, { kind: 'role', role: 'admin' }]), { approverRoles: ['manager'] })

describe('A0.2 DEFAULT_APPROVALS', () => {
  it('discount up to 1,00,000 is manager, above is manager then admin', () => {
    expect(who(buildSteps('discount', 100000, DEFAULT_APPROVALS, requester))).toEqual(['role:manager'])
    expect(who(buildSteps('discount', 100001, DEFAULT_APPROVALS, requester))).toEqual(['role:manager', 'role:admin'])
  })
  it('lift and transfer go to admin at any amount', () => {
    expect(who(buildSteps('restriction-lift', 0, DEFAULT_APPROVALS, requester))).toEqual(['role:admin'])
    expect(who(buildSteps('owner-transfer', 10 ** 9, DEFAULT_APPROVALS, requester))).toEqual(['role:admin'])
  })
  it('limits are executive 0, manager 50,000, admin unlimited; selfApprove off, adminOverride on', () => {
    expect(DEFAULT_APPROVALS.discountLimits).toEqual({ executive: 0, manager: 50000, admin: null })
    expect(DEFAULT_APPROVALS.selfApprove).toBe(false)
    expect(DEFAULT_APPROVALS.adminOverride).toBe(true)
  })
})

describe('A0.2 buildSteps band selection', () => {
  const bands = [
    { upTo: 100, steps: [{ kind: 'role' as const, role: 'a' }] },
    { upTo: 500, steps: [{ kind: 'role' as const, role: 'b' }] },
    { upTo: null, steps: [{ kind: 'role' as const, role: 'c' }] },
  ]
  it('an amount exactly at upTo stays in that band; one above moves up', () => {
    expect(who(buildSteps('discount', 100, withDiscount(bands), requester))).toEqual(['role:a'])
    expect(who(buildSteps('discount', 100.01, withDiscount(bands), requester))).toEqual(['role:b'])
    expect(who(buildSteps('discount', 500, withDiscount(bands), requester))).toEqual(['role:b'])
    expect(who(buildSteps('discount', 501, withDiscount(bands), requester))).toEqual(['role:c'])
  })
  it('sanitize sorts unsorted bands and pushes a middle null upTo to the end', () => {
    const settings = sanitizeApprovals({ chains: { discount: [bands[2], bands[1], bands[0]] } })
    expect(settings.chains.discount.map(band => band.upTo)).toEqual([100, 500, null])
    expect(who(buildSteps('discount', 50, settings, requester))).toEqual(['role:a'])
    const middle = sanitizeApprovals({ chains: { discount: [bands[0], bands[2], bands[1]] } })
    expect(middle.chains.discount.map(band => band.upTo)).toEqual([100, 500, null])
    expect(who(buildSteps('discount', 300, middle, requester))).toEqual(['role:b'])
  })
  it('unsanitized unsorted bands are sorted by buildSteps itself (null band last)', () => {
    expect(who(buildSteps('discount', 300, withDiscount([bands[0], bands[2], bands[1]]), requester))).toEqual(['role:b'])
    expect(who(buildSteps('discount', 50, withDiscount([bands[1], bands[0]]), requester))).toEqual(['role:a'])
  })
  it('an amount above every finite band with no null band uses the last band', () => {
    expect(who(buildSteps('discount', 9999, withDiscount([bands[0], bands[1]]), requester))).toEqual(['role:b'])
  })
  it('an empty chain falls back to the default chain', () => {
    expect(who(buildSteps('discount', 200000, withDiscount([]), requester))).toEqual(['role:manager', 'role:admin'])
  })
  it('a negative amount takes the first band', () => {
    expect(who(buildSteps('discount', -5, withDiscount(bands), requester))).toEqual(['role:a'])
  })
  it('a NaN amount lands in the open-ended band (the strictest), never the cheapest', () => {
    expect(who(buildSteps('discount', Number.NaN, withDiscount(bands), requester))).toEqual(['role:c'])
    expect(who(buildSteps('discount', Number.NaN, DEFAULT_APPROVALS, requester))).toEqual(['role:manager', 'role:admin'])
  })
  it('a band with zero steps falls back to a single admin step', () => {
    expect(who(buildSteps('discount', 10, withDiscount([{ upTo: null, steps: [] }]), requester))).toEqual(['role:admin'])
  })
  it('drops the requester as a person step regardless of email case and spaces when selfApprove is off', () => {
    const settings = withDiscount([{ upTo: null, steps: [{ kind: 'person', email: 'exec@x.com' }, { kind: 'role', role: 'manager' }] }])
    expect(who(buildSteps('discount', 10, settings, { email: '  EXEC@X.com ' }))).toEqual(['role:manager'])
    expect(who(buildSteps('discount', 10, { ...settings, selfApprove: true }, { email: 'exec@x.com' }))).toEqual(['exec@x.com', 'role:manager'])
  })
  it('every built step starts pending', () => {
    expect(buildSteps('discount', 200000, DEFAULT_APPROVALS, requester).every(step => step.status === 'pending')).toBe(true)
  })
})

describe('A0.2 needsApproval', () => {
  const limits = DEFAULT_APPROVALS.discountLimits
  it('an amount exactly at the limit does not need approval; one above does', () => {
    expect(needsApproval(50000, 'manager', limits)).toBe(false)
    expect(needsApproval(50000.01, 'manager', limits)).toBe(true)
    expect(needsApproval(49999, 'manager', limits)).toBe(false)
  })
  it('an amount of 0 needs no approval even for an executive with limit 0', () => {
    expect(needsApproval(0, 'executive', limits)).toBe(false)
    expect(needsApproval(1, 'executive', limits)).toBe(true)
  })
  it('an unknown role or one missing from limits is treated as limit 0', () => {
    expect(needsApproval(1, 'intern', limits)).toBe(true)
    expect(needsApproval(1, '', limits)).toBe(true)
    expect(needsApproval(1, 'manager', { executive: 0 })).toBe(true)
    expect(needsApproval(1, 'admin', {})).toBe(true)
  })
  it('role lookup ignores case and spaces', () => {
    expect(needsApproval(40000, '  Manager ', limits)).toBe(false)
  })
  it('null limit means unlimited', () => {
    expect(needsApproval(Number.MAX_SAFE_INTEGER, 'admin', limits)).toBe(false)
  })
  it('a negative amount needs no approval', () => {
    expect(needsApproval(-100, 'executive', limits)).toBe(false)
  })
  it('a NaN amount should fail closed and need approval', () => {
    expect(needsApproval(Number.NaN, 'executive', limits)).toBe(true)
  })
  it('role names that collide with Object.prototype keys are treated as unknown (limit 0)', () => {
    expect(needsApproval(10 ** 9, 'constructor', limits)).toBe(true)
    expect(needsApproval(10 ** 9, '__proto__', limits)).toBe(true)
  })
})

describe('A0.2 decide', () => {
  it('rejects every decision on an approval that is already approved or rejected', () => {
    for (const status of ['approved', 'rejected'] as const) {
      const closed = approval(pending([{ kind: 'role', role: 'manager' }]), { status })
      for (const decision of ['approve', 'reduce', 'reject'] as const) {
        const result = decide(closed, admin, decision, '', 1, false, 1)
        expect(result.ok).toBe(false)
      }
    }
  })
  it('a double approve by the same manager fails on a single-step chain (closed) and on a two-step chain (next step is admin)', () => {
    const single = decide(approval(pending([{ kind: 'role', role: 'manager' }])), manager, 'approve', '', undefined, false, 1)
    if (!single.ok) throw new Error(single.error)
    expect(single.approval.status).toBe('approved')
    expect(decide(single.approval, manager, 'approve', '', undefined, false, 2).ok).toBe(false)
    const double = decide(approval(pending([{ kind: 'role', role: 'manager' }, { kind: 'role', role: 'admin' }])), manager, 'approve', '', undefined, false, 1)
    if (!double.ok) throw new Error(double.error)
    const again = decide(double.approval, manager, 'approve', '', undefined, false, 2)
    expect(again).toEqual({ ok: false, error: 'This step is waiting for someone else' })
  })
  it('enforces step order across three steps', () => {
    const start = threeSteps()
    expect(decide(start, { email: 'cfo@x.com' }, 'approve', '', undefined, false, 1, false).ok).toBe(false)
    expect(decide(start, admin, 'approve', '', undefined, false, 1, false).ok).toBe(false)
    const one = decide(start, manager, 'approve', '', undefined, false, 1, false)
    if (!one.ok) throw new Error(one.error)
    expect(one.approval.steps.map(step => step.status)).toEqual(['approved', 'pending', 'pending'])
    expect(decide(one.approval, admin, 'approve', '', undefined, false, 2, false).ok).toBe(false)
    const two = decide(one.approval, { email: 'cfo@x.com' }, 'approve', '', undefined, false, 2, false)
    if (!two.ok) throw new Error(two.error)
    expect(two.approval.steps.map(step => step.status)).toEqual(['approved', 'approved', 'pending'])
    const three = decide(two.approval, admin, 'approve', '', undefined, false, 3, false)
    if (!three.ok) throw new Error(three.error)
    expect(three.approval.status).toBe('approved')
    expect(three.approval.steps.map(step => step.actedBy)).toEqual(['m@x.com', 'cfo@x.com', 'a@x.com'])
  })
  it('a person step matches an actor email in different case or with spaces, and logs the normalised email', () => {
    const start = approval(pending([{ kind: 'person', email: 'cfo@x.com' }]), { approverEmails: ['cfo@x.com'] })
    const result = decide(start, { email: '  CFO@X.Com ' }, 'approve', '', undefined, false, 5)
    if (!result.ok) throw new Error(result.error)
    expect(result.approval.status).toBe('approved')
    expect(result.approval.log[0].by).toBe('cfo@x.com')
    expect(result.approval.steps[0].actedBy).toBe('cfo@x.com')
  })
  it('a person step is not satisfied by a different email or by a role', () => {
    const start = approval(pending([{ kind: 'person', email: 'cfo@x.com' }]))
    expect(decide(start, { email: 'cfo2@x.com', role: 'manager' }, 'approve', '', undefined, false, 1, false).ok).toBe(false)
  })
  it('a role step rejects an actor holding a different role or no role', () => {
    const start = approval(pending([{ kind: 'role', role: 'manager' }]))
    expect(decide(start, { email: 'e@x.com', role: 'executive' }, 'approve', '', undefined, false, 1).ok).toBe(false)
    expect(decide(start, { email: 'e@x.com' }, 'approve', '', undefined, false, 1).ok).toBe(false)
    expect(decide(start, { email: 'm@x.com', role: ' MANAGER ' }, 'approve', '', undefined, false, 1).ok).toBe(true)
  })
  it('an actor with no email is rejected', () => {
    expect(decide(threeSteps(), { email: '   ', role: 'manager' }, 'approve', '', undefined, false, 1).ok).toBe(false)
  })
  it('the requester cannot approve their own request with selfApprove off, even holding the step role', () => {
    const start = approval(pending([{ kind: 'role', role: 'manager' }]), { requestedBy: 'm@x.com' })
    expect(decide(start, { email: ' M@x.com ', role: 'manager' }, 'approve', '', undefined, false, 1)).toEqual({ ok: false, error: 'You cannot decide your own request' })
    expect(decide(start, manager, 'reject', '', undefined, false, 1).ok).toBe(false)
    expect(decide(start, manager, 'approve', '', undefined, true, 1).ok).toBe(true)
  })
  it('adminOverride lets an admin decide their own pending request and logs override', () => {
    const start = approval(pending([{ kind: 'role', role: 'manager' }]), { requestedBy: 'a@x.com' })
    const result = decide(start, admin, 'approve', '', undefined, false, 1, true)
    if (!result.ok) throw new Error(result.error)
    expect(result.approval.log[0].override).toBe(true)
    expect(decide(start, admin, 'approve', '', undefined, false, 1, false).ok).toBe(false)
  })
  describe('reduce', () => {
    const start = () => approval(pending([{ kind: 'role', role: 'manager' }, { kind: 'role', role: 'admin' }]), { amount: 1000, requestedAmount: 1000 })
    it('reduce to 0 is allowed and logs from/to; requestedAmount is kept', () => {
      const result = decide(start(), manager, 'reduce', '', 0, false, 1)
      if (!result.ok) throw new Error(result.error)
      expect(result.approval.amount).toBe(0)
      expect(result.approval.requestedAmount).toBe(1000)
      expect(result.approval.log[0]).toMatchObject({ action: 'reduce', from: 1000, to: 0 })
      expect(result.approval.status).toBe('pending')
    })
    it('just below the current amount is allowed', () => {
      expect(decide(start(), manager, 'reduce', '', 999.99, false, 1).ok).toBe(true)
    })
    it('rejects an equal, higher, negative, NaN, Infinity or missing amount', () => {
      for (const amount of [1000, 1001, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, undefined]) {
        expect(decide(start(), manager, 'reduce', '', amount, false, 1).ok).toBe(false)
      }
    })
    it('a second reduce is measured against the already reduced amount', () => {
      const first = decide(start(), manager, 'reduce', '', 800, false, 1)
      if (!first.ok) throw new Error(first.error)
      expect(decide(first.approval, admin, 'reduce', '', 900, false, 2).ok).toBe(false)
      const second = decide(first.approval, admin, 'reduce', '', 700, false, 2)
      if (!second.ok) throw new Error(second.error)
      expect(second.approval.status).toBe('approved')
      expect(second.approval.log.map(entry => [entry.from, entry.to])).toEqual([[1000, 800], [800, 700]])
    })
    it('approve and reject ignore the amount argument', () => {
      const result = decide(start(), manager, 'approve', '', 5, false, 1)
      if (!result.ok) throw new Error(result.error)
      expect(result.approval.amount).toBe(1000)
      expect(result.approval.log[0].from).toBeUndefined()
    })
  })
  it('a reject on step 2 leaves step 3 untouched and closes the approval as rejected', () => {
    const one = decide(threeSteps(), manager, 'approve', '', undefined, false, 1, false)
    if (!one.ok) throw new Error(one.error)
    const two = decide(one.approval, { email: 'cfo@x.com' }, 'reject', ' too much ', undefined, false, 2, false)
    if (!two.ok) throw new Error(two.error)
    expect(two.approval.status).toBe('rejected')
    expect(two.approval.steps[1]).toMatchObject({ status: 'rejected', actedBy: 'cfo@x.com', actedAt: 2, note: 'too much' })
    expect(two.approval.steps[2]).toEqual({ approver: { kind: 'role', role: 'admin' }, status: 'pending' })
    expect(two.approval.approverEmails).toEqual([])
    expect(two.approval.approverRoles).toEqual([])
    expect(decide(two.approval, admin, 'approve', '', undefined, false, 3).ok).toBe(false)
  })
  it('the log grows by exactly one entry per successful call; a failed call returns no approval, so nothing is logged', () => {
    const start = threeSteps()
    const failed = decide(start, admin, 'approve', '', undefined, false, 1, false)
    expect(failed.ok).toBe(false)
    expect('approval' in failed).toBe(false)
    expect(start.log).toEqual([])
    const one = decide(start, manager, 'approve', '', undefined, false, 1, false)
    if (!one.ok) throw new Error(one.error)
    expect(one.approval.log).toHaveLength(1)
    const two = decide(one.approval, { email: 'cfo@x.com' }, 'approve', 'fine', undefined, false, 2, false)
    if (!two.ok) throw new Error(two.error)
    expect(two.approval.log).toHaveLength(2)
    expect(two.approval.log[1]).toEqual({ at: 2, by: 'cfo@x.com', action: 'approve', note: 'fine' })
  })
  it('a blank note is not logged', () => {
    const result = decide(threeSteps(), manager, 'approve', '    ', undefined, false, 1)
    if (!result.ok) throw new Error(result.error)
    expect('note' in result.approval.log[0]).toBe(false)
    expect('note' in result.approval.steps[0]).toBe(false)
  })
  it('approverEmails and approverRoles follow the current step and empty out when finished', () => {
    const one = decide(threeSteps(), manager, 'approve', '', undefined, false, 1, false)
    if (!one.ok) throw new Error(one.error)
    expect([one.approval.approverEmails, one.approval.approverRoles]).toEqual([['cfo@x.com'], []])
    const two = decide(one.approval, { email: 'cfo@x.com' }, 'approve', '', undefined, false, 2, false)
    if (!two.ok) throw new Error(two.error)
    expect([two.approval.approverEmails, two.approval.approverRoles]).toEqual([[], ['admin']])
    const three = decide(two.approval, admin, 'approve', '', undefined, false, 3, false)
    if (!three.ok) throw new Error(three.error)
    expect([three.approval.approverEmails, three.approval.approverRoles]).toEqual([[], []])
  })
  it('stale approverEmails/approverRoles on the input are recomputed, not carried over', () => {
    const start = approval(pending([{ kind: 'role', role: 'manager' }, { kind: 'person', email: 'cfo@x.com' }]), { approverEmails: ['stale@x.com'], approverRoles: ['stale'] })
    const result = decide(start, manager, 'approve', '', undefined, false, 1)
    if (!result.ok) throw new Error(result.error)
    expect(result.approval.approverEmails).toEqual(['cfo@x.com'])
    expect(result.approval.approverRoles).toEqual([])
  })
  it('never mutates the input approval (deep-frozen input, approve, reduce and reject)', () => {
    const start = deepFreeze(threeSteps())
    const snapshot = JSON.parse(JSON.stringify(start))
    for (const [decision, amount] of [['approve', undefined], ['reduce', 10], ['reject', undefined]] as const) {
      const result = decide(start, manager, decision, 'n', amount, false, 1)
      expect(result.ok).toBe(true)
      if (result.ok) expect(result.approval).not.toBe(start)
    }
    expect(JSON.parse(JSON.stringify(start))).toEqual(snapshot)
  })
  it('a pending approval with no pending step is refused', () => {
    const start = approval([{ approver: { kind: 'role', role: 'manager' }, status: 'approved' }])
    expect(decide(start, manager, 'approve', '', undefined, false, 1)).toEqual({ ok: false, error: 'This approval has no pending step' })
  })
})

describe('A0.2 sanitizeApprovals with garbage', () => {
  it('ignores unknown chain types and keeps exactly the four known ones', () => {
    const settings = sanitizeApprovals({ chains: { refund: [{ upTo: null, steps: [{ kind: 'role', role: 'x' }] }] } })
    expect(Object.keys(settings.chains).sort()).toEqual(['discount', 'meta-budget', 'owner-transfer', 'restriction-lift'])
    expect(settings.chains).toEqual(DEFAULT_APPROVALS.chains)
  })
  it('drops steps with bad kinds, non-string emails and blank roles; a band left empty is dropped', () => {
    const settings = sanitizeApprovals({ chains: { discount: [
      { upTo: 10, steps: [{ kind: 'group', role: 'x' }, { kind: 'person', email: 42 }, { kind: 'person', email: null }, { kind: 'role', role: '   ' }, 'admin', null] },
      { upTo: null, steps: [{ kind: 'person', email: ' Boss@X.com ' }, { kind: 'person', email: ['a@x.com'] }] },
    ] } })
    expect(settings.chains.discount).toEqual([{ upTo: null, steps: [{ kind: 'person', email: 'boss@x.com' }] }])
  })
  it('drops bands with a string, negative, NaN or Infinity upTo or non-array steps', () => {
    const step = [{ kind: 'role', role: 'manager' }]
    const settings = sanitizeApprovals({ chains: { discount: [
      { upTo: '100', steps: step }, { upTo: -1, steps: step }, { upTo: Number.NaN, steps: step }, { upTo: Number.POSITIVE_INFINITY, steps: step }, { upTo: 5, steps: 'manager' }, { upTo: 0, steps: step },
    ] } })
    expect(settings.chains.discount).toEqual([{ upTo: 0, steps: [{ kind: 'role', role: 'manager' }] }])
  })
  it('a chain where every band is garbage falls back to the default for that type only', () => {
    const settings = sanitizeApprovals({ chains: { discount: [{ upTo: 'x' }], 'owner-transfer': [{ upTo: null, steps: [{ kind: 'role', role: 'manager' }] }] } })
    expect(settings.chains.discount).toEqual(DEFAULT_APPROVALS.chains.discount)
    expect(settings.chains['owner-transfer']).toEqual([{ upTo: null, steps: [{ kind: 'role', role: 'manager' }] }])
  })
  it('drops bad limits, keeps 0 and null, lower-cases roles, and merges onto the defaults', () => {
    const settings = sanitizeApprovals({ discountLimits: { executive: -5, manager: '50000', lead: Number.POSITIVE_INFINITY, temp: Number.NaN, ' Admin ': null, Intern: 0 } })
    expect(settings.discountLimits).toEqual({ executive: 0, manager: 50000, admin: null, intern: 0 })
  })
  it('limits that are all garbage fall back to the defaults', () => {
    expect(sanitizeApprovals({ discountLimits: { manager: '1', executive: -1 } }).discountLimits).toEqual(DEFAULT_APPROVALS.discountLimits)
    expect(sanitizeApprovals({ discountLimits: [1, 2] }).discountLimits).toEqual(DEFAULT_APPROVALS.discountLimits)
  })
  it('selfApprove only turns on for boolean true; strings do not count', () => {
    expect(sanitizeApprovals({ selfApprove: 'true' }).selfApprove).toBe(false)
    expect(sanitizeApprovals({ selfApprove: 1 }).selfApprove).toBe(false)
    expect(sanitizeApprovals({ selfApprove: true }).selfApprove).toBe(true)
  })
  it('adminOverride only turns off for boolean false; the string "false" leaves it on', () => {
    expect(sanitizeApprovals({ adminOverride: 'false' }).adminOverride).toBe(true)
    expect(sanitizeApprovals({ adminOverride: 0 }).adminOverride).toBe(true)
    expect(sanitizeApprovals({ adminOverride: false }).adminOverride).toBe(false)
  })
  it('null, arrays, strings and numbers give the defaults', () => {
    for (const raw of [null, undefined, [], 'x', 7, { chains: 'x', discountLimits: 'y' }]) {
      expect(sanitizeApprovals(raw)).toEqual(DEFAULT_APPROVALS)
    }
  })
  it('the result does not share objects with DEFAULT_APPROVALS', () => {
    const settings = sanitizeApprovals({})
    settings.chains.discount[0].steps.push({ kind: 'role', role: 'hacker' })
    settings.discountLimits.executive = 999
    expect(DEFAULT_APPROVALS.chains.discount[0].steps).toHaveLength(1)
    expect(DEFAULT_APPROVALS.discountLimits.executive).toBe(0)
  })
  it('sanitize is idempotent', () => {
    const once = sanitizeApprovals({ chains: { discount: [{ upTo: null, steps: [{ kind: 'person', email: ' A@x.com ' }] }, { upTo: 5, steps: [{ kind: 'role', role: 'M' }] }] }, discountLimits: { M: 3 }, selfApprove: true })
    expect(sanitizeApprovals(once)).toEqual(once)
  })
})
