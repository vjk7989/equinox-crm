// Villa controls: block/extend/release, restriction guard, status tracking. Pure, no imports; times are ms.
export type MapTrack = 'sales' | 'agreement' | 'registration' | 'construction'
export const MAP_TRACKS: MapTrack[] = ['sales', 'agreement', 'registration', 'construction']

export type InventoryControls = { blockHours: number; extendHours: number; maxExtensions: number; blockRoles: string[]; velocityPerMonth: number; mapTrack: MapTrack }

export const DEFAULT_INVENTORY_CONTROLS: InventoryControls = { blockHours: 48, extendHours: 24, maxExtensions: 1, blockRoles: ['admin', 'manager', 'executive'], velocityPerMonth: 5, mapTrack: 'sales' }

const HOUR = 3600000

function count(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback
}

export function sanitizeInventoryControls(raw: unknown): InventoryControls {
  const input = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  const roles = Array.isArray(input.blockRoles) ? [...new Set(input.blockRoles.filter((r): r is string => typeof r === 'string').map(r => r.trim()).filter(Boolean))] : null
  const d = DEFAULT_INVENTORY_CONTROLS
  return {
    blockHours: count(input.blockHours, d.blockHours, 1, 24 * 90),
    extendHours: count(input.extendHours, d.extendHours, 1, 24 * 90),
    maxExtensions: count(input.maxExtensions, d.maxExtensions, 0, 20),
    blockRoles: roles ?? [...d.blockRoles],
    velocityPerMonth: count(input.velocityPerMonth, d.velocityPerMonth, 0, 100000),
    mapTrack: MAP_TRACKS.includes(input.mapTrack as MapTrack) ? input.mapTrack as MapTrack : d.mapTrack,
  }
}

export type UnitBlock = { by: string; byName: string; at: number; until: number; extensions: number; leadId?: string }
export type UnitRestriction = { typeId: string; reason: string; by: string; at: number }
export type UnitLike = {
  id: string
  status: string
  block?: UnitBlock | null
  restriction?: UnitRestriction | null
  agreementStatus?: string
  registrationStatus?: string
  constructionStatus?: string
  ownerParty?: string
  ownerSharePct?: number
}
export type Actor = { email: string; name?: string; role: string }
// Status names come from the admin's unit status list; callers pass them in.
export type StatusRules = { holdStatus: string; availableStatus: string; bookableStatuses: string[] }

export type UnitEventKind = 'block' | 'extend' | 'release' | 'expire' | 'track' | 'status' | 'restrict' | 'lift' | 'owner'
// `field` is set only on track events (which track changed).
export type UnitEvent = { unitId: string; kind: UnitEventKind; from: string; to: string; by: string; at: number; field?: string }
export type Plan = { ok: true; patch: Record<string, unknown>; event: UnitEvent } | { ok: false; reason: string }

// Null-safe. B1.1 must store block.by lower-cased so it matches the server rule (firestore.rules compares email lower-cased).
const norm = (x: unknown) => String(x ?? '').trim().toLowerCase()
const same = (a: unknown, b: unknown) => norm(a) === norm(b)
const activeBlock = (unit: UnitLike, now: number): UnitBlock | null => unit.block && unit.block.until > now ? unit.block : null
const isHolder = (block: UnitBlock, actor: Actor) => norm(block.by) !== '' && same(block.by, actor.email)
const extensionsOf = (block: UnitBlock) => typeof block.extensions === 'number' && Number.isFinite(block.extensions) ? block.extensions : 0
const fail = (reason: string): Plan => ({ ok: false, reason })
const isBookable = (unit: UnitLike, rules: StatusRules) => rules.bookableStatuses.some(s => same(s, unit.status))

// Admin is always allowed, even if removed from blockRoles.
const canBlock = (actor: Actor, controls: InventoryControls) => actor.role === 'admin' || controls.blockRoles.includes(actor.role)

export function planBlock(unit: UnitLike, actor: Actor, now: number, controls: InventoryControls, rules: StatusRules, leadId?: string): Plan {
  if (!canBlock(actor, controls)) return fail('Your role cannot block villas')
  if (unit.restriction) return fail('This villa is restricted')
  const current = activeBlock(unit, now)
  if (current) return fail(isHolder(current, actor) ? 'You already hold this villa' : `Already blocked by ${current.byName || current.by}`)
  if (!isBookable(unit, rules)) return fail('This villa is not available to block')
  const block: UnitBlock = { by: actor.email, byName: actor.name ?? actor.email, at: now, until: now + controls.blockHours * HOUR, extensions: 0, ...(leadId ? { leadId } : {}) }
  return { ok: true, patch: { block, status: rules.holdStatus }, event: { unitId: unit.id, kind: 'block', from: unit.status, to: rules.holdStatus, by: actor.email, at: now } }
}

export function planExtend(unit: UnitLike, actor: Actor, now: number, controls: InventoryControls): Plan {
  if (!canBlock(actor, controls)) return fail('Your role cannot extend blocks')
  if (unit.restriction) return fail('This villa is restricted')
  const current = activeBlock(unit, now)
  if (!current) return fail('This villa has no active block')
  if (!isHolder(current, actor) && actor.role !== 'admin') return fail(`Blocked by ${current.byName || current.by}`)
  if (extensionsOf(current) >= controls.maxExtensions) return fail('No extensions left')
  const until = current.until + controls.extendHours * HOUR
  return { ok: true, patch: { block: { ...current, until, extensions: extensionsOf(current) + 1 } }, event: { unitId: unit.id, kind: 'extend', from: String(current.until), to: String(until), by: actor.email, at: now } }
}

export function planRelease(unit: UnitLike, actor: Actor, now: number, rules: StatusRules): Plan {
  if (unit.restriction) return fail('This villa is restricted')
  const current = activeBlock(unit, now)
  if (!current) return fail('This villa has no active block')
  if (!isHolder(current, actor) && actor.role !== 'admin') return fail(`Blocked by ${current.byName || current.by}`)
  return { ok: true, patch: { block: null, status: rules.availableStatus }, event: { unitId: unit.id, kind: 'release', from: unit.status, to: rules.availableStatus, by: actor.email, at: now } }
}

export type ExpiredBlock = { unitId: string; patch: Record<string, unknown>; event: UnitEvent }
// Blocks past their end. The status returns to available only if the villa is still on hold.
export function expiredBlocks(units: UnitLike[], now: number, rules: StatusRules): ExpiredBlock[] {
  const out: ExpiredBlock[] = []
  for (const unit of units) {
    if (!unit.block || unit.block.until > now) continue
    // With no available status set, only the block is cleared.
    const held = !unit.restriction && !!rules.availableStatus && !!rules.holdStatus && same(unit.status, rules.holdStatus)
    const to = held ? rules.availableStatus : unit.status
    out.push({ unitId: unit.id, patch: held ? { block: null, status: to } : { block: null }, event: { unitId: unit.id, kind: 'expire', from: unit.status, to, by: unit.block.by, at: now } })
  }
  return out
}

export function canChangeStatus(unit: UnitLike, actor: Actor, now: number): { ok: boolean; reason?: string } {
  if (unit.restriction) return { ok: false, reason: 'This villa is restricted' }
  const current = activeBlock(unit, now)
  if (current && !isHolder(current, actor)) return { ok: false, reason: `Blocked by ${current.byName || current.by}` }
  return { ok: true }
}

const TRACKS: [keyof UnitLike, string][] = [['agreementStatus', 'agreement'], ['registrationStatus', 'registration'], ['constructionStatus', 'construction']]

export function trackEvents(before: UnitLike, after: UnitLike, by: string, at: number): UnitEvent[] {
  const events: UnitEvent[] = []
  const unitId = after.id || before.id
  const str = (v: unknown) => v === undefined || v === null ? '' : String(v)
  if (before.status !== after.status) events.push({ unitId, kind: 'status', from: str(before.status), to: str(after.status), by, at })
  for (const [key, field] of TRACKS) if (str(before[key]) !== str(after[key])) events.push({ unitId, kind: 'track', from: str(before[key]), to: str(after[key]), by, at, field })
  if (!before.restriction && after.restriction) events.push({ unitId, kind: 'restrict', from: '', to: after.restriction.typeId, by, at })
  if (before.restriction && !after.restriction) events.push({ unitId, kind: 'lift', from: before.restriction.typeId, to: '', by, at })
  if (str(before.ownerParty) !== str(after.ownerParty) || str(before.ownerSharePct) !== str(after.ownerSharePct)) {
    events.push({ unitId, kind: 'owner', from: `${str(before.ownerParty)}${before.ownerSharePct == null ? '' : ` ${before.ownerSharePct}%`}`.trim(), to: `${str(after.ownerParty)}${after.ownerSharePct == null ? '' : ` ${after.ownerSharePct}%`}`.trim(), by, at })
  }
  return events
}
