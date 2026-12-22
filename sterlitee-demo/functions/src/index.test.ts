import { beforeEach, describe, expect, it, vi } from 'vitest'

type Data = Record<string, unknown>
type User = { uid: string; email: string; customClaims?: Data; disabled?: boolean }
type Request = { auth?: { uid: string; token: Data }; data?: unknown }

const fake = vi.hoisted(() => {
  const docs = new Map<string, Data>()
  const users = new Map<string, User>()
  const ref = (path: string) => ({
    path,
    get: async () => ({ exists: docs.has(path), data: () => docs.get(path) }),
    create: async (data: Data) => {
      if (docs.has(path)) throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 })
      docs.set(path, data)
    },
    set: async (data: Data) => { docs.set(path, data) },
    delete: async () => { docs.delete(path) },
  })
  const db = {
    doc: (path: string) => ref(path),
    collection: (name: string) => ({
      where: (field: string, _op: string, value: unknown) => ({
        get: async () => ({ docs: [...docs].filter(([path, data]) => path.startsWith(`${name}/`) && data[field] === value).map(([path]) => ({ ref: ref(path) })) }),
      }),
    }),
  }
  const auth = {
    getUserByEmail: vi.fn(async (email: string) => {
      const user = users.get(email)
      if (!user) throw Object.assign(new Error('not found'), { code: 'auth/user-not-found' })
      return user
    }),
    getUser: vi.fn(async (uid: string) => [...users.values()].find(user => user.uid === uid)),
    createUser: vi.fn(async (input: { email: string }) => {
      const user = { uid: `uid-${input.email}`, email: input.email }
      users.set(input.email, user)
      return user
    }),
    setCustomUserClaims: vi.fn(async () => undefined),
    updateUser: vi.fn(async () => undefined),
    deleteUser: vi.fn(async (uid: string) => {
      for (const [email, user] of users) if (user.uid === uid) users.delete(email)
    }),
    revokeRefreshTokens: vi.fn(async () => undefined),
    createCustomToken: vi.fn(async (uid: string) => `token-for-${uid}`),
  }
  class HttpsError extends Error {
    code: string
    constructor(code: string, message: string) {
      super(message)
      this.code = code
    }
  }
  return { docs, users, db, auth, HttpsError }
})

vi.mock('firebase-admin/app', () => ({ initializeApp: vi.fn() }))
vi.mock('firebase-admin/auth', () => ({ getAuth: () => fake.auth }))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db }))
vi.mock('firebase-functions/v2', () => ({ setGlobalOptions: vi.fn() }))
vi.mock('firebase-functions/v2/https', () => ({ HttpsError: fake.HttpsError, onCall: (handler: unknown) => handler, onRequest: (handler: unknown) => handler }))

import * as callables from './index'

const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)

const invoke = (callable: unknown, request: Request) => (callable as (request: Request) => Promise<unknown>)(request)
const as = (email: string, verified = true): Pick<Request, 'auth'> => ({ auth: { uid: `uid-${email}`, token: { email, email_verified: verified } } })
const OWNER = as('info@sterlitee.com')
const NEW_USER = { name: 'Ravi', email: 'Ravi@Sterlitee.com', username: 'Ravi.K', role: 'executive', tempPassword: 'Temp1234' }
const response = (ok: boolean, body: unknown) => ({ ok, json: async () => body })

beforeEach(() => {
  vi.clearAllMocks()
  fake.docs.clear()
  fake.users.clear()
  fake.docs.set('allowlist/boss@sterlitee.com', { role: 'admin', email: 'boss@sterlitee.com' })
  fake.docs.set('allowlist/exec@sterlitee.com', { role: 'executive', email: 'exec@sterlitee.com' })
})

const ADMIN_CALLS: Array<[string, unknown]> = [
  ['adminCreateUser', NEW_USER],
  ['adminResetPassword', { email: 'exec@sterlitee.com', tempPassword: 'Temp1234' }],
  ['adminSetDisabled', { email: 'exec@sterlitee.com', disabled: true }],
  ['adminDeleteUser', { email: 'exec@sterlitee.com' }],
]
const callable = (name: string) => (callables as Record<string, unknown>)[name]

describe('admin gate', () => {
  it.each(ADMIN_CALLS)('%s rejects a non-admin with permission-denied', async (name, data) => {
    await expect(invoke(callable(name), { ...as('exec@sterlitee.com'), data })).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it.each(ADMIN_CALLS)('%s rejects an unlisted or signed-out caller', async (name, data) => {
    await expect(invoke(callable(name), { ...as('stranger@example.com'), data })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(invoke(callable(name), { data })).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it.each(ADMIN_CALLS)('%s rejects an unverified admin and an unverified owner', async (name, data) => {
    await expect(invoke(callable(name), { ...as('boss@sterlitee.com', false), data })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(invoke(callable(name), { ...as('info@sterlitee.com', false), data })).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it('allows the owner without an allowlist doc, whatever the email case', async () => {
    expect(fake.docs.has('allowlist/info@sterlitee.com')).toBe(false)
    await expect(invoke(callables.adminSetDisabled, { ...as('Info@Sterlitee.com'), data: { email: 'exec@sterlitee.com', disabled: true } })).resolves.toEqual({ ok: true })
  })

  it('allows an allowlisted admin', async () => {
    await expect(invoke(callables.adminSetDisabled, { ...as('Boss@Sterlitee.com'), data: { email: 'exec@sterlitee.com', disabled: false } })).resolves.toEqual({ ok: true })
  })
})

describe('adminCreateUser', () => {
  it('creates the auth user, sets mustChangePassword and writes allowlist + usernames', async () => {
    const result = await invoke(callables.adminCreateUser, { ...OWNER, data: NEW_USER })
    expect(result).toEqual({ uid: 'uid-ravi@sterlitee.com' })
    expect(fake.auth.createUser).toHaveBeenCalledWith({ email: 'ravi@sterlitee.com', password: 'Temp1234', displayName: 'Ravi', emailVerified: true })
    expect(fake.auth.setCustomUserClaims).toHaveBeenCalledWith('uid-ravi@sterlitee.com', { mustChangePassword: true })
    expect(fake.docs.get('allowlist/ravi@sterlitee.com')).toEqual({ role: 'executive', email: 'ravi@sterlitee.com', username: 'ravi.k' })
    expect(fake.docs.get('usernames/ravi.k')).toEqual({ email: 'ravi@sterlitee.com', uid: 'uid-ravi@sterlitee.com' })
  })

  it('rejects a taken username with already-exists and leaves it untouched', async () => {
    fake.docs.set('usernames/ravi.k', { email: 'other@sterlitee.com', uid: 'u-other' })
    await expect(invoke(callables.adminCreateUser, { ...OWNER, data: NEW_USER })).rejects.toMatchObject({ code: 'already-exists' })
    expect(fake.auth.createUser).not.toHaveBeenCalled()
    expect(fake.docs.get('usernames/ravi.k')).toEqual({ email: 'other@sterlitee.com', uid: 'u-other' })
  })

  it('rejects an email that already has an account with already-exists', async () => {
    fake.users.set('ravi@sterlitee.com', { uid: 'u1', email: 'ravi@sterlitee.com' })
    await expect(invoke(callables.adminCreateUser, { ...OWNER, data: NEW_USER })).rejects.toMatchObject({ code: 'already-exists' })
    expect(fake.docs.has('usernames/ravi.k')).toBe(false)
  })

  it('rolls back the username reservation when auth.createUser fails', async () => {
    fake.auth.createUser.mockRejectedValueOnce(Object.assign(new Error('boom'), { code: 'auth/internal-error' }))
    await expect(invoke(callables.adminCreateUser, { ...OWNER, data: NEW_USER })).rejects.toMatchObject({ code: 'internal' })
    expect(fake.docs.has('usernames/ravi.k')).toBe(false)
    expect(fake.docs.has('allowlist/ravi@sterlitee.com')).toBe(false)
  })

  it('maps a racing auth/email-already-exists to already-exists and rolls back', async () => {
    fake.auth.createUser.mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 'auth/email-already-exists' }))
    await expect(invoke(callables.adminCreateUser, { ...OWNER, data: NEW_USER })).rejects.toMatchObject({ code: 'already-exists' })
    expect(fake.docs.has('usernames/ravi.k')).toBe(false)
  })

  // Otherwise the half-made auth user blocks every retry with "That email already has an account".
  it('removes the created auth user when a later step fails', async () => {
    fake.auth.setCustomUserClaims.mockRejectedValueOnce(new Error('claims failed'))
    await expect(invoke(callables.adminCreateUser, { ...OWNER, data: NEW_USER })).rejects.toMatchObject({ code: 'internal' })
    expect(fake.docs.has('usernames/ravi.k')).toBe(false)
    expect(fake.users.has('ravi@sterlitee.com')).toBe(false)
  })

  it('rejects an unknown role and accepts a custom role from the access doc', async () => {
    await expect(invoke(callables.adminCreateUser, { ...OWNER, data: { ...NEW_USER, role: 'site-lead' } })).rejects.toMatchObject({ code: 'invalid-argument', message: 'Unknown role' })
    fake.docs.set('shared_documents/access', { doc: { roles: [{ id: 'site-lead' }] } })
    await expect(invoke(callables.adminCreateUser, { ...OWNER, data: { ...NEW_USER, role: 'site-lead' } })).resolves.toEqual({ uid: 'uid-ravi@sterlitee.com' })
  })

  it.each([[{ ...NEW_USER, email: 'bad' }], [{ ...NEW_USER, username: 'r k' }], [{ ...NEW_USER, tempPassword: '1234567' }], [null]])('rejects invalid input %j with invalid-argument', async data => {
    await expect(invoke(callables.adminCreateUser, { ...OWNER, data })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(fake.auth.createUser).not.toHaveBeenCalled()
  })
})

describe('adminDeleteUser / adminSetDisabled', () => {
  it.each(['info@sterlitee.com', ' Info@Sterlitee.COM '])('adminDeleteUser refuses the owner (%j)', async email => {
    fake.users.set('info@sterlitee.com', { uid: 'owner', email: 'info@sterlitee.com' })
    await expect(invoke(callables.adminDeleteUser, { ...OWNER, data: { email } })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(fake.auth.deleteUser).not.toHaveBeenCalled()
  })

  it.each(['info@sterlitee.com', 'INFO@sterlitee.com'])('adminSetDisabled refuses the owner (%j)', async email => {
    await expect(invoke(callables.adminSetDisabled, { ...OWNER, data: { email, disabled: true } })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(fake.auth.updateUser).not.toHaveBeenCalled()
  })

  it('adminDeleteUser removes the auth user, its usernames and its allowlist entry', async () => {
    fake.users.set('ravi@sterlitee.com', { uid: 'u1', email: 'ravi@sterlitee.com' })
    fake.docs.set('usernames/ravi.k', { email: 'ravi@sterlitee.com', uid: 'u1' })
    fake.docs.set('usernames/ravi', { email: 'ravi@sterlitee.com', uid: 'u1' })
    fake.docs.set('usernames/other', { email: 'other@sterlitee.com', uid: 'u2' })
    fake.docs.set('allowlist/ravi@sterlitee.com', { role: 'executive' })
    await expect(invoke(callables.adminDeleteUser, { ...OWNER, data: { email: 'Ravi@Sterlitee.com' } })).resolves.toEqual({ ok: true })
    expect(fake.auth.deleteUser).toHaveBeenCalledWith('u1')
    expect([...fake.docs.keys()].filter(key => key.startsWith('usernames/'))).toEqual(['usernames/other'])
    expect(fake.docs.has('allowlist/ravi@sterlitee.com')).toBe(false)
  })

  it('adminDeleteUser still clears the allowlist for a Google-only invitee', async () => {
    await expect(invoke(callables.adminDeleteUser, { ...OWNER, data: { email: 'exec@sterlitee.com' } })).resolves.toEqual({ ok: true })
    expect(fake.auth.deleteUser).not.toHaveBeenCalled()
    expect(fake.docs.has('allowlist/exec@sterlitee.com')).toBe(false)
  })

  it('adminSetDisabled disables and revokes, enables without revoking, and needs a strict true', async () => {
    fake.users.set('ravi@sterlitee.com', { uid: 'u1', email: 'ravi@sterlitee.com' })
    await invoke(callables.adminSetDisabled, { ...OWNER, data: { email: 'ravi@sterlitee.com', disabled: true } })
    expect(fake.auth.updateUser).toHaveBeenLastCalledWith('u1', { disabled: true })
    expect(fake.auth.revokeRefreshTokens).toHaveBeenCalledTimes(1)
    await invoke(callables.adminSetDisabled, { ...OWNER, data: { email: 'ravi@sterlitee.com', disabled: 'true' } })
    expect(fake.auth.updateUser).toHaveBeenLastCalledWith('u1', { disabled: false })
    expect(fake.auth.revokeRefreshTokens).toHaveBeenCalledTimes(1)
  })

  it.each([[{}], [{ email: '  ' }], [null]])('requires an email (%j)', async data => {
    await expect(invoke(callables.adminDeleteUser, { ...OWNER, data })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})

describe('adminResetPassword', () => {
  it('sets the password, keeps other claims, forces a change and revokes sessions', async () => {
    fake.users.set('ravi@sterlitee.com', { uid: 'u1', email: 'ravi@sterlitee.com', customClaims: { team: 'north', mustChangePassword: false } })
    await expect(invoke(callables.adminResetPassword, { ...OWNER, data: { email: 'ravi@sterlitee.com', tempPassword: 'NewTemp99' } })).resolves.toEqual({ ok: true })
    expect(fake.auth.updateUser).toHaveBeenCalledWith('u1', { password: 'NewTemp99' })
    expect(fake.auth.setCustomUserClaims).toHaveBeenCalledWith('u1', { team: 'north', mustChangePassword: true })
    expect(fake.auth.revokeRefreshTokens).toHaveBeenCalledWith('u1')
  })

  it('rejects a short password and an unknown email', async () => {
    await expect(invoke(callables.adminResetPassword, { ...OWNER, data: { email: 'ravi@sterlitee.com', tempPassword: '1234567' } })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(invoke(callables.adminResetPassword, { ...OWNER, data: { email: 'nobody@sterlitee.com', tempPassword: 'Temp1234' } })).rejects.toMatchObject({ code: 'not-found' })
  })
})

describe('signInWithUsername', () => {
  beforeEach(() => {
    fake.docs.set('usernames/ravi.k', { email: 'ravi@sterlitee.com', uid: 'u1' })
  })

  const attempt = (username: unknown, password: unknown) => invoke(callables.signInWithUsername, { data: { username, password } })
  const failureOf = async (work: Promise<unknown>) => {
    try {
      await work
    } catch (error) {
      const { code, message } = error as { code: string; message: string }
      return { code, message }
    }
    throw new Error('expected a rejection')
  }

  it('returns {token} for the right password, looking up the lower-cased username', async () => {
    fetchMock.mockResolvedValue(response(true, { localId: 'u1' }))
    await expect(attempt(' Ravi.K ', 'Secret123')).resolves.toEqual({ token: 'token-for-u1' })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toContain('identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=')
    expect(JSON.parse(init.body)).toEqual({ email: 'ravi@sterlitee.com', password: 'Secret123', returnSecureToken: false })
  })

  it('gives the same code and message for an unknown username and a wrong password', async () => {
    const unknown = await failureOf(attempt('nobody', 'Secret123'))
    expect(fetchMock).not.toHaveBeenCalled()
    fetchMock.mockResolvedValue(response(false, { error: { message: 'INVALID_LOGIN_CREDENTIALS' } }))
    const wrong = await failureOf(attempt('ravi.k', 'nope-nope'))
    expect(unknown).toEqual({ code: 'unauthenticated', message: 'Wrong username or password' })
    expect(wrong).toEqual(unknown)
  })

  it.each([['', 'Secret123'], ['ravi.k', ''], [undefined, undefined], [42, ['x']]])('treats missing or malformed credentials (%j, %j) as a wrong login', async (username, password) => {
    expect(await failureOf(attempt(username, password))).toEqual({ code: 'unauthenticated', message: 'Wrong username or password' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('treats a usernames doc without uid as unknown', async () => {
    fake.docs.set('usernames/half', { email: 'half@sterlitee.com' })
    expect(await failureOf(attempt('half', 'Secret123'))).toEqual({ code: 'unauthenticated', message: 'Wrong username or password' })
  })

  it('maps throttling and disabled accounts, and a non-JSON error body to a wrong login', async () => {
    fetchMock.mockResolvedValueOnce(response(false, { error: { message: 'TOO_MANY_ATTEMPTS_TRY_LATER' } }))
    expect(await failureOf(attempt('ravi.k', 'Secret123'))).toMatchObject({ code: 'resource-exhausted' })
    fetchMock.mockResolvedValueOnce(response(false, { error: { message: 'USER_DISABLED' } }))
    expect(await failureOf(attempt('ravi.k', 'Secret123'))).toMatchObject({ code: 'permission-denied' })
    fetchMock.mockResolvedValueOnce({ ok: false, json: async () => { throw new Error('not json') } })
    expect(await failureOf(attempt('ravi.k', 'Secret123'))).toEqual({ code: 'unauthenticated', message: 'Wrong username or password' })
    expect(fake.auth.createCustomToken).not.toHaveBeenCalled()
  })
})

describe('changeOwnPassword', () => {
  it('rejects a signed-out caller with unauthenticated', async () => {
    await expect(invoke(callables.changeOwnPassword, { data: { newPassword: 'Secret123' } })).rejects.toMatchObject({ code: 'unauthenticated' })
  })

  it.each([['1234567'], [''], [undefined]])('rejects a short or missing password %j with invalid-argument', async newPassword => {
    fake.users.set('ravi@sterlitee.com', { uid: 'u1', email: 'ravi@sterlitee.com' })
    await expect(invoke(callables.changeOwnPassword, { auth: { uid: 'u1', token: {} }, data: { newPassword } })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(fake.auth.updateUser).not.toHaveBeenCalled()
  })

  it('updates the password and clears mustChangePassword while keeping other claims', async () => {
    fake.users.set('ravi@sterlitee.com', { uid: 'u1', email: 'ravi@sterlitee.com', customClaims: { team: 'north', mustChangePassword: true } })
    await expect(invoke(callables.changeOwnPassword, { auth: { uid: 'u1', token: {} }, data: { newPassword: 'Secret123' } })).resolves.toEqual({ ok: true })
    expect(fake.auth.updateUser).toHaveBeenCalledWith('u1', { password: 'Secret123' })
    expect(fake.auth.setCustomUserClaims).toHaveBeenCalledWith('u1', { team: 'north', mustChangePassword: false })
  })
})

describe('whatsapp bot and email exports', () => {
  it.each(['waBotOnInbound', 'waBotResume', 'mailOutbox', 'mailFlush', 'mailUnsubscribe', 'mailTest'])('exports %s', name => {
    expect(callable(name)).toBeDefined()
  })
  // ci/callables.mjs derives the open-callables list from index.ts, so these must be picked up without a hand-kept list.
  it('ci derives the new public functions from index.ts', async () => {
    const { publicFunctionNames } = await import('../../../ci/callables.mjs')
    const names = publicFunctionNames(new URL('.', import.meta.url).pathname.replace(/^\/(\w:)/, '$1'))
    for (const name of ['wabotresume', 'mailunsubscribe', 'mailtest']) expect(names).toContain(name)
    for (const name of ['mailoutbox', 'mailflush', 'wabotoninbound']) expect(names).not.toContain(name)
  })
})

describe('username and password accounts', () => {
  const googleToken = { passwordOnly: true, firebase: { sign_in_provider: 'google.com' } }
  const reset = { email: 'info@sterlitee.com', tempPassword: 'Secret123' }

  it('only the owner may reset the owner password', async () => {
    fake.docs.set('allowlist/boss@sterlitee.com', { role: 'admin' })
    await expect(invoke(callables.adminResetPassword, { ...as('boss@sterlitee.com'), data: reset })).rejects.toMatchObject({ code: 'permission-denied', message: 'Only the owner can reset the owner password' })
    expect(fake.auth.updateUser).not.toHaveBeenCalled()
  })

  it('refuses a blocked Google token on admin calls and on changeOwnPassword', async () => {
    const token = { email: 'info@sterlitee.com', email_verified: true, ...googleToken }
    await expect(invoke(callables.adminResetPassword, { auth: { uid: 'u1', token }, data: reset })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(invoke(callables.changeOwnPassword, { auth: { uid: 'u1', token }, data: { newPassword: 'Secret123' } })).rejects.toMatchObject({ code: 'permission-denied' })
    expect(fake.auth.updateUser).not.toHaveBeenCalled()
  })
})

describe('password floor follows the target account', () => {
  const eleven = 'x'.repeat(11)
  const owner = { auth: { uid: 'u1', token: { email: 'info@sterlitee.com', email_verified: true } } }
  const seed = (passwordOnly: boolean) => fake.users.set('boss@sterlitee.com', { uid: 'u1', email: 'boss@sterlitee.com', customClaims: passwordOnly ? { passwordOnly: true } : {} } as never)
  const changes = [
    ['changeOwnPassword', () => invoke(callables.changeOwnPassword, { auth: { uid: 'u1', token: {} }, data: { newPassword: eleven } })],
    ['adminResetPassword', () => invoke(callables.adminResetPassword, { ...owner, data: { email: 'boss@sterlitee.com', tempPassword: eleven } })],
  ] as const

  it.each(changes)('%s needs 12 characters on a username and password account', async (_name, change) => {
    seed(true)
    await expect(change()).rejects.toMatchObject({ code: 'invalid-argument', message: 'Password must be at least 12 characters' })
    expect(fake.auth.updateUser).not.toHaveBeenCalled()
  })

  it.each(changes)('%s still accepts 11 characters on other accounts', async (_name, change) => {
    seed(false)
    await expect(change()).resolves.toEqual({ ok: true })
  })
})
