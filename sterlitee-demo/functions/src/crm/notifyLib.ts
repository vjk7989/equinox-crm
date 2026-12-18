// Pure notification planning; the triggers in notify.ts only read, call these and write.
type Row = Record<string, unknown>
export type Notification = { id: string; data: { toEmail: string; kind: 'lead_assigned' | 'task_due'; leadId: string; title: string; at: string; read: false } }

export const DUE_WINDOW_MS = 15 * 60_000
const IST_OFFSET = '+05:30'

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
const hourOf = (at: Date) => at.toISOString().slice(0, 13).replace(/\D/g, '')

// Stored task times without a zone are India time, as in the calendar sync.
export const startMs = (value: unknown): number => {
  const raw = text(value)
  return Date.parse(/(Z|[+-]\d{2}:?\d{2})$/i.test(raw) ? raw : raw + IST_OFFSET)
}

// The new owner is told when a lead is created for them or handed to them; the id makes a replay overwrite, not duplicate.
export function planAssignment(before: Row | null, after: Row | null, leadId: string, at: Date): Notification | null {
  const toEmail = text(after?.execEmail).toLowerCase()
  if (!after || !toEmail || toEmail === text(before?.execEmail).toLowerCase()) return null
  const name = text(after.name)
  return { id: `${leadId}-assign-${toEmail}-${hourOf(at)}`, data: { toEmail, kind: 'lead_assigned', leadId, title: name ? `New lead assigned: ${name}` : 'New lead assigned', at: at.toISOString(), read: false } }
}

// Open tasks starting in the next 15 minutes; the fixed id means each task notifies once however often the job runs.
export function planDueTasks(tasks: { id: string; data: Row }[], now: Date): Notification[] {
  const from = now.getTime()
  const planned: Notification[] = []
  for (const { id, data } of tasks) {
    const start = startMs(data.start)
    const toEmail = text(data.execEmail).toLowerCase()
    if ((data.status !== 'Open' && data.status !== undefined) || !toEmail || Number.isNaN(start) || start < from || start >= from + DUE_WINDOW_MS) continue
    planned.push({ id: `${id}-due`, data: { toEmail, kind: 'task_due', leadId: text(data.leadId), title: text(data.title) || 'Task due soon', at: now.toISOString(), read: false } })
  }
  return planned
}
