// Settings under the `tasks` key of the one CRM settings document. Pure and browser-safe.
// To add a setting: a field on the type, its default, and its line in the sanitizer.

// One rung: afterHours past the task's time, tell the owner's manager `level` steps up, or everyone with `role`.
export type EscalationStep = { afterHours: number; level: number; role: string }

export type TaskSettings = {
  // Daily work report: how many days after its date a report can still be filed or edited.
  reportDaysBack: number
  // Besides admin, the roles that run recurring tasks and set a task's dependencies and approval.
  manageRoles: string[]
  // Empty: only the follow-up escalation in the `escalation` settings runs.
  escalationSteps: EscalationStep[]
}

export const DEFAULT_TASK_SETTINGS: TaskSettings = { reportDaysBack: 1, manageRoles: ['manager'], escalationSteps: [] }

const whole = (value: unknown, max: number, fallback: number): number => (Number.isInteger(value) && (value as number) >= 0 && (value as number) <= max ? (value as number) : fallback)
const record = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {})

export function sanitizeTaskSettings(raw: unknown): TaskSettings {
  const stored = record(raw)
  const steps = (Array.isArray(stored.escalationSteps) ? stored.escalationSteps : []).map(record).flatMap(step => {
    const afterHours = whole(step.afterHours, 2160, 0)
    const role = typeof step.role === 'string' ? step.role.trim() : ''
    return afterHours ? [{ afterHours, level: role ? 0 : whole(step.level, 3, 1) || 1, role }] : []
  })
  return {
    reportDaysBack: whole(stored.reportDaysBack, 31, DEFAULT_TASK_SETTINGS.reportDaysBack),
    manageRoles: Array.isArray(stored.manageRoles) ? stored.manageRoles.filter((role): role is string => typeof role === 'string' && role !== '') : DEFAULT_TASK_SETTINGS.manageRoles,
    escalationSteps: steps.sort((a, b) => a.afterHours - b.afterHours).slice(0, 5),
  }
}
