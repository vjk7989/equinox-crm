// Weighted lead assignment: among the people an intake may use, pick the best by availability, open workload and 90-day conversion,
// each weighted by the admin. Pure; the Firestore reads live in assignStore.ts.
export type AssignSettings = {
  enabled: boolean
  weights: { availability: number; openLeads: number; conversion: number }
  eligibleRoles: string[]
  requireReason: boolean
  reclaimOrphans: boolean
}
export type Candidate = { name: string; index: number; role: string; away: boolean; openLeads: number; won90: number; total90: number }
type Row = Record<string, unknown>

export const DEFAULT_ASSIGN: AssignSettings = { enabled: true, weights: { availability: 40, openLeads: 30, conversion: 30 }, eligibleRoles: ['executive', 'manager'], requireReason: true, reclaimOrphans: true }
export const CONVERSION_DAYS = 90
// A lead that reached this status counts as converted (the app's Booked / Sold status id).
export const WON_STATUS = 'sm-sold'
const ROLE_ID = /^[\w-]{1,30}$/

const isRecord = (value: unknown): value is Row => typeof value === 'object' && value !== null && !Array.isArray(value)
const weight = (value: unknown, fallback: number) => {
  const number = Number(value)
  return Number.isFinite(number) && value !== '' && value !== null ? Math.min(100, Math.max(0, Math.round(number))) : fallback
}

export function sanitizeAssign(raw: unknown): AssignSettings {
  const stored = isRecord(raw) ? raw : {}
  const weights = isRecord(stored.weights) ? stored.weights : {}
  const roles = Array.isArray(stored.eligibleRoles) ? [...new Set(stored.eligibleRoles.filter((role): role is string => typeof role === 'string' && ROLE_ID.test(role)))].slice(0, 20) : DEFAULT_ASSIGN.eligibleRoles
  return {
    enabled: typeof stored.enabled === 'boolean' ? stored.enabled : DEFAULT_ASSIGN.enabled,
    weights: { availability: weight(weights.availability, DEFAULT_ASSIGN.weights.availability), openLeads: weight(weights.openLeads, DEFAULT_ASSIGN.weights.openLeads), conversion: weight(weights.conversion, DEFAULT_ASSIGN.weights.conversion) },
    eligibleRoles: [...roles],
    requireReason: typeof stored.requireReason === 'boolean' ? stored.requireReason : DEFAULT_ASSIGN.requireReason,
    reclaimOrphans: typeof stored.reclaimOrphans === 'boolean' ? stored.reclaimOrphans : DEFAULT_ASSIGN.reclaimOrphans,
  }
}

// People who are away are left out while anyone is available; the weights then rank the available ones. Only when everyone is away do all
// take part. Highest weighted score wins; a tie goes to whoever comes first after the rotation pointer, so equal people still take turns.
export function pickWeighted(everyone: Candidate[], nextIndex: number, settings: AssignSettings, listSize: number): { exec: string; nextIndex: number } | null {
  if (!everyone.length) return null
  const { availability, openLeads, conversion } = settings.weights
  const total = availability + openLeads + conversion
  // All weights zero means plain rotation over everyone, away or not.
  const candidates = total > 0 && everyone.some(item => !item.away) ? everyone.filter(item => !item.away) : everyone
  const maxOpen = Math.max(...candidates.map(item => item.openLeads))
  // The team rate counts everyone's record, including people who are away today.
  const wonAll = everyone.reduce((sum, item) => sum + item.won90, 0)
  const totalAll = everyone.reduce((sum, item) => sum + item.total90, 0)
  const teamRate = totalAll ? wonAll / totalAll : 0
  const size = Math.max(1, listSize)
  // The stored pointer keeps counting up like the round-robin one, so switching weighting on or off needs no migration.
  const pointer = Number.isInteger(nextIndex) && nextIndex >= 0 ? nextIndex : 0
  const start = pointer % size
  const turn = (item: Candidate) => (item.index - start + size) % size
  const scoreOf = (item: Candidate) => {
    if (!total) return 0
    const load = maxOpen ? 1 - item.openLeads / maxOpen : 1
    // Someone with no leads in the window gets the team rate, so a newcomer is neither favoured nor penalised.
    const rate = item.total90 ? item.won90 / item.total90 : teamRate
    return (availability * (item.away ? 0 : 1) + openLeads * load + conversion * rate) / total
  }
  const ranked = [...candidates].sort((a, b) => turn(a) - turn(b))
  let best = ranked[0]
  for (const item of ranked) if (scoreOf(item) > scoreOf(best) + 1e-9) best = item
  return { exec: best.name, nextIndex: pointer + turn(best) + 1 }
}

// Names the admin listed for the integration, limited to eligible roles. A person whose role is unknown stays in;
// if nobody is eligible the whole list is used, so lead capture never stops.
export function eligibleNames(names: string[], roleOf: (name: string) => string, settings: AssignSettings): number[] {
  const all = names.map((_, index) => index)
  const kept = all.filter(index => !roleOf(names[index]) || settings.eligibleRoles.includes(roleOf(names[index])))
  return kept.length ? kept : all
}

// Role of every active or invited person, keyed by lower-case name, from the access document.
export function staffRoles(accessDoc: unknown): Record<string, string> {
  const data = (accessDoc as { doc?: { users?: unknown; overrides?: unknown } } | null | undefined)?.doc
  const overrides = isRecord(data?.overrides) ? data.overrides : {}
  const roles: Record<string, string> = { admin: 'admin' }
  for (const user of Array.isArray(data?.users) ? data.users : []) {
    if (!isRecord(user) || typeof user.name !== 'string' || typeof user.email !== 'string') continue
    const override = overrides[user.email.trim().toLowerCase()]
    const role = isRecord(override) && typeof override.roleId === 'string' ? override.roleId : typeof user.roleId === 'string' ? user.roleId : ''
    roles[user.name.trim().toLowerCase()] = role
  }
  return roles
}

// A person changed a lead's owner by hand (a signed-in editor, not intake or a system job); the reason travels on the lead.
export type Reassignment = { from: string; to: string; by: string; reason: string }
export function reassignment(before: Row | null, after: Row): Reassignment | null {
  const by = typeof after.updatedBy === 'string' ? after.updatedBy.trim() : ''
  const reason = typeof after.reassignReason === 'string' ? after.reassignReason.trim().slice(0, 300) : ''
  const was = typeof before?.execEmail === 'string' ? before.execEmail.trim().toLowerCase() : ''
  const now = typeof after.execEmail === 'string' ? after.execEmail.trim().toLowerCase() : ''
  // Manual only when this very write set a person as editor (or carried a reason); an inherited old updatedBy is not a person acting now.
  if (!before || !by.includes('@') || !was || was === now || (before.updatedBy === after.updatedBy && !reason)) return null
  const name = (row: Row) => (typeof row.exec === 'string' ? row.exec : '')
  return { from: name(before) || was, to: name(after) || now, by, reason }
}
export const reassignBody = (change: Reassignment): string => `Reassigned from ${change.from} to ${change.to} by ${change.by}. Reason: ${change.reason || '(none given)'}`

// The client asks for the reason before a manual reassignment when the admin requires it.
// trim() keeps zero-width characters, so strip those too when judging and storing a reason.
export const cleanReason = (reason: string): string => reason.replace(/^[\s\u200b-\u200d\u2060\ufeff]+|[\s\u200b-\u200d\u2060\ufeff]+$/g, '')
export const reasonError = (settings: AssignSettings, reason: string): string => (settings.requireReason && !cleanReason(reason) ? 'Give a reason for the reassignment' : '')

// Counts per owner name from live leads: open ones, and leads created in the last 90 days with how many of them were won.
export function ownerStats(leads: Row[], finalIds: ReadonlySet<string>, now: Date, createdMs: (lead: Row) => number): Record<string, { open: number; won90: number; total90: number }> {
  const since = now.getTime() - CONVERSION_DAYS * 86_400_000
  const stats: Record<string, { open: number; won90: number; total90: number }> = {}
  for (const lead of leads) {
    if (lead.archived === true || lead.archived === 1) continue
    const key = (typeof lead.exec === 'string' ? lead.exec : '').trim().toLowerCase()
    if (!key) continue
    const entry = (stats[key] ??= { open: 0, won90: 0, total90: 0 })
    const status = String(lead.status ?? '')
    if (!finalIds.has(status)) entry.open++
    if (createdMs(lead) >= since) {
      entry.total90++
      if (status === WON_STATUS) entry.won90++
    }
  }
  return stats
}
