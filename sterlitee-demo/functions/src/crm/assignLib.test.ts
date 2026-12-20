import { describe, expect, it } from 'vitest'
import { DEFAULT_ASSIGN, eligibleNames, ownerStats, pickWeighted, reassignBody, reassignment, reasonError, sanitizeAssign, staffRoles, type Candidate } from './assignLib'

const person = (name: string, index: number, extra: Partial<Candidate> = {}): Candidate => ({ name, index, role: 'executive', away: false, openLeads: 0, won90: 0, total90: 0, ...extra })

describe('pickWeighted', () => {
  it('prefers the person with fewer open leads', () => {
    const pick = pickWeighted([person('Ravi', 0, { openLeads: 10 }), person('Meera', 1, { openLeads: 2 })], 0, DEFAULT_ASSIGN, 2)
    expect(pick).toEqual({ exec: 'Meera', nextIndex: 2 })
  })
  it('prefers better 90-day conversion when load is equal', () => {
    const pick = pickWeighted([person('Ravi', 0, { won90: 1, total90: 10 }), person('Meera', 1, { won90: 5, total90: 10 })], 0, DEFAULT_ASSIGN, 2)
    expect(pick?.exec).toBe('Meera')
  })
  it('leaves away people out while anyone is available, whatever the weights', () => {
    const team = [person('Ravi', 0, { away: true, openLeads: 0 }), person('Meera', 1, { openLeads: 5 })]
    expect(pickWeighted(team, 0, DEFAULT_ASSIGN, 2)?.exec).toBe('Meera')
    expect(pickWeighted(team, 0, { ...DEFAULT_ASSIGN, weights: { availability: 0, openLeads: 100, conversion: 0 } }, 2)?.exec).toBe('Meera')
  })
  it('equal people rotate from the pointer', () => {
    const team = [person('A', 0), person('B', 1), person('C', 2)]
    expect(pickWeighted(team, 0, DEFAULT_ASSIGN, 3)).toEqual({ exec: 'A', nextIndex: 1 })
    expect(pickWeighted(team, 1, DEFAULT_ASSIGN, 3)).toEqual({ exec: 'B', nextIndex: 2 })
    expect(pickWeighted(team, 5, DEFAULT_ASSIGN, 3)).toEqual({ exec: 'C', nextIndex: 6 })
  })
  it('still picks someone when everybody is away, and returns null for nobody', () => {
    expect(pickWeighted([person('A', 0, { away: true, openLeads: 4 }), person('B', 1, { away: true, openLeads: 1 })], 0, DEFAULT_ASSIGN, 2)?.exec).toBe('B')
    expect(pickWeighted([], 0, DEFAULT_ASSIGN, 0)).toBeNull()
  })
  it('all-zero weights fall back to rotation order', () => {
    expect(pickWeighted([person('A', 0, { openLeads: 9 }), person('B', 1)], 0, { ...DEFAULT_ASSIGN, weights: { availability: 0, openLeads: 0, conversion: 0 } }, 2)?.exec).toBe('A')
  })
})

describe('eligibleNames and staffRoles', () => {
  const access = { doc: { users: [{ name: 'Ravi', email: 'r@x.com', roleId: 'executive', status: 'Active' }, { name: 'Meera', email: 'm@x.com', roleId: 'accounts', status: 'Active' }], overrides: { 'm@x.com': { roleId: 'manager' } } } }
  it('reads roles, with overrides, from the access document', () => {
    expect(staffRoles(access)).toEqual({ admin: 'admin', ravi: 'executive', meera: 'manager' })
  })
  it('keeps eligible roles and unknown ones, and never ends up empty', () => {
    const roles = staffRoles(access)
    const roleOf = (name: string) => roles[name.toLowerCase()] ?? ''
    expect(eligibleNames(['Ravi', 'Meera', 'Zed'], roleOf, { ...DEFAULT_ASSIGN, eligibleRoles: ['executive'] })).toEqual([0, 2])
    expect(eligibleNames(['Meera'], roleOf, { ...DEFAULT_ASSIGN, eligibleRoles: ['executive'] })).toEqual([0])
  })
})

describe('ownerStats', () => {
  const now = new Date('2026-12-19T00:00:00Z')
  const created = (lead: Record<string, unknown>) => Date.parse(String(lead.at))
  it('counts open leads and 90-day wins per owner, skipping archived leads', () => {
    const stats = ownerStats([
      { exec: 'Ravi', status: 'sm-new', at: '2026-12-01' }, { exec: 'Ravi', status: 'sm-sold', at: '2026-11-01' }, { exec: 'ravi', status: 'sm-sold', at: '2026-01-01' },
      { exec: 'Ravi', status: 'sm-new', at: '2026-12-01', archived: true }, { exec: '', status: 'sm-new', at: '2026-12-01' }, { exec: 'Meera', status: 'sm-lost', at: '2026-12-01' },
    ], new Set(['sm-sold', 'sm-lost']), now, created)
    expect(stats).toEqual({ ravi: { open: 1, won90: 1, total90: 2 }, meera: { open: 0, won90: 0, total90: 1 } })
  })
})

describe('reassignment', () => {
  it('logs a manual owner change with its reason', () => {
    const change = reassignment({ exec: 'Ravi', execEmail: 'r@x.com' }, { exec: 'Meera', execEmail: 'm@x.com', updatedBy: 'boss@x.com', reassignReason: ' on leave ' })
    expect(change).toEqual({ from: 'Ravi', to: 'Meera', by: 'boss@x.com', reason: 'on leave' })
    expect(reassignBody(change!)).toContain('Reason: on leave')
    expect(reassignBody({ ...change!, reason: '' })).toContain('(none given)')
  })
  it('ignores intake, system writes, unchanged owners and first assignment', () => {
    expect(reassignment(null, { execEmail: 'm@x.com', updatedBy: 'a@x.com' })).toBeNull()
    expect(reassignment({ execEmail: 'r@x.com' }, { execEmail: 'm@x.com', updatedBy: 'system:score' })).toBeNull()
    expect(reassignment({ execEmail: 'r@x.com' }, { execEmail: 'R@x.com', updatedBy: 'a@x.com' })).toBeNull()
    expect(reassignment({ execEmail: '' }, { execEmail: 'm@x.com', updatedBy: 'a@x.com' })).toBeNull()
  })
  it('requires a reason only when the admin says so', () => {
    expect(reasonError(DEFAULT_ASSIGN, '  ')).not.toBe('')
    expect(reasonError(DEFAULT_ASSIGN, 'why')).toBe('')
    expect(reasonError({ ...DEFAULT_ASSIGN, requireReason: false }, '')).toBe('')
  })
})

describe('sanitizeAssign', () => {
  it('defaults, clamps and filters', () => {
    expect(sanitizeAssign(null)).toEqual(DEFAULT_ASSIGN)
    const clean = sanitizeAssign({ enabled: false, weights: { availability: 500, openLeads: -1, conversion: 'x' }, eligibleRoles: ['manager', 'bad role!', 'manager'], requireReason: false })
    expect(clean).toEqual({ enabled: false, weights: { availability: 100, openLeads: 0, conversion: 30 }, eligibleRoles: ['manager'], requireReason: false, reclaimOrphans: true })
  })
})
