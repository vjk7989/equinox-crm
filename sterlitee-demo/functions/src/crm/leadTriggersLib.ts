// Pure rules for the lead and visit triggers; no Firestore here so replay behaviour is easy to test.
export type FollowUp = { kind: 'call' | 'task'; dueInHours: number }
export type StatusRule = { id: string; isFinal: boolean; dealDriven?: boolean; followUp?: FollowUp }
export type Row = Record<string, unknown>

export const FRESH_VISIT_DONE = 'sm-fresh-visit-done'
export const REVISIT_DONE = 'sm-revisit-done'
export const CANCELLED_VISIT_STATUS = 'Cancelled'
// A visit never pulls a lead out of these, whatever the settings say (negotiation and later are driven by deals).
const BEYOND_VISITS = ['sm-negotiation', 'sm-sold', 'sm-lost']
const TASK_MINUTES = 30

const isRecord = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value)

// Mirrors the client sanitiser in src/crm/leadStatuses.ts: kind call|task, whole hours 1..720.
export function parseStatusRules(stored: unknown): StatusRule[] {
  const statuses = (stored as { doc?: { statuses?: unknown } } | null | undefined)?.doc?.statuses
  if (!Array.isArray(statuses)) return []
  const rules: StatusRule[] = []
  for (const item of statuses) {
    if (!isRecord(item) || typeof item.id !== 'string') continue
    const rule: StatusRule = { id: item.id, isFinal: item.isFinal === true, ...(item.dealDriven === true ? { dealDriven: true } : {}) }
    const followUp = item.followUp
    if (isRecord(followUp) && (followUp.kind === 'call' || followUp.kind === 'task')) {
      const hours = Math.round(Number(followUp.dueInHours))
      if (hours >= 1 && hours <= 720) rule.followUp = { kind: followUp.kind, dueInHours: hours }
    }
    rules.push(rule)
  }
  return rules
}

export const hourStamp = (date: Date): string => date.toISOString().slice(0, 13).replace(/\D/g, '')

export type LeadPlan = { task: { id: string; data: Row } | null; cancelOpenWork: boolean }

// before/after are the lead document data (null when absent); `at` is the change time so a replay gives identical ids.
export function planLeadChange(before: Row | null, after: Row | null, leadId: string, rules: StatusRule[], at: Date): LeadPlan {
  const none: LeadPlan = { task: null, cancelOpenWork: false }
  if (!after || typeof after.status !== 'string' || before?.status === after.status) return none
  const rule = rules.find(item => item.id === after.status)
  if (!rule) return none
  if (rule.isFinal) return { task: null, cancelOpenWork: true }
  if (!rule.followUp) return none
  const due = new Date(at.getTime() + rule.followUp.dueInHours * 3_600_000)
  const name = typeof after.name === 'string' ? after.name : ''
  return {
    cancelOpenWork: false,
    task: {
      id: `fu-${leadId}-${rule.id}-${hourStamp(at)}`,
      data: {
        title: `${rule.followUp.kind === 'call' ? 'Call' : 'Follow up'}: ${name}`.trim(), kind: rule.followUp.kind, leadId, lead: name,
        exec: typeof after.exec === 'string' ? after.exec : '', execEmail: typeof after.execEmail === 'string' ? after.execEmail.trim().toLowerCase() : '',
        project: typeof after.project === 'string' ? after.project : '',
        start: due.toISOString(), end: new Date(due.getTime() + TASK_MINUTES * 60_000).toISOString(), status: 'Open', notes: 'Auto follow-up from status change',
      },
    },
  }
}

export type VisitStates = Record<string, 'open' | 'done' | 'cancelled'>

export const isOpenTask = (row: Row) => row.status === 'Open' || row.status === undefined

// The visit just became done: returns the lead status to set, or null when nothing should change.
export function planVisitDone(before: Row | null, after: Row | null, states: VisitStates, otherDoneVisits: number, leadStatus: unknown, rules: StatusRule[]): string | null {
  // Visits created by the history backfill (legacy) record the past; they must not move the lead.
  if (!after || after.legacy === true || states[String(after.status)] !== 'done') return null
  if (before && states[String(before.status)] === 'done') return null
  const target = otherDoneVisits === 0 ? FRESH_VISIT_DONE : REVISIT_DONE
  const current = rules.find(rule => rule.id === leadStatus)
  if (leadStatus === target || current?.isFinal || current?.dealDriven || BEYOND_VISITS.includes(String(leadStatus))) return null
  if (leadStatus === REVISIT_DONE && target === FRESH_VISIT_DONE) return null
  return target
}
