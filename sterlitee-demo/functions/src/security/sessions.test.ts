import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeDb } from './fakeDb.testutil'
import { sessionEnd, sessionList, sessionRegister } from './sessions'

let db = fakeDb()
const revoked = vi.fn(async (_uid: string) => {})
const setClaims = vi.fn()
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => db }))
vi.mock('firebase-admin/auth', () => ({ getAuth: () => ({ revokeRefreshTokens: revoked, setCustomUserClaims: setClaims, getUserByEmail: async (email: string) => ({ uid: email.split('@')[0] }) }) }))

const signedIn = Math.floor(Date.now() / 1000) - 60
const call = (fn: unknown, who: string, data: unknown = {}, authTime = signedIn) =>
  (fn as { run: (value: object) => Promise<any> }).run({ data, auth: { uid: who, token: { email: `${who}@x.com`, email_verified: true, auth_time: authTime, firebase: { sign_in_provider: 'custom' } } } })
const owner = (fn: unknown, data: unknown) =>
  (fn as { run: (value: object) => Promise<any> }).run({ data, auth: { uid: 'info', token: { email: 'info@sterlitee.com', email_verified: true } } })
const device = { deviceId: 'device-0001', label: 'Chrome' }

beforeEach(() => {
  db = fakeDb()
  revoked.mockClear()
  db.rows.set('allowlist/asha@x.com', { role: 'executive' })
  db.rows.set('allowlist/boss@x.com', { role: 'admin' })
  db.rows.set('allowlist/desk@x.com', { role: 'gre-desk' })
})

describe('sessions', () => {
  it('registers, keeps firstSeen and lists', async () => {
    expect(await call(sessionRegister, 'asha', device)).toEqual({ ended: false })
    const first = db.rows.get('user_sessions/asha/devices/device-0001')!.firstSeen
    await call(sessionRegister, 'asha', device)
    const { sessions } = await call(sessionList, 'asha')
    expect(sessions).toMatchObject([{ deviceId: 'device-0001', label: 'Chrome', firstSeen: first, endedAt: null }])
    expect(await call(sessionRegister, 'desk', device)).toEqual({ ended: false })
  })

  it('keeps an ended device ended until a fresh sign-in, without deleting the row', async () => {
    await call(sessionRegister, 'asha', device)
    expect(await call(sessionEnd, 'asha', { deviceId: device.deviceId })).toEqual({ ended: 1 })
    expect(await call(sessionEnd, 'asha', { deviceId: device.deviceId })).toEqual({ ended: 0 })
    expect(revoked).not.toHaveBeenCalled()
    expect(await call(sessionRegister, 'asha', device)).toEqual({ ended: true })
    expect(db.rows.get('user_sessions/asha/devices/device-0001')!.endedAt).toBeTruthy()
    expect(await call(sessionRegister, 'asha', device, Math.floor(Date.now() / 1000) + 5)).toEqual({ ended: false })
  })

  it('ends all, revokes tokens and leaves custom claims alone', async () => {
    await call(sessionRegister, 'asha', device)
    await call(sessionRegister, 'asha', { deviceId: 'device-0002' })
    expect(await call(sessionEnd, 'boss', { all: true, email: 'asha@x.com' })).toEqual({ ended: 2 })
    expect(revoked).toHaveBeenCalledWith('asha')
    expect(setClaims).not.toHaveBeenCalled()
    expect(db.list('user_sessions/asha/devices').every(row => row.endedAt)).toBe(true)
  })

  it('keeps users to their own sessions, lets admin see anyone', async () => {
    await expect(call(sessionList, 'asha', { email: 'boss@x.com' })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(call(sessionEnd, 'asha', { all: true, email: 'boss@x.com' })).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(call(sessionList, 'boss', { email: 'asha@x.com' })).resolves.toEqual({ sessions: [] })
  })

  it('lets only the owner end the owner’s sessions', async () => {
    await expect(call(sessionEnd, 'boss', { all: true, email: 'info@sterlitee.com' })).rejects.toMatchObject({ code: 'permission-denied' })
    expect(revoked).not.toHaveBeenCalled()
    await expect(owner(sessionEnd, { all: true })).resolves.toEqual({ ended: 0 })
  })

  it('rejects bad input', async () => {
    await expect(call(sessionRegister, 'asha', { deviceId: 'a/b' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call(sessionEnd, 'asha', {})).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call(sessionEnd, 'asha', { all: true, deviceId: device.deviceId })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call(sessionEnd, 'asha', { deviceId: device.deviceId })).rejects.toMatchObject({ code: 'not-found' })
  })
})
