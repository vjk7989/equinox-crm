import { describe, expect, it } from 'vitest'
import { approverEmailsOf, approverRolesOf, buildChain, currentStepIndex, decide } from './approvalsLib'
import type { Employee, HrRequest, RequestType } from './types'

const emp = (id: string, email: string | undefined, extra: Partial<Employee> = {}): Employee => ({ id, name: id, email, joinDate: '2024-01-01', status: 'confirmed', ...extra })

// exec -> manager -> director
const director = emp('d1', 'Director@Sterlitee.com')
const manager = emp('m1', 'manager@sterlitee.com', { managerEmpId: 'd1' })
const exec = emp('e1', 'exec@sterlitee.com', { managerEmpId: 'm1' })
const byId: Record<string, Employee> = { d1: director, m1: manager, e1: exec }

const who = (steps: ReturnType<typeof buildChain>) => steps.map(step => (step.approver.kind === 'person' ? step.approver.email : `role:${step.approver.role}`))

const request = (type: RequestType, employee = exec, employees = byId): HrRequest => {
  const steps = buildChain(type, employee, employees)
  return { id: 'r1', type, employeeEmail: employee.email ?? '', status: 'pending', steps, approverEmails: approverEmailsOf(steps), payload: {} }
}

describe('buildChain (H2 chains)', () => {
  it.each(['leave', 'advance', 'reimbursement', 'resignation'] as RequestType[])('%s = manager -> HR', type => {
    expect(who(buildChain(type, exec, byId))).toEqual(['manager@sterlitee.com', 'role:hr'])
  })

  it("revision = manager -> manager's manager -> HR -> admin (emails lower-cased)", () => {
    expect(who(buildChain('revision', exec, byId))).toEqual(['manager@sterlitee.com', 'director@sterlitee.com', 'role:hr', 'role:admin'])
  })

  it('requisition = HR -> admin, with no manager step even when one exists', () => {
    expect(who(buildChain('requisition', exec, byId))).toEqual(['role:hr', 'role:admin'])
  })

  it('every step starts pending', () => {
    expect(buildChain('revision', exec, byId).every(step => step.status === 'pending')).toBe(true)
  })

  it('a missing manager is skipped: leave by the director goes straight to HR', () => {
    expect(who(buildChain('leave', director, byId))).toEqual(['role:hr'])
  })

  it("revision for someone whose manager has no manager skips the second level", () => {
    expect(who(buildChain('revision', manager, byId))).toEqual(['director@sterlitee.com', 'role:hr', 'role:admin'])
  })

  it('falls back to managerEmail when managerEmpId is unknown or blank', () => {
    const loose = emp('e2', 'loose@sterlitee.com', { managerEmpId: 'gone', managerEmail: '  Boss@Sterlitee.com ' })
    expect(who(buildChain('leave', loose, byId))).toEqual(['boss@sterlitee.com', 'role:hr'])
    expect(who(buildChain('leave', emp('e3', 'x@sterlitee.com', { managerEmail: '' }), byId))).toEqual(['role:hr'])
  })

  it('a manager who is the requester (any case) is skipped, so nobody approves their own request', () => {
    const selfManaged = emp('e4', 'self@sterlitee.com', { managerEmail: 'SELF@sterlitee.com' })
    expect(who(buildChain('leave', selfManaged, byId))).toEqual(['role:hr'])
  })

  it("revision skips a manager's manager who is the requester (reporting loop) and de-duplicates a repeated manager", () => {
    const a = emp('a', 'a@sterlitee.com', { managerEmpId: 'b' })
    const b = emp('b', 'b@sterlitee.com', { managerEmpId: 'a' })
    expect(who(buildChain('revision', a, { a, b }))).toEqual(['b@sterlitee.com', 'role:hr', 'role:admin'])
    const c = emp('c', 'c@sterlitee.com', { managerEmpId: 'c' })
    const d = emp('d', 'd@sterlitee.com', { managerEmpId: 'c' })
    expect(who(buildChain('revision', d, { c, d }))).toEqual(['c@sterlitee.com', 'role:hr', 'role:admin'])
  })
})

describe('approverEmailsOf / currentStepIndex', () => {
  it('approverEmails is the current person step only; a role step leaves it empty', () => {
    const fresh = request('leave')
    expect(fresh.approverEmails).toEqual(['manager@sterlitee.com'])
    expect(currentStepIndex(fresh)).toBe(0)
    const afterManager = fresh.steps.map((step, i) => (i === 0 ? { ...step, status: 'approved' as const } : step))
    expect(approverEmailsOf(afterManager)).toEqual([])
    expect(currentStepIndex({ steps: afterManager })).toBe(1)
  })

  it('no pending step gives index -1 and no approver emails; empty steps too', () => {
    const done = request('leave').steps.map(step => ({ ...step, status: 'approved' as const }))
    expect(currentStepIndex({ steps: done })).toBe(-1)
    expect(approverEmailsOf(done)).toEqual([])
    expect(approverEmailsOf([])).toEqual([])
  })
})

describe('decide', () => {
  const NOW = 1_780_000_000_000

  it('the manager (case-insensitive) approves step 1; the request stays pending on the HR role step with no approver emails', () => {
    const result = decide(request('leave'), ' Manager@Sterlitee.com ', false, 'approve', '  ok  ', NOW)
    if (!result.ok) throw new Error(result.error)
    expect(result.request.status).toBe('pending')
    expect(result.request.steps[0]).toEqual({ approver: { kind: 'person', email: 'manager@sterlitee.com' }, status: 'approved', actedBy: 'manager@sterlitee.com', actedAt: NOW, note: 'ok' })
    expect(result.request.approverEmails).toEqual([])
  })

  it('a blank note is not stored', () => {
    const result = decide(request('leave'), 'manager@sterlitee.com', false, 'approve', '   ', NOW)
    expect(result.ok && 'note' in result.request.steps[0]).toBe(false)
  })

  it('revision moves approverEmails from the manager to the next person', () => {
    const result = decide(request('revision'), 'manager@sterlitee.com', false, 'approve', '', NOW)
    expect(result.ok && result.request.approverEmails).toEqual(['director@sterlitee.com'])
  })

  it('does not mutate the input request', () => {
    const original = request('leave')
    const snapshot = JSON.parse(JSON.stringify(original))
    decide(original, 'manager@sterlitee.com', false, 'approve', '', NOW)
    expect(original).toEqual(snapshot)
  })

  it('someone else cannot act on a person step, not even HR or admin', () => {
    expect(decide(request('leave'), 'other@sterlitee.com', false, 'approve')).toEqual({ ok: false, error: 'This step is waiting for someone else' })
    expect(decide(request('leave'), 'hr@sterlitee.com', true, 'approve', '', NOW, true)).toEqual({ ok: false, error: 'This step is waiting for someone else' })
  })

  it('an HR role step needs HR or admin', () => {
    const atHr = request('leave', director) // director has no manager: chain is [hr]
    expect(decide(atHr, 'sales@sterlitee.com', false, 'approve')).toEqual({ ok: false, error: 'This step is waiting for someone else' })
    const byHr = decide(atHr, 'hr@sterlitee.com', true, 'approve', '', NOW)
    expect(byHr.ok && byHr.request.status).toBe('approved')
    const byAdmin = decide(atHr, 'admin@sterlitee.com', false, 'approve', '', NOW, true)
    expect(byAdmin.ok && byAdmin.request.status).toBe('approved')
  })

  it('an admin role step needs admin; HR alone is not enough', () => {
    const req = request('requisition', director)
    const hrDone = decide(req, 'hr@sterlitee.com', true, 'approve', '', NOW)
    if (!hrDone.ok) throw new Error(hrDone.error)
    expect(hrDone.request.status).toBe('pending')
    expect(decide(hrDone.request, 'hr@sterlitee.com', true, 'approve')).toEqual({ ok: false, error: 'This step is waiting for someone else' })
    const adminDone = decide(hrDone.request, 'admin@sterlitee.com', false, 'approve', '', NOW, true)
    expect(adminDone.ok && adminDone.request.status).toBe('approved')
    expect(adminDone.ok && adminDone.request.approverEmails).toEqual([])
  })

  it('never self-approve: the requester cannot decide even with HR and admin rights', () => {
    const own = request('requisition', emp('h1', 'hr@sterlitee.com'))
    expect(decide(own, 'HR@sterlitee.com', true, 'approve', '', NOW, true)).toEqual({ ok: false, error: 'You cannot decide your own request' })
  })

  it('reject at any step closes the whole request', () => {
    const result = decide(request('revision'), 'manager@sterlitee.com', false, 'reject', 'budget', NOW)
    if (!result.ok) throw new Error(result.error)
    expect(result.request.status).toBe('rejected')
    expect(result.request.approverEmails).toEqual([])
    expect(result.request.steps.slice(1).every(step => step.status === 'pending')).toBe(true)
  })

  it('a closed request cannot be decided again', () => {
    expect(decide({ ...request('leave'), status: 'approved' }, 'manager@sterlitee.com', false, 'approve')).toEqual({ ok: false, error: 'This request is already closed' })
    expect(decide({ ...request('leave'), status: 'rejected' }, 'manager@sterlitee.com', false, 'approve')).toEqual({ ok: false, error: 'This request is already closed' })
  })

  it('an empty or blank actor is rejected', () => {
    expect(decide(request('leave'), '', true, 'approve')).toEqual({ ok: false, error: 'Sign in to decide' })
    expect(decide(request('leave'), '   ', true, 'approve')).toEqual({ ok: false, error: 'Sign in to decide' })
  })

  it('a pending request with no pending step is rejected', () => {
    const broken = { ...request('leave'), steps: [] }
    expect(decide(broken, 'manager@sterlitee.com', false, 'approve')).toEqual({ ok: false, error: 'This request has no pending step' })
  })

  it('full leave chain: manager then HR -> approved', () => {
    const first = decide(request('leave'), 'manager@sterlitee.com', false, 'approve', '', NOW)
    if (!first.ok) throw new Error(first.error)
    const second = decide(first.request, 'hr@sterlitee.com', true, 'approve', '', NOW + 1)
    if (!second.ok) throw new Error(second.error)
    expect(second.request.status).toBe('approved')
    expect(second.request.steps.map(step => step.actedBy)).toEqual(['manager@sterlitee.com', 'hr@sterlitee.com'])
  })
})

describe('buildChain driven by approvalChains (phase 2)', () => {
  const chain = (type: RequestType, chains?: Parameters<typeof buildChain>[3], employee = exec) => who(buildChain(type, employee, byId, chains))

  it('no chains, an empty object or an empty list reproduce the phase-1 chains', () => {
    for (const chains of [undefined, {}, { leave: [] }]) {
      expect(chain('leave', chains)).toEqual(['manager@sterlitee.com', 'role:hr'])
      expect(chain('revision', chains)).toEqual(['manager@sterlitee.com', 'director@sterlitee.com', 'role:hr', 'role:admin'])
      expect(chain('requisition', chains)).toEqual(['role:hr', 'role:admin'])
    }
  })

  it.each(['regularize', 'compoff'] as RequestType[])('new type %s defaults to manager -> HR', type => {
    expect(chain(type)).toEqual(['manager@sterlitee.com', 'role:hr'])
  })

  it('incentive defaults to admin only', () => {
    expect(chain('incentive')).toEqual(['role:admin'])
  })

  it('follows the configured order, including custom CRM roles', () => {
    expect(chain('leave', { leave: ['hr'] })).toEqual(['role:hr'])
    expect(chain('advance', { advance: ['role:accounts', 'manager', 'admin'] })).toEqual(['role:accounts', 'manager@sterlitee.com', 'role:admin'])
    expect(chain('reimbursement', { reimbursement: ['managersManager', 'manager'] })).toEqual(['director@sterlitee.com', 'manager@sterlitee.com'])
  })

  it('a chain for one type does not change another', () => {
    expect(chain('advance', { leave: ['admin'] })).toEqual(['manager@sterlitee.com', 'role:hr'])
  })

  it('duplicate steps are removed: manager, manager, hr, role:hr -> manager, hr', () => {
    expect(chain('leave', { leave: ['manager', 'manager', 'hr', 'role:hr'] })).toEqual(['manager@sterlitee.com', 'role:hr'])
  })

  it('a manager who is also the manager\'s manager appears once', () => {
    const c = emp('c', 'c@sterlitee.com', { managerEmpId: 'c' })
    const d = emp('d', 'd@sterlitee.com', { managerEmpId: 'c' })
    expect(who(buildChain('leave', d, { c, d }, { leave: ['manager', 'managersManager'] }))).toEqual(['c@sterlitee.com'])
  })

  it('missing managers are skipped; a chain left empty goes to HR instead of approving itself', () => {
    expect(chain('leave', { leave: ['manager'] }, director)).toEqual(['role:hr'])
    expect(chain('leave', { leave: ['managersManager', 'admin'] }, manager)).toEqual(['role:admin'])
    expect(chain('leave', { leave: ['managersManager'] }, manager)).toEqual(['role:hr'])
  })

  it('a self-manager is skipped even when configured twice', () => {
    const selfManaged = emp('e4', 'self@sterlitee.com', { managerEmail: 'self@sterlitee.com' })
    expect(who(buildChain('leave', selfManaged, byId, { leave: ['manager', 'managersManager'] }))).toEqual(['role:hr'])
  })

  it('unrecognised steps are ignored; all unrecognised -> HR', () => {
    const bogus = ['boss', 'Manager'] as unknown as Parameters<typeof buildChain>[3]
    expect(who(buildChain('leave', exec, byId, { leave: bogus as never }))).toEqual(['role:hr'])
  })
})

describe('approverRolesOf', () => {
  const step = (approver: ReturnType<typeof buildChain>[number]['approver'], status: 'pending' | 'approved' = 'pending') => ({ approver, status })

  it('names the custom role of the current step', () => {
    expect(approverRolesOf([step({ kind: 'role', role: 'accounts' })])).toEqual(['accounts'])
    expect(approverRolesOf([step({ kind: 'person', email: 'm@x.com' }, 'approved'), step({ kind: 'role', role: 'site-lead' })])).toEqual(['site-lead'])
  })

  it('is empty for person, hr and admin steps, and when nothing is pending', () => {
    expect(approverRolesOf([step({ kind: 'person', email: 'm@x.com' }), step({ kind: 'role', role: 'accounts' })])).toEqual([])
    expect(approverRolesOf([step({ kind: 'role', role: 'hr' })])).toEqual([])
    expect(approverRolesOf([step({ kind: 'role', role: 'admin' })])).toEqual([])
    expect(approverRolesOf([step({ kind: 'role', role: 'accounts' }, 'approved')])).toEqual([])
    expect(approverRolesOf([])).toEqual([])
  })
})

describe('decide with custom role steps', () => {
  const NOW = 1_780_000_000_000
  const custom = (chains: Parameters<typeof buildChain>[3], type: RequestType = 'advance', employee = director): HrRequest => {
    const steps = buildChain(type, employee, byId, chains)
    return { id: 'r2', type, employeeEmail: employee.email ?? '', status: 'pending', steps, approverEmails: approverEmailsOf(steps), payload: {} }
  }

  it('a role:<id> step is decided by someone holding that CRM role', () => {
    const result = decide(custom({ advance: ['role:accounts'] }), 'acc@sterlitee.com', false, 'approve', '', NOW, false, 'accounts')
    expect(result.ok && result.request.status).toBe('approved')
  })

  it('admin and HR are NOT a fallback for a custom role step', () => {
    const req = custom({ advance: ['role:accounts'] })
    expect(decide(req, 'admin@sterlitee.com', false, 'approve', '', NOW, true, 'admin')).toEqual({ ok: false, error: 'This step is waiting for someone else' })
    expect(decide(req, 'hr@sterlitee.com', true, 'approve', '', NOW, false, 'hr')).toEqual({ ok: false, error: 'This step is waiting for someone else' })
  })

  it('another role or a missing role id cannot decide it', () => {
    const req = custom({ advance: ['role:accounts'] })
    expect(decide(req, 'x@sterlitee.com', false, 'approve', '', NOW, false, 'executive').ok).toBe(false)
    expect(decide(req, 'x@sterlitee.com', false, 'approve', '', NOW, false, '').ok).toBe(false)
  })

  it('moving onto a custom role step sets approverRoles; closing clears it', () => {
    const req = custom({ advance: ['hr', 'role:accounts'] })
    const first = decide(req, 'hr@sterlitee.com', true, 'approve', '', NOW)
    if (!first.ok) throw new Error(first.error)
    expect(first.request.approverRoles).toEqual(['accounts'])
    expect(first.request.approverEmails).toEqual([])
    const second = decide(first.request, 'acc@sterlitee.com', false, 'reject', '', NOW, false, 'accounts')
    expect(second.ok && second.request.approverRoles).toEqual([])
    expect(second.ok && second.request.status).toBe('rejected')
  })

  it('approverRoles is empty while waiting on a person, HR or admin', () => {
    const req = custom({ advance: ['manager', 'hr', 'admin'] }, 'advance', exec)
    const first = decide(req, 'manager@sterlitee.com', false, 'approve', '', NOW)
    expect(first.ok && first.request.approverRoles).toEqual([])
  })

  it('the incentive chain is admin-only: HR cannot approve it, an admin can', () => {
    const req = custom(undefined, 'incentive', exec)
    expect(decide(req, 'hr@sterlitee.com', true, 'approve', '', NOW).ok).toBe(false)
    const result = decide(req, 'admin@sterlitee.com', false, 'approve', '', NOW, true)
    expect(result.ok && result.request.status).toBe('approved')
  })

  it('never self-approve: the holder of the custom role cannot decide their own request', () => {
    const req = custom({ advance: ['role:accounts'] }, 'advance', emp('a1', 'acc@sterlitee.com'))
    expect(decide(req, 'acc@sterlitee.com', false, 'approve', '', NOW, true, 'accounts')).toEqual({ ok: false, error: 'You cannot decide your own request' })
  })
})
