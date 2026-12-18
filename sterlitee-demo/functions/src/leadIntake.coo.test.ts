import { describe, expect, it, vi } from 'vitest'

vi.mock('./googleAdsLib', () => ({ awayToday: vi.fn(() => new Set()) }))

const { execEmailFor, phoneKey } = await import('./leadIntake')

// B2: phoneKey = last 10 digits; execEmail by name via the access doc, '' when none or ambiguous.
const access = (users: Record<string, unknown>[], extra: Record<string, unknown> = {}) => ({ doc: { users, overrides: {}, removed: [], ...extra } })

describe('B2 phoneKey', () => {
  it.each([
    ['+91 98765-00001', '9876500001'],
    ['9876500001', '9876500001'],
    ['09876500001', '9876500001'],
    ['0091 (987) 650 0001', '9876500001'],
    ['12345', '12345'],
    ['', ''],
    ['abc', ''],
    ['९८७६५००००१', ''],
  ])('%j -> %j', (raw, key) => {
    expect(phoneKey(raw)).toBe(key)
  })

  it('two formats of the same number give the same key', () => {
    expect(phoneKey('+91 98765 00001')).toBe(phoneKey('98765-00001'))
  })
})

describe('B2 execEmailFor', () => {
  const users = [
    { name: 'Ravi Kumar', email: 'Ravi@X.com', roleId: 'sales', status: 'Active' },
    { name: 'Priya', email: 'p1@x.com', roleId: 'sales', status: 'Active' },
    { name: 'priya', email: 'p2@x.com', roleId: 'sales', status: 'Active' },
    { name: 'Invitee', email: 'inv@x.com', roleId: 'sales', status: 'Invited' },
    { name: 'Gone', email: 'gone@x.com', roleId: 'sales', status: 'Deactivated' },
  ]

  it('maps a name to the lower-cased email, case and whitespace insensitive', () => {
    expect(execEmailFor(access(users), 'Ravi Kumar')).toBe('ravi@x.com')
    expect(execEmailFor(access(users), '  ravi kumar ')).toBe('ravi@x.com')
  })

  it('ambiguous name -> empty string (never null)', () => {
    expect(execEmailFor(access(users), 'Priya')).toBe('')
  })

  it.each(['Invitee', 'Gone', 'Nobody', ''])('%j -> empty string', name => {
    expect(execEmailFor(access(users), name)).toBe('')
  })

  it('a removed user does not resolve', () => {
    expect(execEmailFor(access(users, { removed: ['ravi@x.com'] }), 'Ravi Kumar')).toBe('')
  })

  it('an override status Deactivated wins over users[] Active', () => {
    expect(execEmailFor(access(users, { overrides: { 'ravi@x.com': { status: 'Deactivated' } } }), 'Ravi Kumar')).toBe('')
  })

  it.each([undefined, null, {}, { doc: null }, { doc: { users: 'x' } }, 'junk'])('malformed access doc %j -> empty string', doc => {
    expect(execEmailFor(doc, 'Ravi Kumar')).toBe('')
  })

  it('the same person listed twice with the same email is not ambiguous', () => {
    expect(execEmailFor(access([users[0], { ...users[0] }]), 'Ravi Kumar')).toBe('ravi@x.com')
  })
})
