import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Data = Record<string, unknown>
type User = { uid: string; email: string; customClaims?: Data }
type Request = { auth?: { uid: string; token: Data }; data?: unknown }

const fake = vi.hoisted(() => {
  const docs = new Map<string, Record<string, unknown>>()
  const users = new Map<string, { uid: string; email: string; customClaims?: Record<string, unknown> }>()
  const ref = (path: string) => ({
    path,
    get: async () => ({ exists: docs.has(path), data: () => docs.get(path) }),
    create: async (data: Record<string, unknown>) => { docs.set(path, data) },
    set: async (data: Record<string, unknown>) => { docs.set(path, data) },
    delete: async () => { docs.delete(path) },
  })
  const empty = { get: async () => ({ docs: [], empty: true, size: 0 }), where: () => empty, limit: () => empty, orderBy: () => empty, doc: () => ref('x/y'), add: async () => undefined }
  const db = { doc: ref, collection: () => empty }
  const auth = {
    getUserByEmail: vi.fn(async (email: string) => {
      const user = users.get(email)
      if (!user) throw Object.assign(new Error('none'), { code: 'auth/user-not-found' })
      return user
    }),
    getUser: vi.fn(async (uid: string) => [...users.values()].find(user => user.uid === uid)),
    createUser: vi.fn(async (input: { email: string }) => ({ uid: 'created', email: input.email })),
    setCustomUserClaims: vi.fn(async () => undefined),
    updateUser: vi.fn(async () => undefined),
    deleteUser: vi.fn(async () => undefined),
    revokeRefreshTokens: vi.fn(async () => undefined),
  }
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { docs, users, db, auth, HttpsError }
})

vi.mock('firebase-admin/app', () => ({ initializeApp: vi.fn() }))
vi.mock('firebase-admin/auth', () => ({ getAuth: () => fake.auth }))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => 'now' } }))
vi.mock('firebase-functions/v2', () => ({ setGlobalOptions: vi.fn() }))
vi.mock('firebase-functions/v2/https', () => ({ HttpsError: fake.HttpsError, onCall: (first: unknown, second?: unknown) => second ?? first, onRequest: (first: unknown, second?: unknown) => second ?? first }))

import * as callables from './index'
import { assertAdmin, requireActor } from './hr/auth'
import { googleBlocked } from './lib'
import { startCall } from './mcubeCall'

const OWNER = 'info@sterlitee.com'
const BOSS = 'boss@sterlitee.com'
const EXEC = 'exec@sterlitee.com'
const run = (callable: unknown, request: Request) => (callable as (request: Request) => Promise<unknown>)(request)
const as = (email: string, provider: string, claims: Data = {}): Pick<Request, 'auth'> => ({ auth: { uid: `uid-${email}`, token: { email, email_verified: true, firebase: { sign_in_provider: provider }, ...claims } } })
const blocked = (email: string) => as(email, 'google.com', { passwordOnly: true })
const outcome = (promise: Promise<unknown>): Promise<string> => promise.then(() => 'ok', error => (error as { code?: string }).code ?? 'other')
const REFUSED = ['permission-denied', 'unauthenticated']

beforeEach(() => {
  vi.clearAllMocks()
  fake.docs.clear()
  fake.users.clear()
  fake.docs.set(`allowlist/${BOSS}`, { role: 'admin' })
  fake.docs.set(`allowlist/${EXEC}`, { role: 'executive' })
  for (const email of [OWNER, BOSS, EXEC]) fake.users.set(email, { uid: `uid-${email}`, email } as User)
})

const db = fake.db as never
const GATES: Array<[string, (request: Request) => Promise<unknown>]> = [
  ['requireActor', request => requireActor(db, request as never)],
  ['requireActor with desk access', request => requireActor(db, request as never, { allowDesk: true })],
  ['assertAdmin', request => assertAdmin(db, request as never)],
  ['mergeLeads', request => run(callables.mergeLeads, { ...request, data: {} })],
  ['orphanSweepDryRun', request => run(callables.orphanSweepDryRun, request)],
  ['mcubeCall', request => startCall(db, { ...request, data: { leadId: 'L1' } } as never, 'token')],
  ['logClientError', request => run(callables.logClientError, { ...request, data: { message: 'x' } })],
  ['changeOwnPassword', request => run(callables.changeOwnPassword, { ...request, data: { newPassword: 'long-enough-password' } })],
]

describe.each(GATES)('%s (AC2)', (_name, gate) => {
  it.each([OWNER, BOSS])('refuses a blocked Google token of %s', async email => {
    expect(REFUSED).toContain(await outcome(gate(blocked(email))))
  })

  it.each([
    ['password with the claim', as(BOSS, 'password', { passwordOnly: true })],
    ['custom token with the claim', as(BOSS, 'custom', { passwordOnly: true })],
    ['Google without the claim', as(BOSS, 'google.com')],
    ['Google with the claim false', as(BOSS, 'google.com', { passwordOnly: false })],
  ])('does not refuse %s', async (_label, request) => {
    expect(REFUSED).not.toContain(await outcome(gate(request)))
  })
})

describe('googleBlocked (AC2)', () => {
  it.each([
    [undefined, false],
    [{}, false],
    [{ passwordOnly: true }, false],
    [{ passwordOnly: true, firebase: {} }, false],
    [{ passwordOnly: 'true', firebase: { sign_in_provider: 'google.com' } }, false],
    [{ passwordOnly: true, firebase: { sign_in_provider: 'google.com' } }, true],
  ])('%o is %s', (token, expected) => expect(googleBlocked(token)).toBe(expected))
})

describe('every callable has a staff gate (AC2)', () => {
  const root = fileURLToPath(new URL('.', import.meta.url))
  const files = (readdirSync(root, { recursive: true }) as string[]).filter(file => file.endsWith('.ts') && !/\.(test|testutil)\.ts$/.test(file))
  const sources = files.map(file => [file.replaceAll('\\', '/'), readFileSync(join(root, file), 'utf8')] as const).filter(([, source]) => /\bonCall\(/.test(source))
  it('finds the callables', () => expect(sources.length).toBeGreaterThan(30))
  it.each(sources)('%s', (_file, source) => {
    expect(source).toMatch(/requireActor\(|assertAdmin\(|requireFinance\(|requireDesk\(|googleBlocked\(/)
  })
})

describe('adminResetPassword and changeOwnPassword (AC3)', () => {
  const reset = (caller: Pick<Request, 'auth'>, email: string, tempPassword: unknown) => run(callables.adminResetPassword, { ...caller, data: { email, tempPassword } })
  const change = (email: string, newPassword: unknown) => run(callables.changeOwnPassword, { ...as(email, 'custom', { passwordOnly: true }), data: { newPassword } })
  const markPasswordOnly = (email: string) => { fake.users.get(email)!.customClaims = { passwordOnly: true, team: 'north', mustChangePassword: true } }

  it.each([OWNER, 'INFO@Sterlitee.com', '  info@sterlitee.com '])('another admin cannot reset the owner written as %o', async email => {
    await expect(reset(as(BOSS, 'password'), email, 'long-enough-password')).rejects.toMatchObject({ code: 'permission-denied' })
    expect(fake.auth.updateUser).not.toHaveBeenCalled()
  })

  it('the owner can reset the owner, and an admin can reset another account', async () => {
    await expect(reset(as('Info@sterlitee.com', 'custom'), OWNER, 'long-enough-password')).resolves.toEqual({ ok: true })
    await expect(reset(as(BOSS, 'custom'), EXEC, 'Temp1234')).resolves.toEqual({ ok: true })
  })

  it('another admin cannot set the owner password by creating the owner account', async () => {
    fake.users.delete(OWNER)
    await outcome(run(callables.adminCreateUser, { ...as(BOSS, 'custom'), data: { name: 'X', email: OWNER, username: 'owner-x', role: 'admin', tempPassword: 'Temp12345678' } }))
    expect(fake.auth.createUser).not.toHaveBeenCalled()
  })

  it.each([[11, false], [12, true], [128, true], [129, false]])('a username and password account with %i characters accepted: %s', async (length, accepted) => {
    markPasswordOnly(BOSS)
    const expected = accepted ? 'ok' : 'invalid-argument'
    expect(await outcome(reset(as(OWNER, 'custom'), BOSS, 'p'.repeat(length)))).toBe(expected)
    expect(await outcome(change(BOSS, 'p'.repeat(length)))).toBe(expected)
    expect(fake.auth.updateUser).toHaveBeenCalledTimes(accepted ? 2 : 0)
  })

  it.each([[7, false], [8, true]])('other accounts keep the 8 character floor: %i accepted %s', async (length, accepted) => {
    const expected = accepted ? 'ok' : 'invalid-argument'
    expect(await outcome(reset(as(BOSS, 'custom'), EXEC, 'p'.repeat(length)))).toBe(expected)
    expect(await outcome(change(EXEC, 'p'.repeat(length)))).toBe(expected)
  })

  it('both keep passwordOnly and the other claims', async () => {
    markPasswordOnly(BOSS)
    await reset(as(OWNER, 'custom'), BOSS, 'long-enough-password')
    expect(fake.auth.setCustomUserClaims).toHaveBeenLastCalledWith(`uid-${BOSS}`, { passwordOnly: true, team: 'north', mustChangePassword: true })
    await change(BOSS, 'long-enough-password')
    expect(fake.auth.setCustomUserClaims).toHaveBeenLastCalledWith(`uid-${BOSS}`, { passwordOnly: true, team: 'north', mustChangePassword: false })
  })

  it.each([undefined, null, 123456789012])('refuses password %o', async value => {
    markPasswordOnly(BOSS)
    expect(await outcome(reset(as(OWNER, 'custom'), BOSS, value))).toBe('invalid-argument')
    expect(await outcome(change(BOSS, value))).toBe('invalid-argument')
  })
})
