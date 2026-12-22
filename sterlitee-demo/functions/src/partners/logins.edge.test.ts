import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as kit from './portalKit.testutil'
import { NOW, PASSWORD, all, call, docs, row, seconds, send, session, users } from './portalKit.testutil'

vi.mock('firebase-admin/app', () => ({ initializeApp: vi.fn() }))
vi.mock('firebase-admin/auth', async () => (await import('./portalKit.testutil')).authMock)
vi.mock('firebase-admin/firestore', async () => ({ ...(await import('./portalKit.testutil')).firestoreMock, Timestamp: {}, FieldPath: {} }))
vi.mock('firebase-admin/storage', async () => (await import('../collection.testutil')).storageMock)
const api = await import('../index')

const NEW_PASSWORD = 'changed-by-asha-1'
const ACCOUNTS = 'acc@x.com'
const input = { partnerId: 'c-aaa111', username: 'asha', name: 'Asha', tempPassword: PASSWORD }
const staffInput = { name: 'Ravi', email: 'ravi@x.com', username: 'ravi', role: 'executive', tempPassword: 'Temp12345' }
const create = async (patch: object = {}) => (await call(api.partnerLoginCreate, ACCOUNTS, { ...input, ...patch })).uid as string
// A login that has already replaced its temporary password.
const ready = async (patch: object = {}) => {
  const uid = await create(patch)
  await send(api.changeOwnPassword, session(uid), { newPassword: NEW_PASSWORD })
  return uid
}
const later = (ms: number) => vi.setSystemTime(Date.now() + ms)
const view = (who: ReturnType<typeof session>) => send(api.partnerPortalData, who)
const refused = (code: string) => ({ code })
const usernames = () => [...docs.keys()].filter(path => path.startsWith('usernames/'))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  kit.start()
})
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('usernames', () => {
  it.each(['', 'ab', 'a'.repeat(31), 'a b', 'a/b', 'a@b', 'ašha', '__admin__', '____', null, 7, {}])('refuses %j and creates nothing', async username => {
    await expect(create({ username })).rejects.toMatchObject(refused('invalid-argument'))
    expect(users.size).toBe(0)
    expect(usernames()).toEqual([])
  })

  it.each([['abc', 'abc'], ['a'.repeat(30), 'a'.repeat(30)], ['  Asha.K-1_x ', 'asha.k-1_x']])('accepts %j', async (username, stored) => {
    await create({ username })
    expect(usernames()).toEqual([`usernames/${stored}`])
  })

  it('gives a contested name to one of two partners, and the other leaves no account', async () => {
    const results = await Promise.allSettled([create(), create({ partnerId: 'c-bbb222', username: 'ASHA' })])
    expect(results.map(item => item.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(results.find(item => item.status === 'rejected')).toMatchObject({ reason: { code: 'already-exists' } })
    expect(users.size).toBe(1)
    expect(all('partner_logins')).toHaveLength(1)
  })

  it('never shares a name between staff and partners, whoever comes first', async () => {
    await call(api.adminCreateUser, 'adm@x.com', staffInput)
    const stored = structuredClone(row('usernames/ravi'))
    await expect(create({ username: 'ravi' })).rejects.toMatchObject(refused('already-exists'))
    expect(row('usernames/ravi')).toEqual(stored)
    await create()
    await expect(call(api.adminCreateUser, 'adm@x.com', { ...staffInput, email: 'new@x.com', username: 'asha' })).rejects.toMatchObject(refused('already-exists'))
    await expect(call(api.setOwnLogin, 'adm@x.com', { username: 'asha', newPassword: NEW_PASSWORD })).rejects.toMatchObject(refused('already-exists'))
    expect(row('usernames/asha').partnerId).toBe('c-aaa111')
  })

  it.each(['createUser', 'setCustomUserClaims', 'set usernames/', 'set partner_logins/'])('leaves nothing behind when it fails at: %s', async on => {
    kit.before.push({ on, run: () => { throw new Error(`down ${PASSWORD}`) } })
    const error = await create().catch(reason => reason)
    expect(error).toMatchObject(refused('internal'))
    expect(error.message).not.toContain(PASSWORD)
    expect([users.size, usernames().length, all('partner_logins').length]).toEqual([0, 0, 0])
    await expect(create()).resolves.toEqual(expect.any(String))
  })
})

describe('the temporary password', () => {
  it('opens nothing but the password change', async () => {
    const uid = await create()
    for (const fn of [api.partnerPortalData, api.partnerPortalRegister, api.partnerPortalClaim]) await expect(send(fn, session(uid), { name: 'K', phone: '9876500001' })).rejects.toMatchObject(refused('failed-precondition'))
    expect(all('partner_access_log')).toEqual([])
    expect(all('partner_registrations')).toEqual([])
    for (const newPassword of ['', 'x'.repeat(11), 'x'.repeat(129), null]) await expect(send(api.changeOwnPassword, session(uid), { newPassword })).rejects.toMatchObject(refused('invalid-argument'))
    await send(api.changeOwnPassword, session(uid), { newPassword: 'x'.repeat(12) })
    expect(users.get(uid)!.customClaims).toEqual({ portalPartnerId: 'c-aaa111', passwordOnly: true, mustChangePassword: false })
    await expect(view(session(uid))).resolves.toMatchObject({ partner: { name: 'c-aaa111 Realty' } })
  })

  it('must be changed again after a reset', async () => {
    const uid = await ready()
    later(5000)
    await call(api.partnerLoginReset, ACCOUNTS, { uid, tempPassword: 'another-temporary' })
    later(5000)
    await expect(view(session(uid))).rejects.toMatchObject(refused('failed-precondition'))
  })
})

describe('closing a login', () => {
  const closings: [string, (uid: string) => Promise<unknown>][] = [
    ['reset', uid => call(api.partnerLoginReset, ACCOUNTS, { uid, tempPassword: 'another-temporary' })],
    ['disable', uid => call(api.partnerLoginSetActive, ACCOUNTS, { uid, active: false })],
    ['archive', () => call(api.partnerArchive, 'adm@x.com', { id: 'ag-1', version: 1, archived: true })],
    ['terminate', () => call(api.agencyTerminate, ACCOUNTS, { id: 'ag-1', reason: 'Over' })],
  ]
  const open = async () => {
    const uid = await ready({ partnerId: 'ag-1' })
    const kept = session(uid)
    await expect(view(kept)).resolves.toBeDefined()
    later(5000)
    return { uid, kept }
  }

  it.each(closings)('%s refuses the kept token at every portal callable', async (_name, close) => {
    const { uid, kept } = await open()
    await close(uid)
    for (const fn of [api.partnerPortalData, api.partnerPortalRegister, api.partnerPortalClaim]) await expect(send(fn, kept)).rejects.toMatchObject(refused('unauthenticated'))
    expect(users.get(uid)!.revoked).toBe(1)
  })

  // Otherwise whoever holds the old session sets a password of their own and is back in.
  it.each(closings)('%s refuses the kept token a password change', async (_name, close) => {
    const { uid, kept } = await open()
    await close(uid)
    const stored = structuredClone(users.get(uid))
    await expect(send(api.changeOwnPassword, kept, { newPassword: 'attacker-password' })).rejects.toMatchObject({ code: expect.stringMatching(/unauthenticated|permission-denied/) })
    expect(users.get(uid)).toEqual(stored)
  })

  it('refuses a session opened with the old password while the reset is running', async () => {
    const { uid } = await open()
    let slipped = session(uid)
    kit.before.push({ on: 'updateUser', run: () => { slipped = session(uid) } })
    await call(api.partnerLoginReset, ACCOUNTS, { uid, tempPassword: 'another-temporary' })
    later(5000)
    await expect(view(slipped)).rejects.toMatchObject(refused('unauthenticated'))
  })

  it('ends access even when Firebase Auth cannot be reached', async () => {
    const { uid, kept } = await open()
    kit.before.push({ on: 'updateUser', run: () => { throw new Error('auth down') } })
    await expect(call(api.partnerLoginSetActive, ACCOUNTS, { uid, active: false })).rejects.toThrow()
    await expect(view(kept)).rejects.toMatchObject(refused('unauthenticated'))
  })

  it('switching on again asks for a new sign-in, and is refused while the partner is archived', async () => {
    const { uid, kept } = await open()
    await call(api.partnerLoginSetActive, ACCOUNTS, { uid, active: false })
    later(5000)
    await call(api.partnerLoginSetActive, ACCOUNTS, { uid, active: true })
    await expect(view(kept)).rejects.toMatchObject(refused('unauthenticated'))
    await expect(view(session(uid))).resolves.toBeDefined()
    await call(api.partnerArchive, 'adm@x.com', { id: 'ag-1', version: 1, archived: true })
    await expect(call(api.partnerLoginSetActive, ACCOUNTS, { uid, active: true })).rejects.toMatchObject(refused('failed-precondition'))
    expect(users.get(uid)!.disabled).toBe(true)
  })

  it('restoring an archived partner does not reopen its logins', async () => {
    const { uid } = await open()
    await call(api.partnerArchive, 'adm@x.com', { id: 'ag-1', version: 1, archived: true })
    await call(api.partnerArchive, 'adm@x.com', { id: 'ag-1', version: 2, archived: false })
    later(5000)
    await expect(view(session(uid))).rejects.toMatchObject(refused('unauthenticated'))
  })
})

describe('staff and partner accounts stay apart', () => {
  it('partner callables cannot touch a staff account', async () => {
    const { uid } = await call(api.adminCreateUser, 'adm@x.com', staffInput)
    const stored = structuredClone(users.get(uid))
    for (const target of [uid, 'staff-info@sterlitee.com', '../allowlist', '', null]) {
      await expect(call(api.partnerLoginReset, ACCOUNTS, { uid: target, tempPassword: PASSWORD })).rejects.toMatchObject({ code: expect.stringMatching(/not-found|invalid-argument/) })
      await expect(call(api.partnerLoginSetActive, ACCOUNTS, { uid: target, active: false })).rejects.toMatchObject({ code: expect.stringMatching(/not-found|invalid-argument/) })
    }
    expect(users.get(uid)).toEqual(stored)
  })

  it('creating a login ignores an email, uid, role or claims sent along', async () => {
    const owner = await kit.auth.createUser({ email: 'info@sterlitee.com', password: 'owner-password' })
    const uid = await create({ email: 'info@sterlitee.com', uid: owner.uid, role: 'admin', customClaims: { admin: true }, emailVerified: true })
    expect(uid).not.toBe(owner.uid)
    expect(users.get(owner.uid)!.customClaims).toEqual({})
    expect(users.get(uid)).toMatchObject({ email: expect.stringMatching(/@partner-login\.sterlitee\.invalid$/), customClaims: { portalPartnerId: 'c-aaa111', passwordOnly: true, mustChangePassword: true } })
    expect(users.get(uid)!.emailVerified).toBeUndefined()
    expect([...docs.keys()].filter(path => path.startsWith('allowlist/'))).toHaveLength(3)
  })

  // The staff reset does not record sessionsAfter or who did it, so open portal sessions would survive it.
  it('the staff password reset refuses a partner login', async () => {
    const uid = await ready()
    const stored = structuredClone(users.get(uid))
    await expect(call(api.adminResetPassword, 'adm@x.com', { email: stored!.email, tempPassword: 'set-by-staff-page' })).rejects.toHaveProperty('code')
    expect(users.get(uid)).toEqual(stored)
  })

  it('the staff delete does not leave a partner session working', async () => {
    const uid = await ready()
    const kept = session(uid)
    await call(api.adminDeleteUser, 'adm@x.com', { email: users.get(uid)!.email }).catch(() => undefined)
    if (!users.has(uid)) await expect(view(kept)).rejects.toMatchObject(refused('unauthenticated'))
  })

  it('needs the commission permission, which the admin can take from accounts', async () => {
    const uid = await create()
    const attempts = [
      [api.partnerLoginCreate, { ...input, username: 'second' }],
      [api.partnerLoginReset, { uid, tempPassword: PASSWORD }],
      [api.partnerLoginSetActive, { uid, active: false }],
    ] as const
    const stored = JSON.stringify([...users])
    for (const [fn, data] of attempts) await expect(call(fn, 'exe@x.com', data)).rejects.toMatchObject(refused('permission-denied'))
    kit.settings({ finance: { roles: { commission: ['admin'] } } })
    for (const [fn, data] of attempts) await expect(call(fn, ACCOUNTS, data)).rejects.toMatchObject(refused('permission-denied'))
    expect(JSON.stringify([...users])).toBe(stored)
    for (const [fn, data] of attempts) await expect(call(fn, 'adm@x.com', data)).resolves.toBeDefined()
  })
})

describe('secrets', () => {
  it('no password or token reaches a log, an error, a result or a document', async () => {
    const lines: unknown[] = []
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, level).mockImplementation((...parts) => void lines.push(...parts.map(part => (part instanceof Error ? part.message + part.stack : part))))
    vi.stubGlobal('fetch', vi.fn(async (_url: string, options: { body: string }) => {
      const { password } = JSON.parse(options.body)
      return password === NEW_PASSWORD ? { ok: true, json: async () => ({ localId: 'u1', idToken: 'secret-id-token' }) } : { ok: false, json: async () => ({ error: { message: `INVALID_LOGIN_CREDENTIALS ${password}` } }) }
    }))
    const uid = await ready()
    lines.push(await call(api.partnerLoginReset, ACCOUNTS, { uid, tempPassword: PASSWORD }))
    kit.before.push({ on: 'createUser', run: () => { throw new Error(PASSWORD) } })
    lines.push(await create({ username: 'other' }).catch(error => error.message))
    lines.push(await call(api.signInWithUsername, ACCOUNTS, { username: 'asha', password: PASSWORD }).catch(error => error.message))
    await expect(call(api.signInWithUsername, ACCOUNTS, { username: 'ASHA', password: NEW_PASSWORD })).resolves.toEqual({ token: 'token-u1' })
    const written = JSON.stringify([lines, [...docs]])
    for (const secret of [PASSWORD, NEW_PASSWORD, 'secret-id-token', 'token-u1']) expect(written).not.toContain(secret)
  })

  it('a username still being set up looks like a wrong password', async () => {
    docs.set('usernames/asha', { partnerId: 'c-aaa111' })
    await expect(call(api.signInWithUsername, ACCOUNTS, { username: 'asha', password: PASSWORD })).rejects.toMatchObject({ code: 'unauthenticated', message: 'Wrong username or password' })
    expect(seconds()).toBe(seconds(NOW))
  })
})
