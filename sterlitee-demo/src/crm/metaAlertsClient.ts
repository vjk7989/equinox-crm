// Pure helpers for the Meta Alerts tab: rows come from meta_alerts and meta_audit.
export type AlertRow = { id: string; at: string; kind: string; campaignId: string; campaignName: string; value: number; threshold: number; text: string; autoPaused: boolean }
export type AuditRow = { id: string; at: string; by: string; source: string; action: string; objectName: string; before: unknown; after: unknown; result: string; error: string }
export type ChipKind = 'ok' | 'warn' | 'bad'

// Firestore returns a Timestamp; the alert doc itself holds an ISO string.
export function toIso(value: unknown): string {
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : ''
  }
  const raw = value as { toDate?: () => Date; seconds?: unknown } | null
  const when = typeof value === 'number' ? new Date(value) : raw && typeof raw.toDate === 'function' ? raw.toDate() : raw && typeof raw.seconds === 'number' ? new Date(raw.seconds * 1000) : null
  return when && Number.isFinite(when.getTime()) ? when.toISOString() : ''
}

const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
const str = (value: unknown) => (typeof value === 'string' ? value : '')

export function parseAlert(id: string, data: Record<string, unknown>): AlertRow {
  return { id, at: toIso(data.at), kind: str(data.kind), campaignId: str(data.campaignId), campaignName: str(data.campaignName), value: num(data.value), threshold: num(data.threshold), text: str(data.text), autoPaused: data.autoPaused === true }
}

export function parseAudit(id: string, data: Record<string, unknown>): AuditRow {
  return { id, at: toIso(data.at), by: str(data.by), source: str(data.source), action: str(data.action), objectName: str(data.objectName) || str(data.objectId), before: data.before, after: data.after, result: str(data.result), error: str(data.error) }
}

export const rupees = (value: number): string => {
  const n = Number(value)
  return Number.isFinite(n) ? (n < 0 ? '-' : '') + '₹' + Math.abs(Math.round(n)).toLocaleString('en-IN') : '–'
}

// "19 Dec, 5:30 pm" in India time; empty for a missing or invalid time.
export function istTime(iso: string): string {
  const time = new Date(iso)
  if (!iso || !Number.isFinite(time.getTime())) return ''
  return time.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true })
}

const KINDS: Record<string, string> = { 'spend-cap': 'Daily spend limit', 'cpl-jump': 'Cost per lead jump' }
export const kindLabel = (kind: string): string => (Object.prototype.hasOwnProperty.call(KINDS, kind) ? KINDS[kind] : kind || 'Alert')

export const campaignLabel = (row: AlertRow): string => row.campaignName.trim() || row.campaignId || 'Whole account'

export const valueText = (row: AlertRow): string => `${rupees(row.value)} vs ${rupees(row.threshold)}`

const SOURCES: Record<string, string> = { user: 'Person', approval: 'Approval', 'auto-pause': 'Auto-pause' }
export const sourceLabel = (source: string): string => (Object.prototype.hasOwnProperty.call(SOURCES, source) ? SOURCES[source] : source || '-')

const ACTIONS: Record<string, string> = { 'budget:daily_budget': 'Daily budget', 'budget:lifetime_budget': 'Lifetime budget', 'status:status': 'Status', 'publish:status': 'Publish', setBudget: 'Budget change', setSpendCap: 'Account spending cap', setStatus: 'Pause/resume' }
export const actionLabel = (action: string): string => (Object.prototype.hasOwnProperty.call(ACTIONS, action) ? ACTIONS[action] : action)

const isBudget = (action: string) => action.endsWith('_budget') || action === 'setBudget' || action === 'setSpendCap'
const valueOf = (value: unknown, budget: boolean): string => (value === undefined || value === null || value === '' ? '-' : budget && typeof value === 'number' ? rupees(value) : typeof value === 'object' ? ((value as { status?: unknown }).status !== undefined ? String((value as { status?: unknown }).status) : '...') : String(value))

// "Daily budget: ₹1,000 → ₹1,500"
export function changeText(row: AuditRow): string {
  const label = actionLabel(row.action)
  if (row.before === undefined && row.after === undefined) return label
  return `${label}: ${valueOf(row.before, isBudget(row.action))} → ${valueOf(row.after, isBudget(row.action))}`
}

export const resultKind = (result: string): ChipKind => (result === 'ok' ? 'ok' : result === 'error' ? 'bad' : 'warn')
const RESULTS: Record<string, string> = { ok: 'Done', error: 'Failed', 'pending-approval': 'Awaiting approval', stale: 'Out of date' }
export const resultLabel = (result: string): string => (Object.prototype.hasOwnProperty.call(RESULTS, result) ? RESULTS[result] : result || '-')

// Rows without a time sort last.
export const newestFirst = <TRow extends { at: string }>(rows: TRow[]): TRow[] => [...rows].sort((a, b) => b.at.localeCompare(a.at))
