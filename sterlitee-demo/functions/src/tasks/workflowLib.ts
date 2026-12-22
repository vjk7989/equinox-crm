// Admin-defined workflows: a straight list of steps, so there is nothing to loop. Pure.
import type { Approver } from '../crm/approvalsLib'

export const MAX_STEPS = 20

export type StartValues = { projectId: string; departmentId: string; priority: string; amount: number }
// amount is in paise and compares as a number; the others compare as text.
export type Condition = { field: keyof StartValues; op: 'is' | 'isNot' | 'atLeast' | 'below'; value: string | number }
export type Step = { id: string; title: string; kind: 'task' | 'approval'; who: Approver; dueDays: number; when?: Condition }
// startRoles empty: any staff member may start it. Admins always may.
export type Definition = { name: string; description: string; startRoles: string[]; steps: Step[] }

type Row = Record<string, unknown>
const row = (value: unknown): Row => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Row) : {})
const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const FIELDS = ['projectId', 'departmentId', 'priority', 'amount']

function conditionOf(raw: unknown): Condition | null {
  const given = row(raw)
  const field = text(given.field, 40) as keyof StartValues
  const op = given.op as Condition['op']
  if (!FIELDS.includes(field)) return null
  if (field === 'amount') return ['is', 'isNot', 'atLeast', 'below'].includes(op) && Number.isSafeInteger(given.value) ? { field, op, value: given.value as number } : null
  const value = text(given.value, 200)
  return (op === 'is' || op === 'isNot') && value ? { field, op, value } : null
}

function whoOf(raw: unknown): Approver | null {
  const given = row(raw)
  if (given.kind === 'role') {
    const role = text(given.role, 60).toLowerCase()
    return role ? { kind: 'role', role } : null
  }
  if (given.kind === 'person') {
    const email = text(given.email, 254).toLowerCase()
    return /^[^\s@/]+@[^\s@/]+$/.test(email) ? { kind: 'person', email } : null
  }
  return null
}

// Refuses rather than repairs: what the admin saves is what will run.
export function parseDefinition(raw: unknown): { ok: true; value: Definition } | { ok: false; error: string } {
  const given = row(raw)
  const name = text(given.name, 120)
  if (!name) return { ok: false, error: 'Give the workflow a name' }
  if (!Array.isArray(given.steps) || !given.steps.length || given.steps.length > MAX_STEPS) return { ok: false, error: `A workflow has 1 to ${MAX_STEPS} steps` }
  const steps: Step[] = []
  for (const [index, entry] of given.steps.entries()) {
    const step = row(entry)
    const at = `Step ${index + 1}`
    const title = text(step.title, 160)
    if (!title) return { ok: false, error: `${at}: give it a title` }
    if (step.kind !== 'task' && step.kind !== 'approval') return { ok: false, error: `${at}: choose task or approval` }
    const who = whoOf(step.who)
    if (!who) return { ok: false, error: `${at}: choose a role or a person` }
    const dueDays = step.dueDays ?? 0
    if (!Number.isInteger(dueDays) || (dueDays as number) < 0 || (dueDays as number) > 365) return { ok: false, error: `${at}: due days must be 0 to 365` }
    const when = step.when === undefined || step.when === null ? undefined : conditionOf(step.when)
    if (when === null) return { ok: false, error: `${at}: the condition is not valid` }
    steps.push({ id: `s${index + 1}`, title, kind: step.kind, who, dueDays: dueDays as number, ...(when ? { when } : {}) })
  }
  // An empty list means anyone, so a value that cannot be read is refused rather than emptied.
  const listed = given.startRoles ?? []
  if (!Array.isArray(listed) || listed.some(role => !text(role, 60))) return { ok: false, error: 'Choose who may start it from the list of roles' }
  const startRoles = [...new Set(listed.map(role => text(role, 60).toLowerCase()))].slice(0, 50)
  return { ok: true, value: { name, description: text(given.description, 1000), startRoles, steps } }
}

export function matches(condition: Condition | undefined, values: StartValues): boolean {
  if (!condition) return true
  const actual = values[condition.field]
  if (condition.op === 'is') return actual === condition.value
  if (condition.op === 'isNot') return actual !== condition.value
  return condition.op === 'atLeast' ? Number(actual) >= Number(condition.value) : Number(actual) < Number(condition.value)
}

// The first step at or after `from` whose condition holds; steps.length when none is left.
export function nextStep(steps: Step[], values: StartValues, from: number): number {
  let index = from
  while (index < steps.length && !matches(steps[index].when, values)) index += 1
  return index
}
