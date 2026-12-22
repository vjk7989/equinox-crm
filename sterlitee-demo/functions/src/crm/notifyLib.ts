// Pure notification planning; the triggers in notify.ts only read, call these and write.
type Row = Record<string, unknown>
export type Notification = { id: string; data: { toEmail: string; kind: 'lead_assigned' | 'task_due' | 'followup_escalated'; leadId: string; title: string; at: string; read: false } }

export const DUE_WINDOW_MS = 15 * 60_000
const IST_OFFSET = '+05:30'
export const FIRST_DATED_MS = Date.UTC(1971, 0, 1)

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
const hourOf = (at: Date) => at.toISOString().slice(0, 13).replace(/\D/g, '')

// Stored task times without a zone are India time, as in the calendar sync.
// NaN for an undated task: no date, or the 1970 an earlier build stored for a missing one. It is never due or late.
export const startMs = (value: unknown): number => {
  const raw = text(value)
  const at = Date.parse(/(Z|[+-]\d{2}:?\d{2})$/i.test(raw) ? raw : raw + IST_OFFSET)
  return at >= FIRST_DATED_MS ? at : Number.NaN
}

// The new owner is told when a lead is created for them or handed to them; the id makes a replay overwrite, not duplicate.
export function planAssignment(before: Row | null, after: Row | null, leadId: string, at: Date): Notification | null {
  const toEmail = text(after?.execEmail).toLowerCase()
  if (!after || !toEmail || toEmail === text(before?.execEmail).toLowerCase()) return null
  const name = text(after.name)
  return { id: `${leadId}-assign-${toEmail}-${hourOf(at)}`, data: { toEmail, kind: 'lead_assigned', leadId, title: name ? `New lead assigned: ${name}` : 'New lead assigned', at: at.toISOString(), read: false } }
}

// A task in any other status, an admin-added one included, is still to be done.
export const CLOSED_TASK_STATUSES = ['Done', 'Cancelled']

// Open tasks starting in the next 15 minutes; the fixed id means each task notifies once however often the job runs.
export function planDueTasks(tasks: { id: string; data: Row }[], now: Date): Notification[] {
  const from = now.getTime()
  const planned: Notification[] = []
  for (const { id, data } of tasks) {
    const start = startMs(data.start)
    const toEmail = text(data.execEmail).toLowerCase()
    if (data.archived === true || CLOSED_TASK_STATUSES.includes(String(data.status)) || !toEmail || Number.isNaN(start) || start < from || start >= from + DUE_WINDOW_MS) continue
    planned.push({ id: `${id}-due`, data: { toEmail, kind: 'task_due', leadId: text(data.leadId), title: text(data.title) || 'Task due soon', at: now.toISOString(), read: false } })
  }
  return planned
}

// --- Escalation of overdue follow-ups ---
export type EscalationSettings = { enabled: boolean; afterHours: number; fallbackRole: string }
export const DEFAULT_ESCALATION: EscalationSettings = { enabled: true, afterHours: 4, fallbackRole: 'manager' }
// Older than this the job stops looking: a task that was never escalated by then is history, not a live miss.
export const ESCALATION_WINDOW_DAYS = 14

export function sanitizeEscalation(raw: unknown): EscalationSettings {
  const stored = typeof raw === 'object' && raw !== null ? (raw as Row) : {}
  const hours = Number(stored.afterHours)
  const role = text(stored.fallbackRole)
  return {
    enabled: typeof stored.enabled === 'boolean' ? stored.enabled : DEFAULT_ESCALATION.enabled,
    afterHours: Number.isFinite(hours) && stored.afterHours !== '' && stored.afterHours !== null ? Math.min(720, Math.max(1, Math.round(hours))) : DEFAULT_ESCALATION.afterHours,
    fallbackRole: /^[\w-]{1,30}$/.test(role) ? role : DEFAULT_ESCALATION.fallbackRole,
  }
}

export type Employee = { email?: unknown; managerEmail?: unknown; managerEmpId?: unknown; status?: unknown; id?: string }

// The owner's team lead from the HR reporting line (manager employee id first, then the manager email); '' when none is set,
// or when the lead has left HR (exited) or is deactivated in access (`inactive`), so the managers hear about it instead.
export function teamLeadEmail(ownerEmail: string, employees: Employee[], inactive: ReadonlySet<string> = new Set()): string {
  const owner = text(ownerEmail).toLowerCase()
  const person = owner ? employees.find(item => text(item.email).toLowerCase() === owner) : undefined
  if (!person) return ''
  const boss = person.managerEmpId ? employees.find(item => item.id === person.managerEmpId) : undefined
  const email = text(boss?.email).toLowerCase() || text(person.managerEmail).toLowerCase()
  const gone = employees.some(item => text(item.email).toLowerCase() === email && item.status === 'exited') || boss?.status === 'exited' || inactive.has(email)
  return email === owner || gone ? '' : email
}

// People the access document no longer treats as Active (status or override), so they are never picked as a team lead.
export function inactiveEmails(accessDoc: unknown): Set<string> {
  const data = (accessDoc as { doc?: { users?: unknown; overrides?: unknown; removed?: unknown } } | null | undefined)?.doc
  const overrides = typeof data?.overrides === 'object' && data.overrides !== null ? (data.overrides as Record<string, Row>) : {}
  const out = new Set<string>(Array.isArray(data?.removed) ? data.removed.map(item => text(item).toLowerCase()) : [])
  for (const user of Array.isArray(data?.users) ? (data.users as Row[]) : []) {
    const email = text(user?.email).toLowerCase()
    if (email && (text(overrides[email]?.status) || text(user?.status)) !== 'Active') out.add(email)
  }
  return out
}

// Active (or invited) people holding a role, from the access document, including per-person role overrides.
export function emailsWithRole(accessDoc: unknown, role: string): string[] {
  const data = (accessDoc as { doc?: { users?: unknown; overrides?: unknown; removed?: unknown } } | null | undefined)?.doc
  const overrides = typeof data?.overrides === 'object' && data.overrides !== null ? (data.overrides as Record<string, Row>) : {}
  const removed = new Set(Array.isArray(data?.removed) ? data.removed.map(item => text(item).toLowerCase()) : [])
  const emails: string[] = []
  for (const user of Array.isArray(data?.users) ? (data.users as Row[]) : []) {
    const email = text(user?.email).toLowerCase()
    const override = overrides[email]
    const roleId = text(override?.roleId) || text(user?.roleId)
    const status = text(override?.status) || text(user?.status)
    if (email && !removed.has(email) && roleId === role && status === 'Active') emails.push(email)
  }
  return [...new Set(emails)]
}

export type Escalation = { taskId: string; leadId: string; gateId: string; notes: Notification[]; recipients: string[]; title: string; hoursLate: number }

// Open tasks overdue by more than afterHours. `recipientsOf(ownerEmail)` is the team lead, else the fallback role; none means nobody is told.
// The gate id is per task, so a task is escalated once however many runs find it late.
export function planEscalations(tasks: { id: string; data: Row }[], now: Date, settings: EscalationSettings, recipientsOf: (ownerEmail: string) => string[]): Escalation[] {
  const limit = now.getTime() - settings.afterHours * 3_600_000
  const oldest = now.getTime() - ESCALATION_WINDOW_DAYS * 86_400_000
  const planned: Escalation[] = []
  for (const { id, data } of tasks) {
    const start = startMs(data.start)
    const leadId = text(data.leadId)
    // Overdue by more than the limit: a task exactly that late is not escalated yet.
    if (!settings.enabled || data.archived === true || CLOSED_TASK_STATUSES.includes(String(data.status)) || !leadId || Number.isNaN(start) || start >= limit || start < oldest) continue
    const owner = text(data.execEmail).toLowerCase()
    const recipients = [...new Set(recipientsOf(owner).map(email => email.toLowerCase()).filter(email => email && email !== owner))]
    if (!recipients.length) continue
    const hoursLate = Math.floor((now.getTime() - start) / 3_600_000)
    const title = `Overdue ${hoursLate}h: ${text(data.title) || 'Follow-up'}${text(data.exec) ? ` (${text(data.exec)})` : ''}`
    planned.push({
      taskId: id, leadId, gateId: `esc-${id}`, recipients, title, hoursLate,
      notes: recipients.map(toEmail => ({ id: `${id}-esc-${toEmail}`, data: { toEmail, kind: 'followup_escalated' as const, leadId, title, at: now.toISOString(), read: false as const } })),
    })
  }
  return planned
}
