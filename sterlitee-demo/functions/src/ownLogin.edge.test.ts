import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Data = Record<string, unknown>
type Request = { auth?: { uid: string; token: Data }; data?: unknown }

// A stateful account, so each test can ask "which logins work now?" instead of only checking calls.
const fake = vi.hoisted(() => {
  const docs = new Map<string, Record<string, unknown>>()
  const account = { password: '', providers: [] as string[], claims: {} as Record<string, unknown> | undefined, revoked: 0 }
  const order: string[] = []
  const fail = { password: 0, claims: 0, unlink: 0, revoke: 0, getUser: 0, query: 0, allowlist: 0 }
  const hooks = { query: async () => undefined as void, password: async () => undefined as void }
  const trip = (step: keyof typeof fail) => {
    if (fail[step] > 0) { fail[step]--; throw new Error(`${step} down`) }
  }
  const checkId = (path: string) => { if (/^__.*__$/.test(path.split('/')[1])) throw Object.assign(new Error('Resource id is invalid because it is reserved'), { code: 3 }) }
  const snap = (path: string) => ({ id: path.split('/')[1], exists: docs.has(path), data: () => docs.get(path), ref: ref(path) })
  const ref = (path: string) => ({
    path,
    get: async () => { checkId(path); return snap(path) },
    set: async (data: Record<string, unknown>, options?: { merge?: boolean }) => {
      if (path.startsWith('allowlist/')) trip('allowlist')
      docs.set(path, options?.merge ? { ...docs.get(path), ...data } : data)
    },
    delete: async () => { docs.delete(path) },
  })
  let lock: Promise<unknown> = Promise.resolve()
  const db = {
    doc: ref,
    collection: (name: string) => ({ where: (field: string, _op: string, value: unknown) => ({ get: async () => {
      trip('query')
      const found = [...docs].filter(([path, data]) => path.startsWith(`${name}/`) && data[field] === value).map(([path]) => snap(path))
      await hooks.query()
      return { docs: found }
    } }) }),
    // Serialised, as Firestore transactions on the same document are.
    runTransaction: <T>(run: (transaction: unknown) => Promise<T>): Promise<T> => {
      const next = lock.then(async () => {
        const writes: Array<() => unknown> = []
        const result = await run({
          get: (target: { get: () => Promise<unknown> }) => target.get(),
          set: (target: { set: (data: Record<string, unknown>) => unknown }, data: Record<string, unknown>) => writes.push(() => target.set(data)),
          delete: (target: { delete: () => unknown }) => writes.push(() => target.delete()),
        })
        for (const write of writes) await write()
        return result
      })
      lock = next.catch(() => undefined)
      return next
    },
  }
  const auth = {
    getUser: vi.fn(async (uid: string) => {
      trip('getUser')
      return { uid, providerData: account.providers.map(providerId => ({ providerId })), customClaims: account.claims }
    }),
    updateUser: vi.fn(async (_uid: string, change: { password?: string; providersToUnlink?: string[] }) => {
      if (change.password !== undefined) {
        await hooks.password()
        trip('password')
        account.password = change.password
        order.push('password')
      }
      if (change.providersToUnlink) {
        trip('unlink')
        account.providers = account.providers.filter(id => !change.providersToUnlink!.includes(id))
        order.push('unlink')
      }
    }),
    setCustomUserClaims: vi.fn(async (_uid: string, claims: Record<string, unknown>) => { trip('claims'); account.claims = claims; order.push('claims') }),
    revokeRefreshTokens: vi.fn(async () => { trip('revoke'); account.revoked++; order.push('revoke') }),
  }
  class HttpsError extends Error { constructor(public code: string, message: string, public details?: unknown) { super(message) } }
  return { docs, account, order, fail, hooks, db, auth, HttpsError }
})

vi.mock('firebase-admin/auth', () => ({ getAuth: () => fake.auth }))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db }))
vi.mock('firebase-functions/v2/https', () => ({ HttpsError: fake.HttpsError, onCall: (handler: unknown) => handler }))

const { setOwnLogin } = await import('./ownLogin')
const invoke = setOwnLogin as unknown as (request: Request) => Promise<unknown>

const EMAIL = 'boss@sterlitee.com'
const NEW = 'brand-new-password'
const OLD = 'previous-password'
const NOW = new Date('2026-12-22T10:00:00Z')
const seconds = NOW.getTime() / 1000

const request = (data: unknown = {}, token: Data = {}): Request => ({
  auth: { uid: 'u1', token: { email: EMAIL, email_verified: true, auth_time: seconds - 30, firebase: { sign_in_provider: 'google.com' }, ...token } },
  data: data && typeof data === 'object' ? { username: 'boss', newPassword: NEW, ...data } : data,
})
const usernames = () => [...fake.docs].filter(([path, data]) => path.startsWith('usernames/') && data.email === EMAIL).map(([path]) => path.slice(10)).sort()
const worksWith = (username: string, password: string) => fake.docs.get(`usernames/${username}`)?.email === EMAIL && fake.account.password === password
const googleWorks = () => fake.account.providers.includes('google.com') && fake.account.claims?.passwordOnly !== true
const untouched = () => {
  expect(fake.auth.updateUser).not.toHaveBeenCalled()
  expect(fake.auth.setCustomUserClaims).not.toHaveBeenCalled()
  expect(usernames()).toEqual(['old-name'])
}
const refusal = async (promise: Promise<unknown>) => {
  try { await promise } catch (error) { return error as Error & { code?: string; details?: unknown } }
  throw new Error('expected a refusal')
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  fake.docs.clear()
  fake.docs.set(`allowlist/${EMAIL}`, { role: 'admin', email: EMAIL, extra: 'kept' })
  fake.docs.set('usernames/old-name', { email: EMAIL, uid: 'u1' })
  Object.assign(fake.account, { password: OLD, providers: ['google.com', 'password'], claims: { team: 'north', mustChangePassword: true }, revoked: 0 })
  Object.assign(fake.fail, { password: 0, claims: 0, unlink: 0, revoke: 0, getUser: 0, query: 0, allowlist: 0 })
  fake.hooks.query = async () => undefined
  fake.hooks.password = async () => undefined
  fake.order.length = 0
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('setOwnLogin who and when (AC1)', () => {
  it.each(['manager', 'executive', 'accounts', 'hr', 'gre-desk', 'ADMIN', '', undefined, ['admin']])('refuses allowlist role %o', async role => {
    fake.docs.set(`allowlist/${EMAIL}`, { role })
    await expect(invoke(request())).rejects.toMatchObject({ code: 'permission-denied' })
    untouched()
  })

  it.each([
    ['signed out', { data: { username: 'boss', newPassword: NEW } }],
    ['an unverified email', request({}, { email_verified: false })],
    ['no email', request({}, { email: undefined })],
    ['a stranger', request({}, { email: 'who@example.com' })],
  ])('refuses %s', async (_name, input) => {
    await expect(invoke(input)).rejects.toMatchObject({ code: 'permission-denied' })
    untouched()
  })

  it.each([[599, true], [600, true], [601, false], [86400, false]])('sign-in %i seconds ago accepted: %s', async (age, accepted) => {
    const call = invoke(request({}, { auth_time: seconds - age }))
    if (accepted) await expect(call).resolves.toEqual({ ok: true })
    else {
      await expect(call).rejects.toMatchObject({ code: 'failed-precondition' })
      untouched()
    }
  })

  it.each([undefined, 'soon', Number.NaN, {}])('refuses auth_time %o', async authTime => {
    await expect(invoke(request({}, { auth_time: authTime }))).rejects.toMatchObject({ code: 'failed-precondition' })
    untouched()
  })
})

describe('setOwnLogin input limits (AC1)', () => {
  it.each(['abc', 'a'.repeat(30), 'a.b_c-9', '123', '...', '  Boss.One  '])('accepts username %o', async username => {
    await expect(invoke(request({ username }))).resolves.toEqual({ ok: true })
    expect(usernames()).toEqual([username.trim().toLowerCase()])
  })

  it.each(['', '  ', 'ab', 'a'.repeat(31), 'a b', 'a/b', '../x', 'boss@x', 'b\u00f6ss', 'boss\nx', null, undefined, 42, ['boss'], {}])('refuses username %o', async username => {
    await expect(invoke(request({ username }))).rejects.toMatchObject({ code: 'invalid-argument' })
    untouched()
  })

  // Firestore rejects ids of the form __x__, so the read throws a raw error instead of a clear refusal.
  it('refuses a username Firestore reserves with invalid-argument', async () => {
    await expect(invoke(request({ username: '__boss__' }))).rejects.toMatchObject({ code: 'invalid-argument' })
  })

  it.each([[11, false], [12, true], [128, true], [129, false]])('password of %i characters accepted: %s', async (length, accepted) => {
    const call = invoke(request({ newPassword: 'p'.repeat(length) }))
    if (accepted) await expect(call).resolves.toEqual({ ok: true })
    else {
      await expect(call).rejects.toMatchObject({ code: 'invalid-argument' })
      untouched()
    }
  })

  it.each([undefined, null, 123456789012, Array(12).fill('a'), { length: 12 }])('refuses non-text password %o', async newPassword => {
    await expect(invoke(request({ newPassword }))).rejects.toMatchObject({ code: 'invalid-argument' })
    untouched()
  })

  it.each([null, undefined, 'text', 7])('refuses request data %o', async data => {
    await expect(invoke({ ...request(), data })).rejects.toMatchObject({ code: 'invalid-argument' })
    untouched()
  })
})

describe('setOwnLogin result (AC1)', () => {
  it('works in the order password, claims, unlink, revoke', async () => {
    await invoke(request())
    expect(fake.order).toEqual(['password', 'claims', 'unlink', 'revoke'])
    expect(fake.account).toMatchObject({ password: NEW, providers: ['password'], claims: { team: 'north', passwordOnly: true, mustChangePassword: false }, revoked: 1 })
  })

  it('works for an account with no custom claims and no Google link', async () => {
    Object.assign(fake.account, { claims: undefined, providers: ['password'] })
    await expect(invoke(request())).resolves.toEqual({ ok: true })
    expect(fake.account.claims).toEqual({ passwordOnly: true, mustChangePassword: false })
    expect(fake.order).not.toContain('unlink')
    expect(fake.account.revoked).toBe(1)
  })

  it('merges the allowlist row and keeps role and other fields', async () => {
    await invoke(request())
    expect(fake.docs.get(`allowlist/${EMAIL}`)).toEqual({ role: 'admin', email: EMAIL, extra: 'kept', username: 'boss' })
  })

  it('removes every old username of this account and no one else\'s', async () => {
    fake.docs.set('usernames/older', { email: EMAIL })
    fake.docs.set('usernames/other', { email: 'other@sterlitee.com', uid: 'u2' })
    await invoke(request())
    expect(usernames()).toEqual(['boss'])
    expect(fake.docs.has('usernames/other')).toBe(true)
  })

  it('lets the account keep its username and change only the password', async () => {
    await expect(invoke(request({ username: 'old-name' }))).resolves.toEqual({ ok: true })
    expect(worksWith('old-name', NEW)).toBe(true)
    expect(usernames()).toEqual(['old-name'])
  })

  it('never creates a row for the owner, and matches a mixed case email', async () => {
    fake.docs.clear()
    await expect(invoke(request({}, { email: 'Info@Sterlitee.com' }))).resolves.toEqual({ ok: true })
    expect([...fake.docs.keys()]).toEqual(['usernames/boss'])
    expect(fake.docs.get('usernames/boss')).toEqual({ email: 'info@sterlitee.com', uid: 'u1' })
  })

  it.each([{ email: 'other@sterlitee.com' }, { uid: 'u1' }, {}])('refuses a username whose row is %o', async row => {
    fake.docs.set('usernames/boss', row)
    await expect(invoke(request())).rejects.toMatchObject({ code: 'already-exists' })
    expect(fake.docs.get('usernames/boss')).toEqual(row)
    untouched()
  })

  it('gives a username to only one of two admins who ask together', async () => {
    fake.docs.set('allowlist/second@sterlitee.com', { role: 'admin' })
    const results = await Promise.allSettled([invoke(request()), invoke({ ...request({}, { email: 'second@sterlitee.com' }), auth: { uid: 'u2', token: { ...request().auth!.token, email: 'second@sterlitee.com' } } })])
    expect(results.map(result => result.status)).toEqual(['fulfilled', 'rejected'])
    expect(fake.docs.get('usernames/boss')).toEqual({ email: EMAIL, uid: 'u1' })
  })
})

describe('setOwnLogin failures before the claim (AC1)', () => {
  it.each(['getUser', 'password', 'claims'] as const)('%s failing releases the new username and Google still works', async step => {
    fake.fail[step] = 1
    await expect(invoke(request())).rejects.toMatchObject({ code: 'internal' })
    expect(usernames()).toEqual(['old-name'])
    expect(googleWorks()).toBe(true)
    expect(fake.account.revoked).toBe(0)
    await expect(invoke(request())).resolves.toEqual({ ok: true })
    expect(worksWith('boss', NEW)).toBe(true)
  })

  it.each(['getUser', 'password', 'claims'] as const)('%s failing never releases a username it already had', async step => {
    fake.fail[step] = 1
    await expect(invoke(request({ username: 'old-name' }))).rejects.toMatchObject({ code: 'internal' })
    expect(usernames()).toEqual(['old-name'])
  })

  // For an account already on username and password the old password is the only way in.
  it('a failed claims write keeps the old login or says the password changed', async () => {
    Object.assign(fake.account, { providers: ['password'], claims: { passwordOnly: true } })
    fake.fail.claims = 1
    const error = await refusal(invoke(request({}, { passwordOnly: true, firebase: { sign_in_provider: 'custom' } })))
    expect(worksWith('old-name', OLD) || /password (was|has been|is) (changed|saved|set)/i.test(error.message)).toBe(true)
  })
})

describe('setOwnLogin failures after the claim (AC5)', () => {
  it.each(['unlink', 'revoke', 'query', 'allowlist'] as const)('%s failing leaves a working login and a retry finishes', async step => {
    fake.fail[step] = 1
    await refusal(invoke(request()))
    expect(worksWith('boss', NEW)).toBe(true)
    expect(fake.account.claims?.passwordOnly).toBe(true)
    await expect(invoke(request({}, { passwordOnly: true, firebase: { sign_in_provider: 'custom' } }))).resolves.toEqual({ ok: true })
    expect(usernames()).toEqual(['boss'])
    expect(fake.account.providers).toEqual(['password'])
    expect(fake.account.revoked).toBeGreaterThan(0)
    expect(fake.docs.get(`allowlist/${EMAIL}`)).toMatchObject({ role: 'admin', username: 'boss' })
  })

  it('a retry with another username leaves only that one', async () => {
    fake.fail.unlink = 1
    await refusal(invoke(request()))
    await expect(invoke(request({ username: 'chief' }))).resolves.toEqual({ ok: true })
    expect(usernames()).toEqual(['chief'])
    expect(worksWith('chief', NEW)).toBe(true)
  })
})

describe('setOwnLogin run twice at once', () => {
  it('two tabs choosing different usernames leave one of them working', async () => {
    let waiting = 0
    let open: () => void = () => undefined
    const both = new Promise<void>(resolve => { open = resolve })
    // Both lists are read before either tab deletes; a fix that serialises them falls through after the short wait.
    fake.hooks.query = async () => {
      if (++waiting === 2) open()
      await Promise.race([both, new Promise(resolve => setTimeout(resolve, 50))])
    }
    await Promise.allSettled([invoke(request({ username: 'tab-one' })), invoke(request({ username: 'tab-two' }))])
    expect(usernames()).toHaveLength(1)
  })

  it('a failed double submit does not remove the username the other one saved', async () => {
    let failFirst: () => void = () => undefined
    const gate = new Promise<void>(resolve => { failFirst = resolve })
    let calls = 0
    fake.hooks.password = async () => { if (++calls === 1) { await gate; throw new Error('timeout') } }
    const first = refusal(invoke(request()))
    await vi.waitFor(() => expect(calls).toBe(1))
    await expect(invoke(request())).resolves.toEqual({ ok: true })
    failFirst()
    await first
    expect(worksWith('boss', NEW)).toBe(true)
  })
})

describe('setOwnLogin and secrets (AC4)', () => {
  it.each(['password', 'claims', 'unlink', 'revoke', 'query'] as const)('%s failing puts the password in no error, log or document', async step => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map(level => vi.spyOn(console, level).mockImplementation(() => undefined))
    if (step === 'password') fake.auth.updateUser.mockRejectedValueOnce(new Error(`bad password ${NEW}`))
    else fake.fail[step] = 1
    const error = await refusal(invoke(request()))
    expect(`${error.message} ${JSON.stringify(error.details)} ${JSON.stringify(logs.map(log => log.mock.calls))} ${JSON.stringify([...fake.docs])}`).not.toContain(NEW)
  })
})
