import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeDb } from './fakeDb.testutil'
import { sessionEnd, sessionList, sessionRegister } from './sessions'

let db = fakeDb()
const revoke = vi.fn(async (_uid: string) => {})
const setClaims = vi.fn()
const getUserByEmail = vi.fn(async (email: string) => ({ uid: email.split('@')[0] }))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => db }))
vi.mock('firebase-admin/auth', () => ({ getAuth: () => ({ revokeRefreshTokens: revoke, setCustomUserClaims: setClaims, getUserByEmail }) }))

const NOW = Date.parse('2026-12-22T10:00:00.500Z')
const SIGNED_IN = Math.floor(NOW / 1000) - 60
const ID = 'device-0001'
const call = (fn: unknown, email: string, data: unknown = {}, token: object = {}) =>
  (fn as { run: (value: object) => Promise<any> }).run({ data, auth: { uid: email.trim().toLowerCase().split('@')[0], token: { email, email_verified: true, auth_time: SIGNED_IN, firebase: { sign_in_provider: 'custom' }, ...token } } })
const row = (uid: string, id = ID) => db.rows.get(`user_sessions/${uid}/devices/${id}`)

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  db = fakeDb()
  vi.clearAllMocks()
  for (const [email, role] of [['asha@x.com', 'executive'], ['raj@x.com', 'manager'], ['boss@x.com', 'admin'], ['desk@x.com', 'gre-desk']]) db.rows.set(`allowlist/${email}`, { role })
})
afterEach(() => { vi.useRealTimers() })

describe('device ids', () => {
  it.each(['', 'short12', 'x'.repeat(65), '../../allowlist', 'a/b/c/d/e', 'device.0001', 'device 0001', 'device-0001\n', '__reserved__', 12345678, null, undefined])('refuses %j', async deviceId => {
    await expect(call(sessionRegister, 'asha@x.com', { deviceId })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(db.list('user_sessions')).toEqual([])
  })
  it.each(['12345678', 'x'.repeat(64)])('accepts %s', async deviceId => {
    await expect(call(sessionRegister, 'asha@x.com', { deviceId })).resolves.toEqual({ ended: false })
  })
  it('the same device id under two accounts stays separate', async () => {
    await call(sessionRegister, 'asha@x.com', { deviceId: ID })
    await call(sessionRegister, 'raj@x.com', { deviceId: ID })
    await call(sessionEnd, 'asha@x.com', { deviceId: ID })
    expect(row('raj')!.endedAt).toBeNull()
  })
  it('takes only a text label of 100 characters and no other client field', async () => {
    await call(sessionRegister, 'asha@x.com', { deviceId: ID, label: 'x'.repeat(300), firstSeen: 'forged', endedAt: 'forged', uid: 'raj' })
    expect(row('asha')).toEqual({ label: 'x'.repeat(100), firstSeen: new Date(NOW).toISOString(), lastSeen: new Date(NOW).toISOString(), endedAt: null })
    await call(sessionRegister, 'asha@x.com', { deviceId: ID, label: { a: 1 } })
    expect(row('asha')!.label).toBe('')
  })
})

describe('whose sessions', () => {
  it('treats own email in any casing as self', async () => {
    await call(sessionRegister, 'asha@x.com', { deviceId: ID })
    await expect(call(sessionEnd, 'Asha@X.com', { deviceId: ID, email: ' ASHA@x.COM ' })).resolves.toEqual({ ended: 1 })
    expect(getUserByEmail).not.toHaveBeenCalled()
  })
  it('protects the owner in any casing, for one device and for all', async () => {
    for (const data of [{ all: true }, { deviceId: ID }]) await expect(call(sessionEnd, 'boss@x.com', { ...data, email: ' INFO@Sterlitee.com ' })).rejects.toMatchObject({ code: 'permission-denied' })
    expect(revoke).not.toHaveBeenCalled()
    await expect(call(sessionList, 'boss@x.com', { email: 'info@sterlitee.com' })).resolves.toEqual({ sessions: [] })
  })
  it('admin ends another account, whose row is kept', async () => {
    await call(sessionRegister, 'asha@x.com', { deviceId: ID })
    await expect(call(sessionEnd, 'boss@x.com', { deviceId: ID, email: 'Asha@x.com' })).resolves.toEqual({ ended: 1 })
    expect(row('asha')).toMatchObject({ endedAt: new Date(NOW).toISOString() })
    expect((await call(sessionList, 'boss@x.com', { email: 'asha@x.com' })).sessions).toHaveLength(1)
  })
  it('a manager is not an admin', async () => {
    await expect(call(sessionList, 'raj@x.com', { email: 'asha@x.com' })).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it('says not-found for an unknown account', async () => {
    getUserByEmail.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'auth/user-not-found' }))
    await expect(call(sessionEnd, 'boss@x.com', { all: true, email: 'gone@x.com' })).rejects.toMatchObject({ code: 'not-found' })
  })
  it('says invalid-argument for a malformed email', async () => {
    getUserByEmail.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'auth/invalid-email' }))
    await expect(call(sessionList, 'boss@x.com', { email: 'not-an-email' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it.each([123, { a: 1 }, ['asha@x.com']])('a non-text target email %j never ends the admin’s own sessions', async email => {
    await call(sessionEnd, 'boss@x.com', { all: true, email }).catch(() => {})
    expect(revoke).not.toHaveBeenCalled()
  })

  it.each([
    ['portal buyer', 'asha@x.com', { portalCustomerId: 'c1' }],
    ['desk account through Google', 'desk@x.com', { firebase: { sign_in_provider: 'google.com' } }],
    ['Google token of a password-only account', 'boss@x.com', { passwordOnly: true, firebase: { sign_in_provider: 'google.com' } }],
    ['someone not invited', 'other@x.com', {}],
  ])('refuses %s everywhere', async (_name, email, token) => {
    for (const [fn, data] of [[sessionRegister, { deviceId: ID }], [sessionList, {}], [sessionEnd, { all: true }]] as const) await expect(call(fn, email, data, token)).rejects.toMatchObject({ code: 'permission-denied' })
    expect(revoke).not.toHaveBeenCalled()
  })
  it('a desk account with a password manages its own', async () => {
    await call(sessionRegister, 'desk@x.com', { deviceId: ID })
    await expect(call(sessionEnd, 'desk@x.com', { all: true })).resolves.toEqual({ ended: 1 })
  })
})

describe('ending and returning', () => {
  it.each([{ all: 'true' }, { all: 1 }, { all: false }, { deviceId: null }, null])('refuses %j', async data => {
    await expect(call(sessionEnd, 'asha@x.com', data)).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(revoke).not.toHaveBeenCalled()
  })

  it('ends more devices than one batch holds and keeps every row', async () => {
    for (let i = 0; i < 401; i++) db.rows.set(`user_sessions/asha/devices/device-${1000 + i}`, { label: '', endedAt: null })
    db.rows.set('user_sessions/asha/devices/device-old1', { label: '', endedAt: '2026-01-01T00:00:00.000Z' })
    await expect(call(sessionEnd, 'asha@x.com', { all: true })).resolves.toEqual({ ended: 401 })
    expect(db.list('user_sessions/asha/devices')).toHaveLength(402)
    expect(row('asha', 'device-old1')!.endedAt).toBe('2026-01-01T00:00:00.000Z')
    expect(revoke).toHaveBeenCalledWith('asha')
    expect(setClaims).not.toHaveBeenCalled()
  })

  it('a failed revoke is reported and marks nothing as ended', async () => {
    await call(sessionRegister, 'asha@x.com', { deviceId: ID })
    revoke.mockRejectedValueOnce(new Error('down'))
    await expect(call(sessionEnd, 'asha@x.com', { all: true })).rejects.toThrow('down')
    expect(row('asha')!.endedAt).toBeNull()
  })

  it('two parallel ends count once', async () => {
    await call(sessionRegister, 'asha@x.com', { deviceId: ID })
    const ends = await Promise.all([1, 2].map(() => call(sessionEnd, 'asha@x.com', { deviceId: ID })))
    expect(ends.map(item => item.ended).sort()).toEqual([0, 1])
  })

  it.each([undefined, 'junk', SIGNED_IN])('an ended device stays ended with auth_time %s', async authTime => {
    await call(sessionRegister, 'asha@x.com', { deviceId: ID })
    await call(sessionEnd, 'asha@x.com', { deviceId: ID })
    await expect(call(sessionRegister, 'asha@x.com', { deviceId: ID }, { auth_time: authTime })).resolves.toEqual({ ended: true })
  })

  it('a newer sign-in brings the device back with its first date', async () => {
    await call(sessionRegister, 'asha@x.com', { deviceId: ID })
    const { firstSeen } = row('asha')!
    await call(sessionEnd, 'asha@x.com', { deviceId: ID })
    vi.setSystemTime(NOW + 5000)
    await expect(call(sessionRegister, 'asha@x.com', { deviceId: ID }, { auth_time: Math.floor(NOW / 1000) + 5 })).resolves.toEqual({ ended: false })
    expect(row('asha')).toMatchObject({ firstSeen, endedAt: null })
  })

  // The ID token stays valid for up to an hour after a revoke, so the old sign-in can still call this.
  it('after "end all" an old sign-in cannot return under a new device id', async () => {
    await call(sessionRegister, 'asha@x.com', { deviceId: ID })
    await call(sessionEnd, 'asha@x.com', { all: true })
    await expect(call(sessionRegister, 'asha@x.com', { deviceId: 'forged-0002' })).resolves.toEqual({ ended: true })
  })

  it('lists damaged rows safely, newest first', async () => {
    db.rows.set('user_sessions/asha/devices/device-bad1', { label: null, endedAt: 5 })
    await call(sessionRegister, 'asha@x.com', { deviceId: ID })
    expect((await call(sessionList, 'asha@x.com')).sessions).toMatchObject([{ deviceId: ID }, { deviceId: 'device-bad1', label: '', lastSeen: '', endedAt: null }])
  })
})
