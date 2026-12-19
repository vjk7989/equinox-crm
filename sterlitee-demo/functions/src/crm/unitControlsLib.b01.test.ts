import { describe, expect, it } from 'vitest'
import { DEFAULT_INVENTORY_CONTROLS as C, canChangeStatus, expiredBlocks, planBlock, planExtend, planRelease, sanitizeInventoryControls, trackEvents, type Actor, type UnitBlock, type UnitLike } from './unitControlsLib'

// Edge cases for B0.1 (plan-phase3.md). Server rule mirrored: deny when restriction != null, or block.until > now && block.by != actor.
const rules = { holdStatus: 'Hold', availableStatus: 'Available', bookableStatuses: ['Available', 'Hold'] }
const H = 3600000
const NOW = 1_000_000_000_000
const me: Actor = { email: 'a@x.com', name: 'A', role: 'manager' }
const other: Actor = { email: 'b@x.com', name: 'B', role: 'executive' }
const admin: Actor = { email: 'ad@x.com', role: 'admin' }
const restriction = { typeId: 'legal', reason: 'court case', by: 'ad@x.com', at: 0 }
const unit = (extra: Partial<UnitLike> = {}): UnitLike => ({ id: 'u1', status: 'Available', ...extra })
const blk = (extra: Partial<UnitBlock> = {}): UnitBlock => ({ by: me.email, byName: 'A', at: NOW - H, until: NOW + H, extensions: 0, ...extra })
const held = (extra: Partial<UnitBlock> = {}, u: Partial<UnitLike> = {}): UnitLike => unit({ status: 'Hold', block: blk(extra), ...u })
const deepFreeze = <TValue>(value: TValue): TValue => {
  if (value && typeof value === 'object') { Object.values(value).forEach(deepFreeze); Object.freeze(value) }
  return value
}

describe('sanitizeInventoryControls garbage', () => {
  it('returns defaults for non-object input', () => {
    for (const raw of [undefined, null, 0, 'x', true, NaN, []]) expect(sanitizeInventoryControls(raw)).toEqual(C)
  })
  it('falls back on NaN, Infinity, strings, null, booleans', () => {
    const s = sanitizeInventoryControls({ blockHours: NaN, extendHours: Infinity, maxExtensions: '3', velocityPerMonth: null, mapTrack: true })
    expect(s).toEqual(C)
    expect(sanitizeInventoryControls({ blockHours: -Infinity }).blockHours).toBe(48)
  })
  it('clamps negatives and zero to the minimum', () => {
    const s = sanitizeInventoryControls({ blockHours: -5, extendHours: 0, maxExtensions: -1, velocityPerMonth: -10 })
    expect(s).toMatchObject({ blockHours: 1, extendHours: 1, maxExtensions: 0, velocityPerMonth: 0 })
  })
  it('clamps huge numbers to the maximum', () => {
    const s = sanitizeInventoryControls({ blockHours: 1e12, extendHours: Number.MAX_VALUE, maxExtensions: 1e9, velocityPerMonth: 1e15 })
    expect(s).toMatchObject({ blockHours: 2160, extendHours: 2160, maxExtensions: 20, velocityPerMonth: 100000 })
  })
  it('limits are inclusive on both sides', () => {
    expect(sanitizeInventoryControls({ blockHours: 1, maxExtensions: 0 })).toMatchObject({ blockHours: 1, maxExtensions: 0 })
    expect(sanitizeInventoryControls({ blockHours: 2160, maxExtensions: 20 })).toMatchObject({ blockHours: 2160, maxExtensions: 20 })
    expect(sanitizeInventoryControls({ blockHours: 2161, maxExtensions: 21 })).toMatchObject({ blockHours: 2160, maxExtensions: 20 })
  })
  it('rounds fractions and never yields 0 hours', () => {
    expect(sanitizeInventoryControls({ blockHours: 0.4 }).blockHours).toBe(1)
    expect(sanitizeInventoryControls({ blockHours: 47.6, maxExtensions: 1.5 })).toMatchObject({ blockHours: 48, maxExtensions: 2 })
  })
  it('trims, dedupes and drops blank or non-string roles', () => {
    expect(sanitizeInventoryControls({ blockRoles: [' admin ', 'admin', '', '   ', 5, null, 'sales', 'sales'] }).blockRoles).toEqual(['admin', 'sales'])
  })
  it('keeps an explicit empty role list but defaults a non-array', () => {
    expect(sanitizeInventoryControls({ blockRoles: [] }).blockRoles).toEqual([])
    expect(sanitizeInventoryControls({ blockRoles: 'admin' }).blockRoles).toEqual(C.blockRoles)
  })
  it('rejects unknown or wrongly cased mapTrack', () => {
    expect(sanitizeInventoryControls({ mapTrack: 'Sales' }).mapTrack).toBe('sales')
    expect(sanitizeInventoryControls({ mapTrack: 'bogus' }).mapTrack).toBe('sales')
    expect(sanitizeInventoryControls({ mapTrack: 'construction' }).mapTrack).toBe('construction')
  })
  it('does not share the default roles array or mutate input', () => {
    const s = sanitizeInventoryControls({})
    s.blockRoles.push('hacker')
    expect(C.blockRoles).toEqual(['admin', 'manager', 'executive'])
    const raw = deepFreeze({ blockHours: 10, blockRoles: ['a', 'a'] })
    expect(() => sanitizeInventoryControls(raw)).not.toThrow()
  })
})

describe('planBlock edges', () => {
  it('a block whose until == now is over, so another user may block', () => {
    const r = planBlock(held({ by: other.email, until: NOW }), me, NOW, C, rules)
    expect(r.ok).toBe(true)
  })
  it('a block whose until == now + 1 is still active', () => {
    const r = planBlock(held({ by: other.email, byName: 'B', until: NOW + 1 }), me, NOW, C, rules)
    expect(r).toEqual({ ok: false, reason: 'Already blocked by B' })
  })
  it('falls back to email when byName is missing', () => {
    const r = planBlock(held({ by: other.email, byName: '' }), me, NOW, C, rules)
    expect(r.ok === false && r.reason).toBe(`Already blocked by ${other.email}`)
  })
  it('recognises own block regardless of email case and whitespace', () => {
    const r = planBlock(held({ by: ' A@X.COM ' }), me, NOW, C, rules)
    expect(r.ok === false && r.reason).toBe('You already hold this villa')
  })
  it('restriction wins over an existing block', () => {
    const r = planBlock(held({ by: other.email }, { restriction }), me, NOW, C, rules)
    expect(r.ok === false && r.reason).toBe('This villa is restricted')
  })
  it('null restriction is not a restriction', () => {
    expect(planBlock(unit({ restriction: null, block: null }), me, NOW, C, rules).ok).toBe(true)
  })
  it('refuses a role outside the admin list; admin is always allowed (admin is supreme)', () => {
    const controls = { ...C, blockRoles: ['manager'] }
    expect(planBlock(unit(), other, NOW, controls, rules).ok).toBe(false)
    expect(planBlock(unit(), admin, NOW, controls, rules).ok).toBe(true)
    expect(planBlock(unit(), me, NOW, { ...C, blockRoles: [] }, rules).ok).toBe(false)
  })
  it('bookable check is case-insensitive and refuses unknown statuses', () => {
    expect(planBlock(unit({ status: 'available ' }), me, NOW, C, rules).ok).toBe(true)
    expect(planBlock(unit({ status: 'Booked' }), me, NOW, C, rules).ok).toBe(false)
    expect(planBlock(unit(), me, NOW, C, { ...rules, bookableStatuses: [] }).ok).toBe(false)
  })
  it('uses admin blockHours, starts at 0 extensions, omits empty leadId', () => {
    const r = planBlock(unit(), me, NOW, { ...C, blockHours: 1 }, rules, '')
    if (!r.ok) throw new Error(r.reason)
    expect(r.patch.block).toEqual({ by: me.email, byName: 'A', at: NOW, until: NOW + H, extensions: 0 })
    expect(r.event).toEqual({ unitId: 'u1', kind: 'block', from: 'Available', to: 'Hold', by: me.email, at: NOW })
  })
  it('a fresh block after an expired one resets extensions', () => {
    const r = planBlock(held({ until: NOW - 1, extensions: 1 }), me, NOW, C, rules, 'L1')
    if (!r.ok) throw new Error(r.reason)
    expect(r.patch.block).toMatchObject({ extensions: 0, leadId: 'L1' })
  })
  it('does not mutate the input unit', () => {
    const u = deepFreeze(held({ by: other.email, until: NOW - 1 }))
    expect(planBlock(u, me, NOW, C, rules).ok).toBe(true)
  })
})

describe('planExtend edges', () => {
  it('extend at the exact expiry moment is refused (block is over)', () => {
    expect(planExtend(held({ until: NOW }), me, NOW, C)).toEqual({ ok: false, reason: 'This villa has no active block' })
  })
  it('extend 1 ms before expiry adds extendHours to the old until', () => {
    const r = planExtend(held({ until: NOW + 1 }), me, NOW, C)
    if (!r.ok) throw new Error(r.reason)
    expect(r.patch.block).toMatchObject({ until: NOW + 1 + 24 * H, extensions: 1 })
    expect(r.event).toMatchObject({ kind: 'extend', from: String(NOW + 1), to: String(NOW + 1 + 24 * H) })
  })
  it('extension count at the limit is refused, one below is allowed', () => {
    expect(planExtend(held({ extensions: 1 }), me, NOW, { ...C, maxExtensions: 1 })).toEqual({ ok: false, reason: 'No extensions left' })
    expect(planExtend(held({ extensions: 0 }), me, NOW, { ...C, maxExtensions: 1 }).ok).toBe(true)
    expect(planExtend(held({ extensions: 1 }), me, NOW, { ...C, maxExtensions: 2 }).ok).toBe(true)
    expect(planExtend(held({ extensions: 0 }), me, NOW, { ...C, maxExtensions: 0 }).ok).toBe(false)
  })
  it('admin may extend someone else\'s block; another executive may not', () => {
    expect(planExtend(held(), admin, NOW, C).ok).toBe(true)
    expect(planExtend(held(), other, NOW, C).ok).toBe(false)
  })
  it('admin still cannot exceed the extension limit or extend a restricted villa', () => {
    expect(planExtend(held({ extensions: 1 }), admin, NOW, C).ok).toBe(false)
    expect(planExtend(held({}, { restriction }), admin, NOW, C).ok).toBe(false)
  })
  it('holder matched case-insensitively', () => {
    expect(planExtend(held({ by: 'A@X.com' }), me, NOW, C).ok).toBe(true)
  })
  it('block missing the extensions field yields a numeric count, not NaN', () => {
    const u = unit({ status: 'Hold', block: { by: me.email, byName: 'A', at: 0, until: NOW + H } as UnitBlock })
    const r = planExtend(u, me, NOW, C)
    if (!r.ok) throw new Error(r.reason)
    expect((r.patch.block as UnitBlock).extensions).toBe(1)
  })
  it('does not mutate the input block', () => {
    const u = deepFreeze(held())
    const r = planExtend(u, me, NOW, C)
    expect(r.ok).toBe(true)
    expect(u.block?.extensions).toBe(0)
  })
})

describe('planRelease edges', () => {
  it('release at until == now is refused (nothing active)', () => {
    expect(planRelease(held({ until: NOW }), me, NOW, rules).ok).toBe(false)
  })
  it('admin may release another user\'s block; other non-admin may not', () => {
    expect(planRelease(held(), admin, NOW, rules).ok).toBe(true)
    expect(planRelease(held(), other, NOW, rules)).toEqual({ ok: false, reason: 'Blocked by A' })
  })
  it('refuses on a restricted villa (AC: planners refuse when restricted; server denies status change)', () => {
    const r = planRelease(held({}, { restriction }), me, NOW, rules)
    expect(r.ok).toBe(false)
  })
  it('does not mutate input', () => {
    expect(planRelease(deepFreeze(held()), me, NOW, rules).ok).toBe(true)
  })
})

describe('expiredBlocks edges', () => {
  it('until == now is expired, until == now + 1 is not', () => {
    const r = expiredBlocks([held({ until: NOW }, { id: 'a' }), held({ until: NOW + 1 }, { id: 'b' })], NOW, rules)
    expect(r.map(e => e.unitId)).toEqual(['a'])
  })
  it('only returns status to available when the villa is still on hold (case-insensitive)', () => {
    const r = expiredBlocks([held({ until: 1 }, { id: 'a', status: 'hold' }), held({ until: 1 }, { id: 'b', status: 'Booked' })], NOW, rules)
    expect(r[0].patch).toEqual({ block: null, status: 'Available' })
    expect(r[1].patch).toEqual({ block: null })
    expect(r[1].event).toMatchObject({ kind: 'expire', from: 'Booked', to: 'Booked', by: me.email, at: NOW })
  })
  it('skips units without a block or with block null; empty list gives empty result', () => {
    expect(expiredBlocks([unit(), unit({ block: null })], NOW, rules)).toEqual([])
    expect(expiredBlocks([], NOW, rules)).toEqual([])
  })
  it('does not change status of a restricted villa (server denies status change while restricted)', () => {
    const r = expiredBlocks([held({ until: 1 }, { restriction })], NOW, rules)
    expect(r).toHaveLength(1)
    expect(r[0].patch).not.toHaveProperty('status')
  })
  it('does not mutate inputs', () => {
    const units = deepFreeze([held({ until: 1 })])
    expect(() => expiredBlocks(units, NOW, rules)).not.toThrow()
    expect(units[0].block).not.toBeNull()
  })
})

describe('canChangeStatus matches the server rule', () => {
  it('restriction denies everyone, even the holder and admin', () => {
    expect(canChangeStatus(held({}, { restriction }), me, NOW).ok).toBe(false)
    expect(canChangeStatus(unit({ restriction }), admin, NOW).ok).toBe(false)
  })
  it('until > now and other holder denies, including admin (server has no admin override)', () => {
    expect(canChangeStatus(held({ until: NOW + 1 }), other, NOW)).toEqual({ ok: false, reason: 'Blocked by A' })
    expect(canChangeStatus(held({ until: NOW + 1 }), admin, NOW).ok).toBe(false)
  })
  it('until == now allows anyone', () => {
    expect(canChangeStatus(held({ until: NOW }), other, NOW).ok).toBe(true)
  })
  it('holder allowed; null restriction and null block allowed', () => {
    expect(canChangeStatus(held(), me, NOW).ok).toBe(true)
    expect(canChangeStatus(unit({ restriction: null, block: null }), other, NOW).ok).toBe(true)
  })
  it('block missing `by` denies instead of throwing', () => {
    const u = unit({ block: { until: NOW + H } as UnitBlock })
    expect(() => canChangeStatus(u, me, NOW)).not.toThrow()
    expect(canChangeStatus(u, me, NOW).ok).toBe(false)
  })
  it('block missing `until` is treated as inactive', () => {
    expect(canChangeStatus(unit({ block: { by: other.email } as UnitBlock }), me, NOW).ok).toBe(true)
  })
})

describe('trackEvents edges', () => {
  it('no change gives no events', () => {
    const u = unit({ agreementStatus: 'Signed', ownerParty: 'Dev', ownerSharePct: 50, restriction })
    expect(trackEvents(u, { ...u }, 'x', NOW)).toEqual([])
  })
  it('undefined -> value and value -> undefined on a track', () => {
    expect(trackEvents(unit(), unit({ registrationStatus: 'Done' }), 'x', NOW)).toEqual([{ unitId: 'u1', kind: 'track', from: '', to: 'Done', by: 'x', at: NOW, field: 'registration' }])
    expect(trackEvents(unit({ constructionStatus: 'Slab' }), unit(), 'x', NOW)).toEqual([{ unitId: 'u1', kind: 'track', from: 'Slab', to: '', by: 'x', at: NOW, field: 'construction' }])
  })
  it('null and undefined are the same (no event)', () => {
    const before = unit({ agreementStatus: null as unknown as string, ownerParty: null as unknown as string })
    expect(trackEvents(before, unit(), 'x', NOW)).toEqual([])
  })
  it('owner share change alone emits an owner event', () => {
    const ev = trackEvents(unit({ ownerParty: 'Dev', ownerSharePct: 50 }), unit({ ownerParty: 'Dev', ownerSharePct: 60 }), 'x', NOW)
    expect(ev).toEqual([{ unitId: 'u1', kind: 'owner', from: 'Dev 50%', to: 'Dev 60%', by: 'x', at: NOW }])
  })
  it('share undefined -> 0 is a change; share added without party', () => {
    expect(trackEvents(unit(), unit({ ownerSharePct: 0 }), 'x', NOW)[0]).toMatchObject({ kind: 'owner', from: '', to: '0%' })
  })
  it('null share does not render as "null%"', () => {
    const ev = trackEvents(unit({ ownerParty: 'Dev', ownerSharePct: null as unknown as number }), unit({ ownerParty: 'Land' }), 'x', NOW)
    expect(ev[0]).toMatchObject({ kind: 'owner', from: 'Dev', to: 'Land' })
  })
  it('restrict and lift carry the type id; status from undefined uses empty string', () => {
    expect(trackEvents(unit(), unit({ restriction }), 'x', NOW)).toEqual([{ unitId: 'u1', kind: 'restrict', from: '', to: 'legal', by: 'x', at: NOW }])
    expect(trackEvents(unit({ restriction }), unit({ restriction: null }), 'x', NOW)).toEqual([{ unitId: 'u1', kind: 'lift', from: 'legal', to: '', by: 'x', at: NOW }])
    expect(trackEvents({ id: 'u1' } as UnitLike, unit(), 'x', NOW)[0]).toMatchObject({ kind: 'status', from: '', to: 'Available' })
  })
  it('falls back to before.id when after.id is empty', () => {
    expect(trackEvents(unit(), unit({ id: '', status: 'Sold' }), 'x', NOW)[0].unitId).toBe('u1')
  })
  it('every event has exactly the AC shape keys', () => {
    const ev = trackEvents(unit(), unit({ status: 'Sold', agreementStatus: 'S', restriction, ownerParty: 'L' }), 'x', NOW)
    expect(ev.map(e => e.kind)).toEqual(['status', 'track', 'restrict', 'owner'])
    for (const e of ev) for (const k of ['unitId', 'kind', 'from', 'to', 'by', 'at']) expect(e).toHaveProperty(k)
  })
  it('does not mutate inputs', () => {
    const a = deepFreeze(unit({ ownerSharePct: 1 }))
    const b = deepFreeze(unit({ ownerSharePct: 2, status: 'Sold' }))
    expect(() => trackEvents(a, b, 'x', NOW)).not.toThrow()
  })
})
