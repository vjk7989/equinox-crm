import { beforeEach, describe, expect, it, vi } from 'vitest'

type AuthUser = { email: string | null; emailVerified: boolean; providerData?: { providerId: string }[]; getIdTokenResult?: (force?: boolean) => Promise<{ claims: Record<string, unknown> }> } | null
type Cleanup = void | (() => void)

// Minimal hook harness: no DOM renderer is installed, so react is replaced with a state table.
const harness = vi.hoisted(() => ({
  values: [] as unknown[],
  index: 0,
  effects: [] as Array<() => Cleanup>,
  authCallback: null as null | ((user: AuthUser) => Promise<void> | void),
  unsubscribe: vi.fn(),
}))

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
  onAuthStateChanged: vi.fn(),
  signInWithPopup: vi.fn(),
  signInWithRedirect: vi.fn(),
  sendPasswordResetEmail: vi.fn(),
  getRedirectResult: vi.fn(),
  signOut: vi.fn(),
  signInWithEmailAndPassword: vi.fn(),
  signInWithCustomToken: vi.fn(),
  linkWithCredential: vi.fn(),
  linkWithPopup: vi.fn(),
  GoogleAuthProvider: { credentialFromError: vi.fn() },
}))
vi.mock('firebase/auth', () => authMocks)

const storeMocks = vi.hoisted(() => ({
  doc: vi.fn((_db: unknown, collection: string, id: string) => ({ path: `${collection}/${id}` })),
  getDoc: vi.fn(),
  setDoc: vi.fn(),
  deleteDoc: vi.fn(),
}))
vi.mock('firebase/firestore', () => storeMocks)

const fb = vi.hoisted(() => ({
  auth: { name: 'auth', currentUser: null as AuthUser },
  callables: {} as Record<string, ReturnType<typeof vi.fn>>,
}))
vi.mock('../firebase', () => ({ auth: fb.auth, db: { name: 'db' }, googleProvider: { name: 'google' }, functions: { name: 'functions' } }))
const httpsCallable = vi.hoisted(() => vi.fn((_functions: unknown, name: string) => fb.callables[name] ?? (fb.callables[name] = vi.fn())))
vi.mock('firebase/functions', () => ({ httpsCallable }))

const { ownLoginError, requestPasswordReset, useGoogleAuth } = await import('./googleAuth')
const { OWNER_EMAIL, removeAllowlistEntry, setAllowlistEntry } = await import('./allowlist')

const render = () => {
  harness.index = 0
  return useGoogleAuth()
}

const mount = () => {
  render()
  const cleanups = harness.effects.map(effect => effect())
  harness.effects = []
  return () => cleanups.forEach(cleanup => cleanup && cleanup())
}

const emit = async (user: AuthUser) => {
  if (!harness.authCallback) throw new Error('onAuthStateChanged not subscribed')
  await harness.authCallback(user)
  return render()
}

beforeEach(() => {
  vi.clearAllMocks()
  harness.values = []
  harness.effects = []
  harness.authCallback = null
  fb.auth.currentUser = null
  fb.callables = {}
  authMocks.onAuthStateChanged.mockImplementation((_auth: unknown, callback: typeof harness.authCallback) => {
    harness.authCallback = callback
    return harness.unsubscribe
  })
  authMocks.signOut.mockResolvedValue(undefined)
  authMocks.getRedirectResult.mockResolvedValue(null)
  vi.unstubAllGlobals()
  storeMocks.getDoc.mockResolvedValue({ exists: () => false })
  storeMocks.setDoc.mockResolvedValue(undefined)
  storeMocks.deleteDoc.mockResolvedValue(undefined)
})

describe('useGoogleAuth (A4)', () => {
  it('starts loading until Firebase reports a user', () => {
    mount()
    expect(render().status).toBe('loading')
  })

  it('signs a null user out without calling signOut', async () => {
    mount()
    const state = await emit(null)
    expect(state.status).toBe('signedOut')
    expect(state.email).toBe('')
    expect(authMocks.signOut).not.toHaveBeenCalled()
  })

  it('allows the owner without reading the allowlist', async () => {
    mount()
    const state = await emit({ email: OWNER_EMAIL, emailVerified: true })
    expect(state).toMatchObject({ status: 'allowed', email: 'info@sterlitee.com', error: '' })
    expect(storeMocks.getDoc).not.toHaveBeenCalled()
    expect(authMocks.signOut).not.toHaveBeenCalled()
  })

  it('allows a mixed-case owner email and reports it lower-cased', async () => {
    mount()
    const state = await emit({ email: 'Info@Sterlitee.COM', emailVerified: true })
    expect(state).toMatchObject({ status: 'allowed', email: 'info@sterlitee.com' })
    expect(storeMocks.getDoc).not.toHaveBeenCalled()
  })

  it('allows a listed email, looking up the lower-cased doc id', async () => {
    storeMocks.getDoc.mockResolvedValue({ exists: () => true })
    mount()
    const state = await emit({ email: 'Alice.Agent@Example.com', emailVerified: true })
    expect(storeMocks.doc).toHaveBeenCalledWith({ name: 'db' }, 'allowlist', 'alice.agent@example.com')
    expect(state).toMatchObject({ status: 'allowed', email: 'alice.agent@example.com', error: '' })
  })

  it('signs out an unlisted email with the exact invite-list message', async () => {
    mount()
    const state = await emit({ email: 'Bob@Example.com', emailVerified: true })
    expect(authMocks.signOut).toHaveBeenCalledTimes(1)
    expect(state.status).toBe('signedOut')
    expect(state.email).toBe('')
    expect(state.error).toBe('bob@example.com is not on the Sterlitee CRM invite list. Ask info@sterlitee.com to add you.')
  })

  it('signs out an unverified email, even the owner, without reading the allowlist', async () => {
    mount()
    const state = await emit({ email: OWNER_EMAIL, emailVerified: false })
    expect(authMocks.signOut).toHaveBeenCalledTimes(1)
    expect(state).toMatchObject({ status: 'signedOut', email: '', error: 'Your Google email is not verified.' })
    expect(storeMocks.getDoc).not.toHaveBeenCalled()
  })

  it('signs out a verified user with no email', async () => {
    mount()
    const state = await emit({ email: null, emailVerified: true })
    expect(authMocks.signOut).toHaveBeenCalledTimes(1)
    expect(state.status).toBe('signedOut')
    expect(state.error).toBeTruthy()
  })

  it('signs out with an error when the allowlist lookup throws', async () => {
    storeMocks.getDoc.mockRejectedValue(new Error('permission-denied'))
    mount()
    const state = await emit({ email: 'carol@example.com', emailVerified: true })
    expect(authMocks.signOut).toHaveBeenCalledTimes(1)
    expect(state).toMatchObject({ status: 'signedOut', email: '', error: 'Could not check the invite list. Try again.' })
  })

  it('still reports the rejection when signOut itself fails', async () => {
    authMocks.signOut.mockRejectedValue(new Error('network'))
    mount()
    const state = await emit({ email: 'dave@example.com', emailVerified: true })
    expect(state.status).toBe('signedOut')
    expect(state.error).toContain('dave@example.com is not on the Sterlitee CRM invite list')
  })

  it('clears a previous rejection error once an allowed user signs in', async () => {
    mount()
    await emit({ email: 'bob@example.com', emailVerified: true })
    const state = await emit({ email: OWNER_EMAIL, emailVerified: true })
    expect(state).toMatchObject({ status: 'allowed', error: '' })
  })

  it('unsubscribes on unmount and ignores a lookup that finishes afterwards', async () => {
    let finish: (value: { exists: () => boolean }) => void = () => undefined
    storeMocks.getDoc.mockReturnValue(new Promise(resolve => { finish = resolve }))
    const unmount = mount()
    const pending = harness.authCallback?.({ email: 'erin@example.com', emailVerified: true })
    unmount()
    expect(harness.unsubscribe).toHaveBeenCalledTimes(1)
    finish({ exists: () => true })
    await pending
    expect(render().status).toBe('loading')
  })

  it('signIn ignores a closed popup but reports other failures', async () => {
    mount()
    authMocks.signInWithPopup.mockRejectedValueOnce({ code: 'auth/popup-closed-by-user' })
    await render().signIn()
    expect(render().error).toBe('')
    authMocks.signInWithPopup.mockRejectedValueOnce({ code: 'auth/cancelled-popup-request' })
    await render().signIn()
    expect(render().error).toBe('')
    authMocks.signInWithPopup.mockRejectedValueOnce({ code: 'auth/network-request-failed' })
    await render().signIn()
    expect(render().error).toBe('Google sign-in failed. Try again.')
  })
})

describe('allowlist entries (A4)', () => {
  it('setAllowlistEntry writes {role,email} to the lower-cased trimmed id and returns true', async () => {
    await expect(setAllowlistEntry('  Alice@Example.COM ', 'admin')).resolves.toBe(true)
    expect(storeMocks.doc).toHaveBeenCalledWith({ name: 'db' }, 'allowlist', 'alice@example.com')
    expect(storeMocks.setDoc).toHaveBeenCalledWith({ path: 'allowlist/alice@example.com' }, { role: 'admin', email: 'alice@example.com' })
  })

  it('setAllowlistEntry returns false when the write is rejected', async () => {
    storeMocks.setDoc.mockRejectedValue(new Error('permission-denied'))
    await expect(setAllowlistEntry('alice@example.com', 'executive')).resolves.toBe(false)
  })

  it('removeAllowlistEntry deletes the lower-cased id and returns true', async () => {
    await expect(removeAllowlistEntry('Bob@Example.com')).resolves.toBe(true)
    expect(storeMocks.deleteDoc).toHaveBeenCalledWith({ path: 'allowlist/bob@example.com' })
  })

  it('removeAllowlistEntry returns false when the delete is rejected', async () => {
    storeMocks.deleteDoc.mockRejectedValue(new Error('permission-denied'))
    await expect(removeAllowlistEntry('bob@example.com')).resolves.toBe(false)
  })

  it('OWNER_EMAIL is the lower-case owner address', () => {
    expect(OWNER_EMAIL).toBe('info@sterlitee.com')
  })
})

const passwordUser = (email: string, providers: string[] = ['password'], claims: Record<string, unknown> = {}) => ({
  email,
  emailVerified: true,
  providerData: providers.map(providerId => ({ providerId })),
  getIdTokenResult: vi.fn(async () => ({ claims })),
})
const signedInAs = (user: ReturnType<typeof passwordUser>) => ({ user })
const UNIFORM = 'Wrong username or password'

describe('signInWithLogin (ADR-006)', () => {
  it('routes a login with @ to email/password sign-in, lower-cased and trimmed', async () => {
    authMocks.signInWithEmailAndPassword.mockResolvedValue(signedInAs(passwordUser('ravi@sterlitee.com')))
    mount()
    await render().signInWithLogin('  Ravi@Sterlitee.COM ', 'Secret123')
    expect(authMocks.signInWithEmailAndPassword).toHaveBeenCalledWith(fb.auth, 'ravi@sterlitee.com', 'Secret123')
    expect(httpsCallable).not.toHaveBeenCalled()
    expect(render().error).toBe('')
  })

  it('routes a username to the signInWithUsername callable, then signs in with the custom token', async () => {
    fb.callables.signInWithUsername = vi.fn().mockResolvedValue({ data: { token: 'tok-1' } })
    authMocks.signInWithCustomToken.mockResolvedValue(signedInAs(passwordUser('ravi@sterlitee.com')))
    mount()
    await render().signInWithLogin(' Ravi.K ', 'Secret123')
    expect(httpsCallable).toHaveBeenCalledWith({ name: 'functions' }, 'signInWithUsername')
    expect(fb.callables.signInWithUsername).toHaveBeenCalledWith({ username: 'ravi.k', password: 'Secret123' })
    expect(authMocks.signInWithCustomToken).toHaveBeenCalledWith(fb.auth, 'tok-1')
    expect(authMocks.signInWithEmailAndPassword).not.toHaveBeenCalled()
  })

  it.each([['', 'Secret123'], ['   ', 'Secret123'], ['ravi', '']])('rejects empty login %j / password %j without calling Firebase', async (login, password) => {
    mount()
    await render().signInWithLogin(login, password)
    expect(render().error).toBe(UNIFORM)
    expect(authMocks.signInWithEmailAndPassword).not.toHaveBeenCalled()
    expect(httpsCallable).not.toHaveBeenCalled()
  })

  it.each(['auth/invalid-credential', 'auth/wrong-password', 'auth/user-not-found', 'auth/invalid-email', 'auth/something-new'])('email path %s shows the uniform credential message', async code => {
    authMocks.signInWithEmailAndPassword.mockRejectedValue({ code })
    mount()
    await render().signInWithLogin('a@x.com', 'Secret123')
    expect(render().error).toBe(UNIFORM)
  })

  it('username path functions/unauthenticated shows the same uniform message', async () => {
    fb.callables.signInWithUsername = vi.fn().mockRejectedValue({ code: 'functions/unauthenticated', message: 'Wrong username or password' })
    mount()
    await render().signInWithLogin('nobody', 'Secret123')
    expect(render().error).toBe(UNIFORM)
  })

  it.each([
    ['auth/too-many-requests', 'Too many attempts. Try again later.'],
    ['functions/resource-exhausted', 'Too many attempts. Try again later.'],
    ['auth/user-disabled', 'This account is disabled. Ask the administrator.'],
    ['functions/permission-denied', 'This account is disabled. Ask the administrator.'],
    ['auth/network-request-failed', 'Sign-in failed. Check the connection and try again.'],
    ['functions/unavailable', 'Sign-in failed. Check the connection and try again.'],
  ])('maps %s', async (code, message) => {
    authMocks.signInWithEmailAndPassword.mockRejectedValue({ code })
    fb.callables.signInWithUsername = vi.fn().mockRejectedValue({ code })
    mount()
    await render().signInWithLogin(code.startsWith('auth/') ? 'a@x.com' : 'ravi', 'Secret123')
    expect(render().error).toBe(message)
  })
})

describe('mustChangePassword / changePassword (ADR-006)', () => {
  it('reads mustChangePassword from the token claims', async () => {
    mount()
    const state = await emit(passwordUser(OWNER_EMAIL, ['password'], { mustChangePassword: true }))
    expect(state).toMatchObject({ status: 'allowed', mustChangePassword: true, providers: ['password'] })
  })

  it('treats a missing claim or an unreadable token as false', async () => {
    mount()
    expect((await emit(passwordUser(OWNER_EMAIL))).mustChangePassword).toBe(false)
    const broken = passwordUser(OWNER_EMAIL)
    broken.getIdTokenResult.mockRejectedValue(new Error('offline'))
    expect((await emit(broken)).mustChangePassword).toBe(false)
  })

  // The server revokes sessions on a password change, so the hook signs in again with the new password.
  it('changePassword calls changeOwnPassword, re-signs in with the new password and clears the flag', async () => {
    const user = passwordUser('Ravi@Sterlitee.com', ['password'], { mustChangePassword: true })
    const fresh = passwordUser('ravi@sterlitee.com', ['password'], { mustChangePassword: false })
    mount()
    fb.auth.currentUser = user
    fb.callables.changeOwnPassword = vi.fn().mockResolvedValue({ data: { ok: true } })
    authMocks.signInWithEmailAndPassword.mockResolvedValue(signedInAs(fresh))
    await expect(render().changePassword('NewSecret1')).resolves.toBe(true)
    expect(fb.callables.changeOwnPassword).toHaveBeenCalledWith({ newPassword: 'NewSecret1' })
    expect(authMocks.signInWithEmailAndPassword).toHaveBeenCalledWith(fb.auth, 'Ravi@Sterlitee.com', 'NewSecret1')
    expect(fresh.getIdTokenResult).toHaveBeenLastCalledWith(true)
    expect(authMocks.signOut).not.toHaveBeenCalled()
    expect(render()).toMatchObject({ mustChangePassword: false, error: '' })
  })

  it('changePassword signs out with a notice when the re-sign-in fails', async () => {
    fb.auth.currentUser = passwordUser('ravi@sterlitee.com', ['password'], { mustChangePassword: true })
    mount()
    fb.callables.changeOwnPassword = vi.fn().mockResolvedValue({ data: { ok: true } })
    authMocks.signInWithEmailAndPassword.mockRejectedValue({ code: 'auth/network-request-failed' })
    await expect(render().changePassword('NewSecret1')).resolves.toBe(true)
    expect(authMocks.signOut).toHaveBeenCalledTimes(1)
    expect(render()).toMatchObject({ mustChangePassword: false, error: 'Password changed. Sign in with your new password.' })
  })

  it('changePassword without a current email signs out with the notice instead of re-signing in', async () => {
    mount()
    fb.callables.changeOwnPassword = vi.fn().mockResolvedValue({ data: { ok: true } })
    await expect(render().changePassword('NewSecret1')).resolves.toBe(true)
    expect(authMocks.signInWithEmailAndPassword).not.toHaveBeenCalled()
    expect(authMocks.signOut).toHaveBeenCalledTimes(1)
    expect(render().error).toBe('Password changed. Sign in with your new password.')
  })

  it('a failed changeOwnPassword does not try to re-sign in', async () => {
    fb.auth.currentUser = passwordUser('ravi@sterlitee.com')
    mount()
    fb.callables.changeOwnPassword = vi.fn().mockRejectedValue({ code: 'functions/unauthenticated' })
    await expect(render().changePassword('NewSecret1')).resolves.toBe(false)
    expect(authMocks.signInWithEmailAndPassword).not.toHaveBeenCalled()
  })

  it('changePassword shows the length message on invalid-argument and a generic one otherwise', async () => {
    mount()
    fb.callables.changeOwnPassword = vi.fn().mockRejectedValueOnce({ code: 'functions/invalid-argument', message: 'Password must be at least 12 characters' }).mockRejectedValueOnce({ code: 'functions/internal' })
    await expect(render().changePassword('short')).resolves.toBe(false)
    expect(render().error).toBe('Password must be at least 12 characters')
    await expect(render().changePassword('LongEnough1')).resolves.toBe(false)
    expect(render().error).toBe('Could not change the password. Try again.')
  })
})

describe('Google redirect sign-in on touch devices (#10)', () => {
  const coarse = (matches: boolean) => vi.stubGlobal('window', { matchMedia: (query: string) => ({ matches: matches && query === '(pointer: coarse)' }) })

  it('uses a redirect when the pointer is coarse and a popup otherwise', async () => {
    mount()
    coarse(true)
    await render().signIn()
    expect(authMocks.signInWithRedirect).toHaveBeenCalledTimes(1)
    expect(authMocks.signInWithPopup).not.toHaveBeenCalled()
    coarse(false)
    await render().signIn()
    expect(authMocks.signInWithPopup).toHaveBeenCalledTimes(1)
  })

  it('reports a failed redirect result on start', async () => {
    authMocks.getRedirectResult.mockRejectedValueOnce({ code: 'auth/network-request-failed' })
    mount()
    await vi.waitFor(() => expect(render().error).toBe('Google sign-in failed. Try again.'))
  })

  it('a redirect-returned user still goes through the allowlist check', async () => {
    mount()
    const state = await emit({ email: 'stranger@x.com', emailVerified: true })
    expect(state.status).toBe('signedOut')
    expect(state.error).toContain('not on the Sterlitee CRM invite list')
  })
})

describe('Google + password on one email (ADR-006)', () => {
  const conflict = (email: string) => ({ code: 'auth/account-exists-with-different-credential', customData: { email } })

  it('stores the pending Google credential and links it after the next password sign-in', async () => {
    const credential = { providerId: 'google.com' }
    authMocks.signInWithPopup.mockRejectedValue(conflict('ravi@sterlitee.com'))
    authMocks.GoogleAuthProvider.credentialFromError.mockReturnValue(credential)
    const user = passwordUser('ravi@sterlitee.com', ['password', 'google.com'])
    authMocks.signInWithEmailAndPassword.mockResolvedValue(signedInAs(user))
    authMocks.linkWithCredential.mockResolvedValue(undefined)
    mount()
    await render().signIn()
    expect(render().error).toContain('Sign in with your username or email and password once to connect Google')
    await render().signInWithLogin('ravi@sterlitee.com', 'Secret123')
    expect(authMocks.linkWithCredential).toHaveBeenCalledWith(user, credential)
    expect(render().providers).toEqual(['password', 'google.com'])
    await render().signInWithLogin('ravi@sterlitee.com', 'Secret123')
    expect(authMocks.linkWithCredential).toHaveBeenCalledTimes(1)
  })

  it('a failed link does not fail the password sign-in', async () => {
    authMocks.signInWithPopup.mockRejectedValue(conflict('ravi@sterlitee.com'))
    authMocks.GoogleAuthProvider.credentialFromError.mockReturnValue({ providerId: 'google.com' })
    authMocks.signInWithEmailAndPassword.mockResolvedValue(signedInAs(passwordUser('ravi@sterlitee.com')))
    authMocks.linkWithCredential.mockRejectedValue({ code: 'auth/provider-already-linked' })
    mount()
    await render().signIn()
    await render().signInWithLogin('ravi@sterlitee.com', 'Secret123')
    expect(render().error).toBe('')
  })

  // The pending credential belongs to the Google email that hit the conflict; attaching it to another
  // account would let that Google identity sign in as someone else.
  it('does not link the pending Google credential to a different account', async () => {
    authMocks.signInWithPopup.mockRejectedValue(conflict('ravi@sterlitee.com'))
    authMocks.GoogleAuthProvider.credentialFromError.mockReturnValue({ providerId: 'google.com' })
    authMocks.signInWithEmailAndPassword.mockResolvedValue(signedInAs(passwordUser('meera@sterlitee.com')))
    authMocks.linkWithCredential.mockResolvedValue(undefined)
    mount()
    await render().signIn()
    await render().signInWithLogin('meera@sterlitee.com', 'Secret123')
    expect(authMocks.linkWithCredential).not.toHaveBeenCalled()
  })
})

describe('linkGoogle (ADR-006)', () => {
  it('returns false without a signed-in user', async () => {
    mount()
    await expect(render().linkGoogle()).resolves.toBe(false)
    expect(authMocks.linkWithPopup).not.toHaveBeenCalled()
  })

  it('links and refreshes providers', async () => {
    const user = passwordUser('ravi@sterlitee.com', ['password', 'google.com'])
    fb.auth.currentUser = user
    authMocks.linkWithPopup.mockResolvedValue(undefined)
    mount()
    await expect(render().linkGoogle()).resolves.toBe(true)
    expect(authMocks.linkWithPopup).toHaveBeenCalledWith(user, { name: 'google' })
    expect(render().providers).toEqual(['password', 'google.com'])
  })

  it('treats provider-already-linked as success', async () => {
    fb.auth.currentUser = passwordUser('ravi@sterlitee.com', ['password', 'google.com'])
    authMocks.linkWithPopup.mockRejectedValue({ code: 'auth/provider-already-linked' })
    mount()
    await expect(render().linkGoogle()).resolves.toBe(true)
    expect(render().error).toBe('')
  })

  it.each(['auth/popup-closed-by-user', 'auth/cancelled-popup-request'])('%s returns false with no error', async code => {
    fb.auth.currentUser = passwordUser('ravi@sterlitee.com')
    authMocks.linkWithPopup.mockRejectedValue({ code })
    mount()
    await expect(render().linkGoogle()).resolves.toBe(false)
    expect(render().error).toBe('')
  })

  it('other failures return false with an error', async () => {
    fb.auth.currentUser = passwordUser('ravi@sterlitee.com')
    authMocks.linkWithPopup.mockRejectedValue({ code: 'auth/credential-already-in-use' })
    mount()
    await expect(render().linkGoogle()).resolves.toBe(false)
    expect(render().error).toBe('Could not connect Google. Try again.')
  })
})

describe('requestPasswordReset (#38-40)', () => {
  it('sends a reset email for an email address and gives the same answer when sending fails', async () => {
    authMocks.sendPasswordResetEmail.mockResolvedValueOnce(undefined)
    expect(await requestPasswordReset(' Ravi@Sterlitee.com ')).toBe('sent')
    expect(authMocks.sendPasswordResetEmail).toHaveBeenCalledWith(fb.auth, 'Ravi@Sterlitee.com')
    authMocks.sendPasswordResetEmail.mockRejectedValueOnce({ code: 'auth/user-not-found' })
    expect(await requestPasswordReset('nobody@x.com')).toBe('sent')
  })

  it('a username is told to ask the admin and nothing is sent', async () => {
    authMocks.sendPasswordResetEmail.mockClear()
    expect(await requestPasswordReset('ravi.k')).toBe('ask-admin')
    expect(authMocks.sendPasswordResetEmail).not.toHaveBeenCalled()
  })

  it('an empty field asks for input', async () => {
    expect(await requestPasswordReset('   ')).toBe('empty')
  })
})

describe('username and password accounts', () => {
  const user = (provider: string) => ({ email: OWNER_EMAIL, emailVerified: true, providerData: [], getIdTokenResult: vi.fn(async () => ({ claims: { passwordOnly: true, firebase: { sign_in_provider: provider } } })) })

  it('signs a blocked Google sign-in out with the reason', async () => {
    mount()
    const state = await emit(user('google.com'))
    expect(authMocks.signOut).toHaveBeenCalled()
    expect(state).toMatchObject({ status: 'signedOut', error: 'Google sign-in is off for this account. Use your username and password.' })
  })

  it('allows the same account signed in with a custom token', async () => {
    mount()
    expect(await emit(user('custom'))).toMatchObject({ status: 'allowed', passwordOnly: true })
  })

  it('setOwnLogin calls the callable and signs in again with the new username', async () => {
    fb.callables.setOwnLogin = vi.fn().mockResolvedValue({ data: { ok: true } })
    fb.callables.signInWithUsername = vi.fn().mockResolvedValue({ data: { token: 'tok-2' } })
    authMocks.signInWithCustomToken.mockResolvedValue({ user: user('custom') })
    await expect(render().setOwnLogin('boss', 'a-long-password')).resolves.toBe('')
    expect(fb.callables.setOwnLogin).toHaveBeenCalledWith({ username: 'boss', newPassword: 'a-long-password' })
    expect(authMocks.signInWithCustomToken).toHaveBeenCalledWith(fb.auth, 'tok-2')
    expect(render().passwordOnly).toBe(true)
  })

  it('setOwnLogin returns the message and does not sign in again when the server refuses', async () => {
    fb.callables.setOwnLogin = vi.fn().mockRejectedValue({ code: 'functions/failed-precondition', message: 'Sign in again, then set your login' })
    await expect(render().setOwnLogin('boss', 'a-long-password')).resolves.toBe('Sign in again, then set your login')
    expect(authMocks.signInWithCustomToken).not.toHaveBeenCalled()
  })

  it.each([
    [{ code: 'functions/already-exists', message: 'That username is taken' }, 'That username is taken'],
    [{ code: 'functions/permission-denied', message: 'Admins only' }, 'Only an admin can set this login.'],
    [{ code: 'functions/unavailable' }, 'Could not reach the server. Check the connection and try again.'],
    [{ code: 'functions/internal', message: 'internal' }, 'Could not set your login. Try again.'],
  ])('maps %o', (caught, message) => {
    expect(ownLoginError(caught)).toBe(message)
  })
})
