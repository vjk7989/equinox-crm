import { describe, expect, it } from 'vitest'
import { ROLES } from '../../src/auth/roles'
import { BUILT_IN_ROLE_IDS, MIN_PASSWORD, OWNER_EMAIL, WRONG_LOGIN, googleBlocked, isOwnerEmail, isValidEmail, isValidUsername, mapSignInError, normaliseEmail, normaliseUsername, parseCreateUser, passwordError, roleIdsFromAccessDoc } from './lib'

const valid = { name: 'Ravi Kumar', email: 'Ravi@Sterlitee.com', username: 'Ravi.K', role: 'executive', tempPassword: 'Temp1234' }

describe('usernames (ADR-006)', () => {
  it('normalises by trimming and lower-casing', () => {
    expect(normaliseUsername('  Ravi.K_01 ')).toBe('ravi.k_01')
    expect(normaliseUsername(undefined)).toBe('')
    expect(normaliseUsername(42)).toBe('')
  })

  it.each(['abc', 'a.b', 'a-b_c.9', '0'.repeat(30)])('accepts %s', name => {
    expect(isValidUsername(name)).toBe(true)
  })

  it.each([['ab', '2 chars'], ['a'.repeat(31), '31 chars'], ['ravi k', 'space'], ['Ravi', 'uppercase'], ['ravi@x', '@'], ['', 'empty'], ['rávi', 'non-ascii']])('rejects %s (%s)', name => {
    expect(isValidUsername(name)).toBe(false)
  })

  it('an uppercase username is valid only after normalisation', () => {
    expect(isValidUsername('RAVI')).toBe(false)
    expect(isValidUsername(normaliseUsername(' RAVI '))).toBe(true)
  })
})

describe('passwordError (ADR-006)', () => {
  it('requires at least 8 characters', () => {
    expect(MIN_PASSWORD).toBe(8)
    expect(passwordError('1234567')).toBe('Password must be at least 8 characters')
    expect(passwordError('12345678')).toBe('')
  })

  it.each([[undefined], [null], [12345678], ['']])('rejects non-string or empty %j', value => {
    expect(passwordError(value)).toBe('Password must be at least 8 characters')
  })

  it('caps the length at 128', () => {
    expect(passwordError('x'.repeat(128))).toBe('')
    expect(passwordError('x'.repeat(129))).toBe('Password must be at most 128 characters')
  })
})

describe('mapSignInError (ADR-006)', () => {
  it('maps throttling to resource-exhausted', () => {
    expect(mapSignInError('TOO_MANY_ATTEMPTS_TRY_LATER : Access disabled')).toEqual({ code: 'resource-exhausted', message: 'Too many attempts. Try again later.' })
  })

  it('maps a disabled user to permission-denied', () => {
    expect(mapSignInError('USER_DISABLED')).toMatchObject({ code: 'permission-denied' })
  })

  it.each(['INVALID_PASSWORD', 'EMAIL_NOT_FOUND', 'INVALID_LOGIN_CREDENTIALS', 'SOMETHING_NEW', '', undefined, null, 42])('maps %j to the uniform wrong-login error', message => {
    expect(mapSignInError(message)).toEqual({ code: 'unauthenticated', message: 'Wrong username or password' })
  })

  it('WRONG_LOGIN is the exact uniform message', () => {
    expect(WRONG_LOGIN).toEqual({ code: 'unauthenticated', message: 'Wrong username or password' })
  })
})

describe('roleIdsFromAccessDoc (ADR-006)', () => {
  it.each([[null], [undefined], ['x'], [{}], [{ doc: null }], [{ doc: { roles: 'admin' } }]])('returns no custom roles for %j', stored => {
    expect(roleIdsFromAccessDoc(stored)).toEqual([])
  })

  it('reads string ids and skips malformed entries', () => {
    expect(roleIdsFromAccessDoc({ doc: { roles: [{ id: 'site-lead' }, null, { id: 7 }, { label: 'x' }, { id: 'ops' }] } })).toEqual(['site-lead', 'ops'])
  })

  it('built-in ids include hr', () => {
    expect(BUILT_IN_ROLE_IDS).toContain('hr')
    expect(BUILT_IN_ROLE_IDS).toEqual(expect.arrayContaining(['admin', 'manager', 'executive', 'accounts', 'hr']))
  })

  // The partner role was removed from the client (inventory round, decision 3); a server that still accepts it lets
  // an admin create an account whose role the directory drops, so the user silently disappears.
  it('built-in ids match the client roles exactly (no removed partner role)', () => {
    expect([...BUILT_IN_ROLE_IDS].sort()).toEqual(['accounts', 'admin', 'executive', 'gre-desk', 'hr', 'manager'])
    expect(ROLES.map(role => role.id).sort()).toEqual([...BUILT_IN_ROLE_IDS].sort())
  })
})

describe('parseCreateUser (ADR-006)', () => {
  it('lower-cases email and username and trims the name', () => {
    expect(parseCreateUser({ ...valid, name: '  Ravi Kumar ' })).toEqual({ ok: true, value: { name: 'Ravi Kumar', email: 'ravi@sterlitee.com', username: 'ravi.k', role: 'executive', tempPassword: 'Temp1234' } })
  })

  it.each([[null], [undefined], ['x'], [{}]])('rejects %j', data => {
    expect(parseCreateUser(data).ok).toBe(false)
  })

  it.each(['not-an-email', 'a@b', 'a b@c.com', '', 'x'.repeat(115) + '@a.com'])('rejects bad email %j', email => {
    expect(parseCreateUser({ ...valid, email })).toEqual({ ok: false, error: 'Enter a valid email' })
  })

  it.each(['ab', 'ravi k', 'a'.repeat(31)])('rejects bad username %j', username => {
    expect(parseCreateUser({ ...valid, username }).ok).toBe(false)
  })

  it('rejects a missing name, missing role and short temporary password', () => {
    expect(parseCreateUser({ ...valid, name: '  ' })).toEqual({ ok: false, error: 'Name is required' })
    expect(parseCreateUser({ ...valid, role: '' })).toEqual({ ok: false, error: 'Role is required' })
    expect(parseCreateUser({ ...valid, tempPassword: '1234567' })).toEqual({ ok: false, error: 'Password must be at least 8 characters' })
  })

  // Unknown role ids are rejected by adminCreateUser against the access doc (see index.test.ts).
  it('passes any non-empty role through for the caller to check', () => {
    expect(parseCreateUser({ ...valid, role: 'made-up' }).ok).toBe(true)
  })
})

describe('owner email', () => {
  it('matches case- and space-insensitively', () => {
    expect(OWNER_EMAIL).toBe('info@sterlitee.com')
    expect(isOwnerEmail(' Info@Sterlitee.COM ')).toBe(true)
    expect(isOwnerEmail('info@sterlitee.co')).toBe(false)
    expect(normaliseEmail(' A@B.COM ')).toBe('a@b.com')
    expect(isValidEmail('a@b.co')).toBe(true)
  })
})

describe('googleBlocked', () => {
  const google = { sign_in_provider: 'google.com' }
  it.each([
    ['a Google token on a username and password account', { passwordOnly: true, firebase: google }, true],
    ['the same account signed in with a custom token', { passwordOnly: true, firebase: { sign_in_provider: 'custom' } }, false],
    ['the same account signed in with a password', { passwordOnly: true, firebase: { sign_in_provider: 'password' } }, false],
    ['a Google account without the claim', { firebase: google }, false],
    ['no token', undefined, false],
  ])('%s -> %o', (_name, token, expected) => {
    expect(googleBlocked(token)).toBe(expected)
  })
})
