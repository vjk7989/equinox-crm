import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

type AuthUser = { email: string | null; emailVerified: boolean; providerData: { providerId: string }[]; getIdTokenResult: (force?: boolean) => Promise<{ claims: Record<string, unknown> }> } | null
type Cleanup = void | (() => void)

// Same hook harness as googleAuth.test.ts: no DOM renderer is installed.
const harness = vi.hoisted(() => ({ values: [] as unknown[], index: 0, effects: [] as Array<() => Cleanup>, authCallback: null as null | ((user: AuthUser) => Promise<void> | void) }))
vi.mock('react', () => ({
  useState: (initial: unknown) => {
    const slot = harness.index++
    if (!(slot in harness.values)) harness.values[slot] = initial
    return [harness.values[slot], (next: unknown) => { harness.values[slot] = next }]
  },
  useEffect: (effect: () => Cleanup) => { harness.effects.push(effect) },
  useCallback: (callback: unknown) => callback,
}))
const authMocks = vi.hoisted(() => ({
  onAuthStateChanged: vi.fn(), signInWithPopup: vi.fn(), signInWithRedirect: vi.fn(), sendPasswordResetEmail: vi.fn(), getRedirectResult: vi.fn(), signOut: vi.fn(),
  signInWithEmailAndPassword: vi.fn(), signInWithCustomToken: vi.fn(), linkWithCredential: vi.fn(), linkWithPopup: vi.fn(), GoogleAuthProvider: { credentialFromError: vi.fn() },
}))
vi.mock('firebase/auth', () => authMocks)
const getDoc = vi.hoisted(() => vi.fn())
vi.mock('firebase/firestore', () => ({ doc: vi.fn(), getDoc, setDoc: vi.fn(), deleteDoc: vi.fn() }))
const fb = vi.hoisted(() => ({ auth: { currentUser: null as unknown }, callables: {} as Record<string, ReturnType<typeof vi.fn>> }))
vi.mock('../firebase', () => ({ auth: fb.auth, db: {}, googleProvider: {}, functions: {} }))
vi.mock('firebase/functions', () => ({ httpsCallable: (_functions: unknown, name: string) => fb.callables[name] }))

const { ownLoginError, useGoogleAuth } = await import('./googleAuth')
const { USERNAME_PATTERN } = await import('./directory')

const EMAIL = 'boss@sterlitee.com'
const SECRET = 'secret-long-password'
const GOOGLE_OFF = 'Google sign-in is off for this account. Use your username and password.'
const render = () => { harness.index = 0; return useGoogleAuth() }
const user = (provider: string, claims: Record<string, unknown> = { passwordOnly: true }, email = EMAIL) => ({
  email, emailVerified: true, providerData: [{ providerId: 'password' }], getIdTokenResult: vi.fn(async () => ({ claims: { ...claims, firebase: { sign_in_provider: provider } } })),
})
const emit = async (next: AuthUser) => { await harness.authCallback!(next); return render() }

beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(harness, { values: [], effects: [], authCallback: null })
  fb.callables = { setOwnLogin: vi.fn(async () => ({ data: { ok: true } })), signInWithUsername: vi.fn(async () => ({ data: { token: 'tok' } })) }
  authMocks.onAuthStateChanged.mockImplementation((_auth: unknown, callback: typeof harness.authCallback) => { harness.authCallback = callback; return () => undefined })
  authMocks.getRedirectResult.mockResolvedValue(null)
  authMocks.linkWithCredential.mockResolvedValue(undefined)
  authMocks.signInWithCustomToken.mockResolvedValue({ user: user('custom') })
  getDoc.mockResolvedValue({ exists: () => true })
  // As Firebase does: signing out reports a null user.
  authMocks.signOut.mockImplementation(async () => { await harness.authCallback?.(null) })
  render()
  harness.effects.forEach(effect => effect())
})

describe('a blocked Google session (AC4)', () => {
  it.each([EMAIL, 'info@sterlitee.com'])('%s is signed out once and the reason stays', async email => {
    const state = await emit(user('google.com', { passwordOnly: true }, email))
    expect(state).toMatchObject({ status: 'signedOut', email: '', error: GOOGLE_OFF })
    expect(authMocks.signOut).toHaveBeenCalledTimes(1)
    expect(getDoc).not.toHaveBeenCalled()
    expect(await emit(null)).toMatchObject({ status: 'signedOut', error: GOOGLE_OFF })
    expect(authMocks.signOut).toHaveBeenCalledTimes(1)
  })

  it('still ends signed out with the reason when sign-out fails', async () => {
    authMocks.signOut.mockRejectedValue(new Error('offline'))
    expect(await emit(user('google.com'))).toMatchObject({ status: 'signedOut', error: GOOGLE_OFF })
  })

  it.each([['google.com', {}], ['google.com', { passwordOnly: false }], ['password', { passwordOnly: true }], ['custom', { passwordOnly: true }]])('%s with claims %o is allowed', async (provider, claims: { passwordOnly?: boolean }) => {
    expect(await emit(user(provider, claims))).toMatchObject({ status: 'allowed', error: '', passwordOnly: claims.passwordOnly === true })
    expect(authMocks.signOut).not.toHaveBeenCalled()
  })

  it('the flag does not carry over to the next account in the same tab', async () => {
    await emit(user('custom'))
    await emit(null)
    expect(await emit(user('google.com', {}, 'second@sterlitee.com'))).toMatchObject({ status: 'allowed', passwordOnly: false })
  })
})

describe('Google is not connected to a username and password account (AC4)', () => {
  const conflict = async (signedIn: unknown) => {
    authMocks.GoogleAuthProvider.credentialFromError.mockReturnValue({ providerId: 'google.com' })
    authMocks.signInWithPopup.mockRejectedValue({ code: 'auth/account-exists-with-different-credential', customData: { email: EMAIL } })
    await render().signIn()
    authMocks.signInWithCustomToken.mockResolvedValue({ user: signedIn })
    await render().signInWithLogin('boss', SECRET)
  }

  it('a Google attempt followed by the password login does not link Google again', async () => {
    await conflict(user('custom'))
    expect(authMocks.linkWithCredential).not.toHaveBeenCalled()
  })

  it('an ordinary account is still linked', async () => {
    await conflict(user('custom', {}))
    expect(authMocks.linkWithCredential).toHaveBeenCalledTimes(1)
  })

  it('main.tsx offers Connect Google only without the claim, and App shows the login item only to admin', () => {
    const main = readFileSync(new URL('../main.tsx', import.meta.url), 'utf8')
    const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8')
    expect(main).toMatch(/onLinkGoogle=\{auth\.passwordOnly \|\| [^}]*\? null : auth\.linkGoogle\}/)
    expect(app).toMatch(/\{onLinkGoogle && <button/)
    expect(app).toMatch(/\{role\.id === 'admin' && <button[^\n]*setOwnLogin\(true\)/)
    expect(app.match(/setOwnLogin\(true\)/g)).toHaveLength(1)
  })
})

describe('setOwnLogin in the client (AC4)', () => {
  it('signs out with a clear message when the new sign-in fails after saving', async () => {
    fb.callables.signInWithUsername.mockRejectedValue({ code: 'functions/unavailable', message: SECRET })
    await expect(render().setOwnLogin('boss', SECRET)).resolves.toBe('')
    expect(authMocks.signOut).toHaveBeenCalledTimes(1)
    expect(render()).toMatchObject({ status: 'signedOut', error: 'Login saved. Sign in with your username and password.' })
  })

  it.each([undefined, null, 'text', {}, { code: 'functions/internal', message: SECRET }, { code: 'functions/unknown', message: SECRET }, { code: 'functions/permission-denied', message: SECRET }, new Error(SECRET)])('ownLoginError(%o) is a plain message', caught => {
    const message = ownLoginError(caught)
    expect(message).toMatch(/\S/)
    expect(message).not.toContain(SECRET)
  })

  it('writes the password to no log, whether saving works or fails', async () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map(level => vi.spyOn(console, level).mockImplementation(() => undefined))
    await render().setOwnLogin('boss', SECRET)
    fb.callables.setOwnLogin.mockRejectedValue(new Error(SECRET))
    await render().setOwnLogin('boss', SECRET)
    expect(JSON.stringify(logs.map(log => log.mock.calls))).not.toContain(SECRET)
    expect(JSON.stringify(harness.values)).not.toContain(SECRET)
    logs.forEach(log => log.mockRestore())
  })

  it.each([['ab', false], ['abc', true], ['a'.repeat(30), true], ['a'.repeat(31), false], ['Boss', false], ['a b', false], ['a.b_c-9', true]])('the form accepts username %o: %s', (username, accepted) => {
    expect(USERNAME_PATTERN.test(username)).toBe(accepted)
  })
})
