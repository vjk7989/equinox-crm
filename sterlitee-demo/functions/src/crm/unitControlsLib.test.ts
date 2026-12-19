import { describe, expect, it } from 'vitest'
import { DEFAULT_INVENTORY_CONTROLS as C, canChangeStatus, expiredBlocks, planBlock, planExtend, planRelease, sanitizeInventoryControls, trackEvents, type Actor, type UnitLike } from './unitControlsLib'

const rules = { holdStatus: 'Hold', availableStatus: 'Available', bookableStatuses: ['Available', 'Hold'] }
const H = 3600000
const me: Actor = { email: 'a@x.com', name: 'A', role: 'manager' }
const other: Actor = { email: 'b@x.com', name: 'B', role: 'executive' }
const admin: Actor = { email: 'ad@x.com', role: 'admin' }
const unit = (extra: Partial<UnitLike> = {}): UnitLike => ({ id: 'u1', status: 'Available', ...extra })
const held = (by = me.email, extensions = 0): UnitLike => unit({ status: 'Hold', block: { by, byName: 'N', at: 0, until: 48 * H, extensions } })

describe('sanitizeInventoryControls', () => {
  it('defaults on junk', () => { expect(sanitizeInventoryControls(undefined)).toEqual(C); expect(sanitizeInventoryControls('x')).toEqual(C) })
  it('keeps valid, clamps, rejects bad', () => {
    const s = sanitizeInventoryControls({ blockHours: 12.4, extendHours: -5, maxExtensions: 0, blockRoles: ['admin', ' ', 3, 'admin'], velocityPerMonth: 'x', mapTrack: 'agreement' })
    expect(s).toEqual({ blockHours: 12, extendHours: 1, maxExtensions: 0, blockRoles: ['admin'], velocityPerMonth: 5, mapTrack: 'agreement' })
    expect(sanitizeInventoryControls({ mapTrack: 'zzz' }).mapTrack).toBe('sales')
  })
  it('does not share the default roles array', () => { sanitizeInventoryControls({}).blockRoles.push('x'); expect(C.blockRoles).toHaveLength(3) })
})

describe('planBlock', () => {
  it('blocks an available villa', () => {
    const p = planBlock(unit(), me, 1000, C, rules, 'L1')
    expect(p).toMatchObject({ ok: true, patch: { status: 'Hold', block: { by: me.email, until: 1000 + 48 * H, extensions: 0, leadId: 'L1' } }, event: { kind: 'block', from: 'Available', to: 'Hold' } })
  })
  it('refuses role, restricted, second block, not bookable', () => {
    expect(planBlock(unit(), { ...me, role: 'viewer' }, 0, C, rules).ok).toBe(false)
    expect(planBlock(unit({ restriction: { typeId: 'Lien', reason: '', by: 'x', at: 0 } }), me, 0, C, rules).ok).toBe(false)
    expect(planBlock(held(other.email), me, 1, C, rules)).toMatchObject({ ok: false })
    expect(planBlock(held(), me, 1, C, rules).ok).toBe(false)
    expect(planBlock(unit({ status: 'Sold' }), me, 0, C, rules).ok).toBe(false)
  })
  it('allows a re-block once expired', () => { expect(planBlock(held(other.email), me, 49 * H, C, rules).ok).toBe(true) })
})

describe('planExtend', () => {
  it('extends once by extendHours', () => {
    expect(planExtend(held(), me, 1, C)).toMatchObject({ ok: true, patch: { block: { until: 72 * H, extensions: 1 } }, event: { kind: 'extend' } })
  })
  it('refuses when none left, other holder, no block, restricted', () => {
    expect(planExtend(held(me.email, 1), me, 1, C).ok).toBe(false)
    expect(planExtend(held(other.email), me, 1, C).ok).toBe(false)
    expect(planExtend(held(other.email), admin, 1, C).ok).toBe(true)
    expect(planExtend(unit(), me, 1, C).ok).toBe(false)
    expect(planExtend({ ...held(), restriction: { typeId: 'x', reason: '', by: '', at: 0 } }, me, 1, C).ok).toBe(false)
  })
})

describe('block roles', () => {
  const noAdmin = { ...C, blockRoles: ['manager'] }
  it('admin may extend even when not listed', () => {
    expect(planExtend(held(admin.email), admin, 1, noAdmin).ok).toBe(true)
  })
  it('extend needs a block role like block does', () => {
    expect(planExtend(held(other.email), other, 1, noAdmin).ok).toBe(false)
  })
})

describe('planRelease', () => {
  it('releases own block, admin can release any', () => {
    expect(planRelease(held(), me, 1, rules)).toMatchObject({ ok: true, patch: { block: null, status: 'Available' }, event: { kind: 'release' } })
    expect(planRelease(held(other.email), admin, 1, rules).ok).toBe(true)
    expect(planRelease(held(other.email), me, 1, rules).ok).toBe(false)
    expect(planRelease(unit(), me, 1, rules).ok).toBe(false)
  })
})

describe('expiredBlocks', () => {
  it('returns only past blocks and frees held villas', () => {
    const r = expiredBlocks([held(), unit({ id: 'u2', status: 'Booked', block: { by: 'x', byName: 'x', at: 0, until: 5, extensions: 0 } }), unit({ id: 'u3' })], 48 * H, rules)
    expect(r).toHaveLength(2)
    expect(r[0]).toMatchObject({ unitId: 'u1', patch: { block: null, status: 'Available' }, event: { kind: 'expire', from: 'Hold', to: 'Available' } })
    expect(r[1].patch).toEqual({ block: null })
    expect(expiredBlocks([held()], 48 * H - 1, rules)).toEqual([])
  })
})

describe('canChangeStatus', () => {
  it('blocks restricted and others’ blocks', () => {
    expect(canChangeStatus(unit({ restriction: { typeId: 'x', reason: '', by: '', at: 0 } }), admin, 0).ok).toBe(false)
    expect(canChangeStatus(held(other.email), me, 1).ok).toBe(false)
    expect(canChangeStatus(held(me.email), me, 1).ok).toBe(true)
    expect(canChangeStatus(held(other.email), me, 49 * H).ok).toBe(true)
    expect(canChangeStatus(unit(), me, 0).ok).toBe(true)
  })
})

describe('trackEvents', () => {
  it('emits status, track, restrict, lift, owner', () => {
    const r = { typeId: 'Lien', reason: 'r', by: 'a', at: 1 }
    const ev = trackEvents(unit({ ownerParty: 'Developer' }), unit({ status: 'Booked', agreementStatus: 'Signed', restriction: r, ownerParty: 'Landowner', ownerSharePct: 40 }), 'u@x.com', 9)
    expect(ev.map(e => e.kind)).toEqual(['status', 'track', 'restrict', 'owner'])
    expect(ev[1]).toMatchObject({ field: 'agreement', from: '', to: 'Signed', by: 'u@x.com', at: 9, unitId: 'u1' })
    expect(ev[3]).toMatchObject({ from: 'Developer', to: 'Landowner 40%' })
    expect(trackEvents(unit({ restriction: r }), unit(), 'u', 1).map(e => e.kind)).toEqual(['lift'])
    expect(trackEvents(unit(), unit(), 'u', 1)).toEqual([])
  })
})
