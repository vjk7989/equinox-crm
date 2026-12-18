import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'

vi.mock('./googleAdsLib', () => ({ awayToday: vi.fn(() => new Set()) }))

const { execEmailFor } = await import('./leadIntake')
const { staffEmails } = await import('./calendarLib')

// New leads may belong to Invited staff (not signed in yet); everything else stays Active-only.
const OWNER = 'info@sterlitee.com'
const access = (users: unknown[], extra: Record<string, unknown> = {}) => ({ doc: { users, overrides: {}, removed: [], ...extra } })
const users = [
  { name: 'Ravi Kumar', email: 'Ravi@X.com', status: 'Active' },
  { name: 'Invitee', email: 'INV@X.com', status: 'Invited' },
  { name: 'Gone', email: 'gone@x.com', status: 'Deactivated' },
]

describe('execEmailFor(..., true) lead ownership', () => {
  it('Active staff resolve to the lower-cased email', () => {
    expect(execEmailFor(access(users), 'Ravi Kumar', true)).toBe('ravi@x.com')
  })

  it('Invited staff resolve to the lower-cased email', () => {
    expect(execEmailFor(access(users), 'Invitee', true)).toBe('inv@x.com')
  })

  it.each(['invitee', '  INVITEE  ', 'InViTeE\t'])('name match is case/space-insensitive: %j', name => {
    expect(execEmailFor(access(users), name, true)).toBe('inv@x.com')
  })

  it('Deactivated staff -> empty string', () => {
    expect(execEmailFor(access(users), 'Gone', true)).toBe('')
  })

  it.each(['', ' ', '   ', '\t'])('blank/whitespace name %j -> empty string', name => {
    expect(execEmailFor(access(users), name, true)).toBe('')
  })

  it('unknown name -> empty string', () => {
    expect(execEmailFor(access(users), 'Nobody', true)).toBe('')
  })

  it('removed Invited user -> empty string (removed list is case-insensitive)', () => {
    expect(execEmailFor(access(users, { removed: [' Inv@x.com '] }), 'Invitee', true)).toBe('')
  })

  it('override Deactivated beats users[] Invited', () => {
    expect(execEmailFor(access(users, { overrides: { 'inv@x.com': { status: 'Deactivated' } } }), 'Invitee', true)).toBe('')
  })

  it('override Invited revives a users[] Deactivated entry', () => {
    expect(execEmailFor(access(users, { overrides: { 'gone@x.com': { status: 'Invited' } } }), 'Gone', true)).toBe('gone@x.com')
  })

  it('override Active on an Invited user still resolves', () => {
    expect(execEmailFor(access(users, { overrides: { 'inv@x.com': { status: 'Active' } } }), 'Invitee', true)).toBe('inv@x.com')
  })

  it('ambiguous: one Active + one Invited with the same name key -> empty string', () => {
    const both = [{ name: 'Priya', email: 'p1@x.com', status: 'Active' }, { name: ' priya ', email: 'p2@x.com', status: 'Invited' }]
    expect(execEmailFor(access(both), 'Priya', true)).toBe('')
    expect(execEmailFor(access([...both].reverse()), 'Priya', true)).toBe('')
  })

  it('ambiguous: two Invited with the same name -> empty string', () => {
    const both = [{ name: 'Priya', email: 'p1@x.com', status: 'Invited' }, { name: 'PRIYA', email: 'p2@x.com', status: 'Invited' }]
    expect(execEmailFor(access(both), 'priya', true)).toBe('')
  })

  it('same-name Deactivated twin does not make an Invited user ambiguous', () => {
    const both = [{ name: 'Priya', email: 'p1@x.com', status: 'Deactivated' }, { name: 'Priya', email: 'p2@x.com', status: 'Invited' }]
    expect(execEmailFor(access(both), 'Priya', true)).toBe('p2@x.com')
  })

  it('same person listed twice (Active + Invited, same email) is not ambiguous', () => {
    const twice = [{ name: 'Ravi', email: 'r@x.com', status: 'Invited' }, { name: 'Ravi', email: 'R@X.com', status: 'Active' }]
    expect(execEmailFor(access(twice), 'Ravi', true)).toBe('r@x.com')
  })

  it('built-in owner/admin still resolves', () => {
    expect(execEmailFor(access([]), 'Admin', true)).toBe(OWNER)
    expect(execEmailFor(access([]), ' admin ', true)).toBe(OWNER)
  })

  it('owner removed or overridden Deactivated -> empty string', () => {
    expect(execEmailFor(access([], { removed: [OWNER] }), 'Admin', true)).toBe('')
    expect(execEmailFor(access([], { overrides: { [OWNER]: { status: 'Deactivated' } } }), 'Admin', true)).toBe('')
  })

  it.each([undefined, null, {}, { doc: null }, { doc: { users: 'x' } }, 'junk'])('malformed access doc %j -> empty string', doc => {
    expect(execEmailFor(doc, 'Invitee', true)).toBe('')
  })

  // AC: only Active OR Invited count. A deny-list on 'Deactivated' alone would let these through.
  it.each([
    ['missing status', { name: 'Odd', email: 'odd@x.com' }],
    ['blank status', { name: 'Odd', email: 'odd@x.com', status: '' }],
    ['Inactive', { name: 'Odd', email: 'odd@x.com', status: 'Inactive' }],
    ['Disabled', { name: 'Odd', email: 'odd@x.com', status: 'Disabled' }],
    ['lower-case deactivated', { name: 'Odd', email: 'odd@x.com', status: 'deactivated' }],
  ])('status %s is neither Active nor Invited -> empty string', (_label, user) => {
    expect(execEmailFor(access([user]), 'Odd', true)).toBe('')
  })
})

describe('default (no flag) stays Active-only', () => {
  it('execEmailFor without the flag ignores Invited', () => {
    expect(execEmailFor(access(users), 'Invitee')).toBe('')
    expect(execEmailFor(access(users), 'Invitee', false)).toBe('')
    expect(execEmailFor(access(users), 'Ravi Kumar')).toBe('ravi@x.com')
  })

  it('staffEmails without options lists only Active people (calendar + offboard)', () => {
    expect(staffEmails(access(users))).toEqual({ admin: OWNER, 'ravi kumar': 'ravi@x.com' })
    expect(staffEmails(access(users), {})).toEqual({ admin: OWNER, 'ravi kumar': 'ravi@x.com' })
    expect(staffEmails(access(users), { includeInvited: false })).toEqual({ admin: OWNER, 'ravi kumar': 'ravi@x.com' })
  })

  it('Active + Invited same name: default resolves the Active one, includeInvited marks it ambiguous', () => {
    const both = [{ name: 'Priya', email: 'p1@x.com', status: 'Active' }, { name: 'Priya', email: 'p2@x.com', status: 'Invited' }]
    expect(staffEmails(access(both)).priya).toBe('p1@x.com')
    expect(staffEmails(access(both), { includeInvited: true }).priya).toBeNull()
  })

  it('staffEmails includeInvited adds Invited but never Deactivated', () => {
    expect(staffEmails(access(users), { includeInvited: true })).toEqual({ admin: OWNER, 'ravi kumar': 'ravi@x.com', invitee: 'inv@x.com' })
  })
})

describe('lead intake call sites opt in to Invited owners', () => {
  const source = (file: string) => readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8')

  it.each(['./websiteLead.ts', './googleAdsLead.ts'])('%s passes includeInvited=true to every execEmailFor call', file => {
    const calls = source(file).match(/execEmailFor\(([^()]|\([^()]*\))*\)/g) ?? []
    expect(calls.length).toBeGreaterThan(0)
    for (const call of calls) expect(call).toMatch(/,\s*true\s*\)$/)
  })
})
