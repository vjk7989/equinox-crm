import { beforeEach, describe, expect, it, vi } from 'vitest'

type Data = Record<string, unknown>
type Request = { auth?: { uid: string; token: Data }; data?: unknown }

const fake = vi.hoisted(() => {
  const docs = new Map<string, Data>()
  const user = { uid: 'u1', providerData: [{ providerId: 'google.com' }], customClaims: { keep: 'me', mustChangePassword: true } as Data }
  const snap = (path: string) => ({ id: path.split('/')[1], exists: docs.has(path), data: () => docs.get(path), ref: ref(path) })
  const ref = (path: string) => ({
    get: async (): Promise<unknown> => snap(path),
    set: async (data: Data, options?: { merge?: boolean }) => { docs.set(path, options?.merge ? { ...docs.get(path), ...data } : data) },
    delete: async () => { docs.delete(path) },
  })
  const db = {
    doc: ref,
    collection: (name: string) => ({ where: (field: string, _op: string, value: unknown) => ({ get: async () => ({ docs: [...docs].filter(([path, data]) => path.startsWith(`${name}/`) && data[field] === value).map(([path]) => snap(path)) }) }) }),
    runTransaction: async <T>(run: (transaction: unknown) => Promise<T>) => run({ get: async (target: { get: () => unknown }) => target.get(), set: (target: { set: (data: Data) => unknown }, data: Data) => target.set(data), delete: (target: { delete: () => unknown }) => target.delete() }),
  }
  const auth = { getUser: vi.fn(async () => user), updateUser: vi.fn(async () => undefined), setCustomUserClaims: vi.fn(async () => undefined), revokeRefreshTokens: vi.fn(async () => undefined) }
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { docs, db, auth, HttpsError }
})

vi.mock('firebase-admin/auth', () => ({ getAuth: () => fake.auth }))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db }))
vi.mock('firebase-functions/v2/https', () => ({ HttpsError: fake.HttpsError, onCall: (handler: unknown) => handler }))

const { setOwnLogin } = await import('./ownLogin')
const invoke = setOwnLogin as unknown as (request: Request) => Promise<unknown>

const EMAIL = 'boss@sterlitee.com'
const PASSWORD = 'a-long-password'
const request = (token: Data = {}, data: Data = {}): Request => ({
  auth: { uid: 'u1', token: { email: EMAIL, email_verified: true, auth_time: Math.floor(Date.now() / 1000) - 30, firebase: { sign_in_provider: 'google.com' }, ...token } },
  data: { username: 'Boss', newPassword: PASSWORD, ...data },
})

beforeEach(() => {
  vi.clearAllMocks()
  fake.docs.clear()
  fake.docs.set(`allowlist/${EMAIL}`, { role: 'admin', email: EMAIL })
  fake.docs.set('usernames/old-name', { email: EMAIL, uid: 'u1' })
})

describe('setOwnLogin', () => {
  it('sets the password, keeps other claims, unlinks Google and replaces the old username', async () => {
    await expect(invoke(request())).resolves.toEqual({ ok: true })
    expect(fake.auth.updateUser.mock.calls).toEqual([['u1', { password: PASSWORD }], ['u1', { providersToUnlink: ['google.com'] }]])
    expect(fake.auth.setCustomUserClaims).toHaveBeenCalledWith('u1', { keep: 'me', passwordOnly: true, mustChangePassword: false })
    expect(fake.auth.revokeRefreshTokens).toHaveBeenCalledWith('u1')
    expect(fake.docs.get('usernames/boss')).toEqual({ email: EMAIL, uid: 'u1' })
    expect(fake.docs.has('usernames/old-name')).toBe(false)
    expect(fake.docs.get(`allowlist/${EMAIL}`)).toEqual({ role: 'admin', email: EMAIL, username: 'boss' })
  })

  it('does not create an allowlist row for the owner', async () => {
    await invoke(request({ email: 'info@sterlitee.com' }))
    expect(fake.docs.has('allowlist/info@sterlitee.com')).toBe(false)
  })

  it('refuses a username held by someone else', async () => {
    fake.docs.set('usernames/boss', { email: 'other@sterlitee.com' })
    await expect(invoke(request())).rejects.toMatchObject({ code: 'already-exists', message: 'That username is taken' })
    expect(fake.auth.updateUser).not.toHaveBeenCalled()
    expect(fake.docs.get('usernames/boss')).toEqual({ email: 'other@sterlitee.com' })
  })

  it.each([
    ['an old sign-in', { auth_time: Math.floor(Date.now() / 1000) - 601 }, {}, 'failed-precondition'],
    ['no sign-in time', { auth_time: undefined }, {}, 'failed-precondition'],
    ['a non-admin', { email: 'exec@sterlitee.com' }, {}, 'permission-denied'],
    ['a Google token after the switch', { passwordOnly: true }, {}, 'permission-denied'],
    ['an 11 character password', {}, { newPassword: 'x'.repeat(11) }, 'invalid-argument'],
    ['a 129 character password', {}, { newPassword: 'x'.repeat(129) }, 'invalid-argument'],
    ['a bad username', {}, { username: 'a b' }, 'invalid-argument'],
  ])('refuses %s', async (_name, token, data, code) => {
    await expect(invoke(request(token, data))).rejects.toMatchObject({ code })
    expect(fake.auth.updateUser).not.toHaveBeenCalled()
    expect(fake.docs.has('usernames/boss')).toBe(false)
  })

  it.each(['updateUser', 'setCustomUserClaims'] as const)('releases the new username when %s fails', async step => {
    fake.auth[step].mockRejectedValueOnce(new Error('down'))
    await expect(invoke(request())).rejects.toMatchObject({ code: 'internal' })
    expect(fake.docs.has('usernames/boss')).toBe(false)
    expect(fake.docs.has('usernames/old-name')).toBe(true)
    if (step === 'updateUser') expect(fake.auth.setCustomUserClaims).not.toHaveBeenCalled()
  })

  it('keeps a username the account already held when the password change fails', async () => {
    fake.auth.updateUser.mockRejectedValueOnce(new Error('down'))
    await expect(invoke(request({}, { username: 'old-name' }))).rejects.toMatchObject({ code: 'internal' })
    expect(fake.docs.has('usernames/old-name')).toBe(true)
  })
})
