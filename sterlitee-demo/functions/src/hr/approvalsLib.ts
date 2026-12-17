import { DEFAULT_CHAINS } from './policyDefaults'
import type { ApprovalChains, ApprovalStep, Employee, HrRequest, RequestType, StepApprover } from './types'

const lower = (value: string | undefined) => (value ?? '').trim().toLowerCase()

const person = (email: string): StepApprover => ({ kind: 'person', email: lower(email) })
const HR: StepApprover = { kind: 'role', role: 'hr' }

const managerOf = (employee: Employee | undefined, byId: Record<string, Employee>): { email: string; employee?: Employee } | null => {
  if (!employee) return null
  const manager = employee.managerEmpId ? byId[employee.managerEmpId] : undefined
  const email = lower(manager?.email) || lower(employee.managerEmail)
  return email ? { email, employee: manager } : null
}

// Approval chains per request type, in the order the admin configured (defaults in policyDefaults). A missing manager, or one who is the
// requester, is skipped, so nobody approves their own request; if nothing is left the request goes to HR rather than approving itself.
export function buildChain(type: RequestType, employee: Employee, employeesById: Record<string, Employee>, chains?: ApprovalChains): ApprovalStep[] {
  const requester = lower(employee.email)
  const first = managerOf(employee, employeesById)
  const second = managerOf(first?.employee, employeesById)
  const approvers: StepApprover[] = []
  const addPerson = (email: string | undefined) => {
    const clean = lower(email)
    if (clean && clean !== requester && !approvers.some(step => step.kind === 'person' && step.email === clean)) approvers.push(person(clean))
  }
  const addRole = (role: string) => {
    if (!approvers.some(step => step.kind === 'role' && step.role === role)) approvers.push({ kind: 'role', role })
  }
  for (const spec of chains?.[type]?.length ? chains[type]! : DEFAULT_CHAINS[type]) {
    if (spec === 'manager') addPerson(first?.email)
    else if (spec === 'managersManager') addPerson(second?.email)
    else if (spec === 'hr' || spec === 'admin') addRole(spec)
    else if (spec.startsWith('role:')) addRole(spec.slice(5))
  }
  if (!approvers.length) approvers.push(HR)
  return approvers.map(approver => ({ approver, status: 'pending' as const }))
}

export const currentStepIndex = (request: Pick<HrRequest, 'steps'>): number => request.steps.findIndex(step => step.status === 'pending')

export function approverEmailsOf(steps: ApprovalStep[]): string[] {
  const step = steps.find(item => item.status === 'pending')
  return step && step.approver.kind === 'person' ? [step.approver.email] : []
}

// Custom role of the current pending step, if it is one.
export function approverRolesOf(steps: ApprovalStep[]): string[] {
  const step = steps.find(item => item.status === 'pending')
  return step && step.approver.kind === 'role' && step.approver.role !== 'hr' && step.approver.role !== 'admin' ? [step.approver.role] : []
}

export type DecideResult = { ok: true; request: HrRequest } | { ok: false; error: string }

// Only the current step moves. A person step needs that person. The 'hr' step needs HR (or an admin), the 'admin' step an admin, and any other
// role step someone holding that CRM role.
export function decide(request: HrRequest, actorEmail: string, actorIsHr: boolean, decision: 'approve' | 'reject', note = '', now = Date.now(), actorIsAdmin = false, actorRoleId = ''): DecideResult {
  if (request.status !== 'pending') return { ok: false, error: 'This request is already closed' }
  const actor = lower(actorEmail)
  if (!actor) return { ok: false, error: 'Sign in to decide' }
  if (actor === lower(request.employeeEmail)) return { ok: false, error: 'You cannot decide your own request' }
  const index = currentStepIndex(request)
  if (index < 0) return { ok: false, error: 'This request has no pending step' }
  const approver = request.steps[index].approver
  const allowed = approver.kind === 'person' ? approver.email === actor : approver.role === 'hr' ? actorIsHr || actorIsAdmin : approver.role === 'admin' ? actorIsAdmin : !!actorRoleId && approver.role === actorRoleId
  if (!allowed) return { ok: false, error: 'This step is waiting for someone else' }
  const steps = request.steps.map((step, i): ApprovalStep => (i === index ? { ...step, status: decision === 'approve' ? 'approved' : 'rejected', actedBy: actor, actedAt: now, ...(note.trim() ? { note: note.trim() } : {}) } : step))
  const status = decision === 'reject' ? 'rejected' : steps.every(step => step.status === 'approved') ? 'approved' : 'pending'
  return { ok: true, request: { ...request, steps, status, approverEmails: status === 'pending' ? approverEmailsOf(steps) : [], approverRoles: status === 'pending' ? approverRolesOf(steps) : [] } }
}
