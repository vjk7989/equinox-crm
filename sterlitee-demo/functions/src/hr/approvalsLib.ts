import type { ApprovalStep, Employee, HrRequest, RequestType, StepApprover } from './types'

const lower = (value: string | undefined) => (value ?? '').trim().toLowerCase()

const person = (email: string): StepApprover => ({ kind: 'person', email: lower(email) })
const HR: StepApprover = { kind: 'role', role: 'hr' }
const ADMIN: StepApprover = { kind: 'role', role: 'admin' }

const managerOf = (employee: Employee | undefined, byId: Record<string, Employee>): { email: string; employee?: Employee } | null => {
  if (!employee) return null
  const manager = employee.managerEmpId ? byId[employee.managerEmpId] : undefined
  const email = lower(manager?.email) || lower(employee.managerEmail)
  return email ? { email, employee: manager } : null
}

// Approval chains per request type. A missing manager, or one who is the requester, is skipped, so nobody approves their own request.
export function buildChain(type: RequestType, employee: Employee, employeesById: Record<string, Employee>): ApprovalStep[] {
  const requester = lower(employee.email)
  const first = managerOf(employee, employeesById)
  const people: StepApprover[] = []
  const add = (email: string | undefined) => {
    const clean = lower(email)
    if (clean && clean !== requester && !people.some(step => step.kind === 'person' && step.email === clean)) people.push(person(clean))
  }
  let roles: StepApprover[] = [HR]
  if (type === 'requisition') roles = [HR, ADMIN]
  else if (type !== 'revision') add(first?.email)
  else {
    add(first?.email)
    add(managerOf(first?.employee, employeesById)?.email)
    roles = [HR, ADMIN]
  }
  return [...people, ...roles].map(approver => ({ approver, status: 'pending' as const }))
}

export const currentStepIndex = (request: Pick<HrRequest, 'steps'>): number => request.steps.findIndex(step => step.status === 'pending')

export function approverEmailsOf(steps: ApprovalStep[]): string[] {
  const step = steps.find(item => item.status === 'pending')
  return step && step.approver.kind === 'person' ? [step.approver.email] : []
}

export type DecideResult = { ok: true; request: HrRequest } | { ok: false; error: string }

// Only the current step moves. A person step needs that person; a role step needs HR, or admin for either role.
export function decide(request: HrRequest, actorEmail: string, actorIsHr: boolean, decision: 'approve' | 'reject', note = '', now = Date.now(), actorIsAdmin = false): DecideResult {
  if (request.status !== 'pending') return { ok: false, error: 'This request is already closed' }
  const actor = lower(actorEmail)
  if (!actor) return { ok: false, error: 'Sign in to decide' }
  if (actor === lower(request.employeeEmail)) return { ok: false, error: 'You cannot decide your own request' }
  const index = currentStepIndex(request)
  if (index < 0) return { ok: false, error: 'This request has no pending step' }
  const approver = request.steps[index].approver
  const allowed = approver.kind === 'person' ? approver.email === actor : actorIsAdmin || (approver.role === 'hr' && actorIsHr)
  if (!allowed) return { ok: false, error: 'This step is waiting for someone else' }
  const steps = request.steps.map((step, i): ApprovalStep => (i === index ? { ...step, status: decision === 'approve' ? 'approved' : 'rejected', actedBy: actor, actedAt: now, ...(note.trim() ? { note: note.trim() } : {}) } : step))
  const status = decision === 'reject' ? 'rejected' : steps.every(step => step.status === 'approved') ? 'approved' : 'pending'
  return { ok: true, request: { ...request, steps, status, approverEmails: status === 'pending' ? approverEmailsOf(steps) : [] } }
}
