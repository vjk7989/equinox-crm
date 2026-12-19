import { describe, expect, it } from 'vitest'
import { CONVERSION_DAYS, DEFAULT_ASSIGN, WON_STATUS, eligibleNames, ownerStats, pickWeighted, reassignBody, reassignment, reasonError, sanitizeAssign, type Candidate } from './assignLib'

// Phase 2b edge cases for weighted assignment and manual reassignment.
const person = (name: string, index: number, extra: Partial<Candidate> = {}): Candidate => ({ name, index, role: 'executive', away: false, openLeads: 0, won90: 0, total90: 0, ...extra })
const NOW = new Date('2026-12-19T12:00:00.000Z')
const DAY = 86_400_000

describe('weights', () => {
  it('negative weights clamp to 0, so all-negative behaves like all-zero (pure rotation)', () => {
    const clean = sanitizeAssign({ weights: { availability: -10, openLeads: -1, conversion: -50 } })
    expect(clean.weights).toEqual({ availability: 0, openLeads: 0, conversion: 0 })
    const team = [person('A', 0, { openLeads: 9 }), person('B', 1), person('C', 2, { away: true })]
    expect(pickWeighted(team, 1, clean, 3)).toEqual({ exec: 'B', nextIndex: 2 })
    expect(pickWeighted(team, 2, clean, 3)).toEqual({ exec: 'C', nextIndex: 3 })
  })
  it('NaN, text and blank weights take the defaults; huge ones clamp to 100', () => {
    expect(sanitizeAssign({ weights: { availability: NaN, openLeads: 'x', conversion: '' } }).weights).toEqual(DEFAULT_ASSIGN.weights)
    expect(sanitizeAssign({ weights: { availability: 1e6, openLeads: null, conversion: 30.4 } }).weights).toEqual({ availability: 100, openLeads: DEFAULT_ASSIGN.weights.openLeads, conversion: 30 })
  })
  it('bad eligible roles are dropped and an empty list stays empty', () => {
    expect(sanitizeAssign({ eligibleRoles: ['executive', 'bad role', 5, 'executive', ''] }).eligibleRoles).toEqual(['executive'])
    expect(sanitizeAssign({ eligibleRoles: [] }).eligibleRoles).toEqual([])
  })
})

describe('availability', () => {
  // AC: away/leave people are excluded while anyone eligible is available.
  it('an away person never beats an available one, even with a lighter load and better conversion', () => {
    const team = [person('Away', 0, { away: true, openLeads: 0, won90: 9, total90: 10 }), person('Here', 1, { openLeads: 20, won90: 0, total90: 10 })]
    expect(pickWeighted(team, 0, DEFAULT_ASSIGN, 2)?.exec).toBe('Here')
  })
  it('an away person never wins when availability weight is 0', () => {
    const team = [person('Away', 0, { away: true }), person('Here', 1, { openLeads: 3 })]
    expect(pickWeighted(team, 0, { ...DEFAULT_ASSIGN, weights: { availability: 0, openLeads: 50, conversion: 50 } }, 2)?.exec).toBe('Here')
  })
  it('everyone away still yields someone (lead capture never stops)', () => {
    const team = [person('A', 0, { away: true }), person('B', 1, { away: true })]
    expect(pickWeighted(team, 0, DEFAULT_ASSIGN, 2)?.exec).toBeTruthy()
  })
})

describe('one person, ties and the pointer', () => {
  it('a single eligible person always gets the lead and the pointer moves on', () => {
    expect(pickWeighted([person('Solo', 2)], 7, DEFAULT_ASSIGN, 3)).toEqual({ exec: 'Solo', nextIndex: 9 })
    expect(pickWeighted([person('Solo', 0, { away: true })], 0, DEFAULT_ASSIGN, 1)).toEqual({ exec: 'Solo', nextIndex: 1 })
  })
  it('equal people take turns across consecutive leads', () => {
    const team = [person('A', 0), person('B', 1), person('C', 2)]
    let pointer = 0
    const picks: string[] = []
    for (let step = 0; step < 6; step++) {
      const pick = pickWeighted(team, pointer, DEFAULT_ASSIGN, 3)!
      picks.push(pick.exec)
      pointer = pick.nextIndex
    }
    expect(picks).toEqual(['A', 'B', 'C', 'A', 'B', 'C'])
  })
  it('a negative, fractional or NaN pointer starts at 0; a 0 list size does not divide by zero', () => {
    const team = [person('A', 0), person('B', 1)]
    expect(pickWeighted(team, -3, DEFAULT_ASSIGN, 2)?.exec).toBe('A')
    expect(pickWeighted(team, 1.5, DEFAULT_ASSIGN, 2)?.exec).toBe('A')
    expect(pickWeighted(team, NaN, DEFAULT_ASSIGN, 2)?.exec).toBe('A')
    expect(pickWeighted([person('A', 0)], 4, DEFAULT_ASSIGN, 0)?.exec).toBe('A')
  })
})

describe('conversion', () => {
  it('nobody has any leads in the window: no NaN, equal people rotate', () => {
    const team = [person('A', 0), person('B', 1)]
    expect(pickWeighted(team, 1, { ...DEFAULT_ASSIGN, weights: { availability: 0, openLeads: 0, conversion: 100 } }, 2)).toEqual({ exec: 'B', nextIndex: 2 })
  })
  it('a newcomer gets the team rate: beats a worse-than-team person, loses to a better one', () => {
    const conv = { ...DEFAULT_ASSIGN, weights: { availability: 0, openLeads: 0, conversion: 100 } }
    expect(pickWeighted([person('Weak', 0, { won90: 1, total90: 10 }), person('Strong', 1, { won90: 5, total90: 10 }), person('New', 2)], 0, conv, 3)?.exec).toBe('Strong')
    const half = { ...DEFAULT_ASSIGN, weights: { availability: 50, openLeads: 0, conversion: 50 } }
    expect(pickWeighted([person('Weak', 0, { won90: 1, total90: 10 }), person('Ok', 1, { away: true, won90: 5, total90: 10 }), person('New', 2)], 0, half, 3)?.exec).toBe('New')
  })
})

describe('eligibleNames', () => {
  it('nobody eligible falls back to everyone; unknown roles stay in', () => {
    const roles: Record<string, string> = { ravi: 'accounts', meera: 'accounts' }
    expect(eligibleNames(['Ravi', 'Meera'], name => roles[name.toLowerCase()] ?? '', DEFAULT_ASSIGN)).toEqual([0, 1])
    expect(eligibleNames(['Ravi', 'Ghost'], name => roles[name.toLowerCase()] ?? '', DEFAULT_ASSIGN)).toEqual([1])
    expect(eligibleNames([], () => '', DEFAULT_ASSIGN)).toEqual([])
  })
})

describe('ownerStats', () => {
  const created = (lead: Record<string, unknown>) => (typeof lead.created === 'number' ? lead.created : NaN)
  const since = NOW.getTime() - CONVERSION_DAYS * DAY
  it('the 90-day window is inclusive at its start', () => {
    const stats = ownerStats([{ exec: 'Ravi', status: WON_STATUS, created: since }, { exec: 'Ravi', status: WON_STATUS, created: since - 1 }], new Set([WON_STATUS]), NOW, created)
    expect(stats.ravi).toEqual({ open: 0, won90: 1, total90: 1 })
  })
  it('a lead with no created date is open but outside the window; names merge across case and spaces', () => {
    const stats = ownerStats([{ exec: ' Ravi ', status: 'new' }, { exec: 'RAVI', status: 'new', created: NOW.getTime() }], new Set(), NOW, created)
    expect(stats.ravi).toEqual({ open: 2, won90: 0, total90: 1 })
  })
  it('skips archived true and 1, and unowned leads', () => {
    const stats = ownerStats([{ exec: 'Ravi', archived: true }, { exec: 'Ravi', archived: 1 }, { exec: '' }, { status: 'new' }], new Set(), NOW, created)
    expect(stats).toEqual({})
  })
})

describe('manual reassignment', () => {
  const before = { exec: 'Ravi', execEmail: 'ravi@x.com' }
  it('requires a reason only when set, and whitespace is not a reason', () => {
    expect(reasonError(DEFAULT_ASSIGN, '   ')).not.toBe('')
    expect(reasonError(DEFAULT_ASSIGN, ' on leave ')).toBe('')
    expect(reasonError({ ...DEFAULT_ASSIGN, requireReason: false }, '')).toBe('')
  })
  it('logs the trimmed, capped reason', () => {
    const change = reassignment(before, { exec: 'Meera', execEmail: 'meera@x.com', updatedBy: 'boss@x.com', reassignReason: `  ${'r'.repeat(400)}  ` })
    expect(change?.reason).toHaveLength(300)
    expect(reassignBody({ from: 'Ravi', to: 'Meera', by: 'boss@x.com', reason: '' })).toContain('(none given)')
  })
  it('intake, system jobs, missing author, first assignment and a case-only email change are not manual', () => {
    const after = { exec: 'Meera', execEmail: 'meera@x.com' }
    expect(reassignment(null, { ...after, updatedBy: 'boss@x.com' })).toBeNull()
    expect(reassignment({ exec: '', execEmail: '' }, { ...after, updatedBy: 'boss@x.com' })).toBeNull()
    expect(reassignment(before, { ...after, updatedBy: 'system:score' })).toBeNull()
    expect(reassignment(before, { ...after, updatedBy: 'system:intake' })).toBeNull()
    expect(reassignment(before, after)).toBeNull()
    expect(reassignment(before, { ...after, updatedBy: 42 })).toBeNull()
    expect(reassignment(before, { exec: 'Ravi', execEmail: ' RAVI@x.com ', updatedBy: 'boss@x.com' })).toBeNull()
  })
  it('unassigning (owner cleared) by a person is logged', () => {
    expect(reassignment(before, { exec: '', execEmail: '', updatedBy: 'boss@x.com', reassignReason: 'left' })).toMatchObject({ from: 'Ravi', to: '', reason: 'left' })
  })
})
