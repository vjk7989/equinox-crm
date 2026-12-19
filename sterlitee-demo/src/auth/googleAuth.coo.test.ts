import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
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

const { useGoogleAuth } = await import('./googleAuth')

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

// B10: coarse pointer -> redirect, otherwise popup; redirect result handled once; same allowlist and error mapping.
const coarse = (matches: boolean) => vi.stubGlobal('window', { matchMedia: (query: string) => ({ matches: matches && query === '(pointer: coarse)' }) })
const settle = () => new Promise(resolve => setTimeout(resolve, 0))
type HeaderRule = { source: string; headers: Array<{ key: string; value: string }> }

describe('B10 hosting COOP header', () => {
  const config = JSON.parse(readFileSync(fileURLToPath(new URL('../../firebase.json', import.meta.url)), 'utf8')) as { hosting: { headers?: HeaderRule[]; rewrites?: unknown[] } | Array<{ headers?: HeaderRule[]; rewrites?: unknown[] }> }
  // Only the sign-in apps (SPA rewrites) need COOP; the static progress site has no sign-in.
  const sites = (Array.isArray(config.hosting) ? config.hosting : [config.hosting]).filter(site => (site.rewrites ?? []).length > 0)
  it('every hosting site sends Cross-Origin-Opener-Policy: same-origin-allow-popups on **', () => {
    for (const site of sites) {
      const all = (site.headers ?? []).filter(rule => rule.source === '**').flatMap(rule => rule.headers)
      expect(all).toContainEqual({ key: 'Cross-Origin-Opener-Policy', value: 'same-origin-allow-popups' })
    }
  })
  it('no other rule sets a conflicting COOP value', () => {
    for (const site of sites) {
      const values = (site.headers ?? []).flatMap(rule => rule.headers).filter(header => header.key.toLowerCase() === 'cross-origin-opener-policy').map(header => header.value)
      expect(new Set(values)).toEqual(new Set(['same-origin-allow-popups']))
    }
  })
})

describe('B10 redirect vs popup choice', () => {
  it('no window (SSR/worker) -> popup', async () => {
    vi.stubGlobal('window', undefined)
    mount()
    await render().signIn()
    expect(authMocks.signInWithPopup).toHaveBeenCalledTimes(1)
    expect(authMocks.signInWithRedirect).not.toHaveBeenCalled()
  })

  it('window without matchMedia -> popup', async () => {
    vi.stubGlobal('window', {})
    mount()
    await render().signIn()
    expect(authMocks.signInWithPopup).toHaveBeenCalledTimes(1)
  })

  it('matchMedia returning a truthy non-boolean -> popup (strict true check)', async () => {
    vi.stubGlobal('window', { matchMedia: () => ({ matches: 'yes' }) })
    mount()
    await render().signIn()
    expect(authMocks.signInWithPopup).toHaveBeenCalledTimes(1)
  })

  it('coarse pointer: redirect with the Google provider', async () => {
    coarse(true)
    mount()
    await render().signIn()
    expect(authMocks.signInWithRedirect).toHaveBeenCalledWith(fb.auth, { name: 'google' })
    expect(authMocks.signInWithPopup).not.toHaveBeenCalled()
  })

  it('signIn clears a previous redirect error before trying', async () => {
    authMocks.getRedirectResult.mockRejectedValueOnce({ code: 'auth/internal-error' })
    mount()
    await settle()
    expect(render().error).not.toBe('')
    coarse(true)
    authMocks.signInWithRedirect.mockResolvedValue(undefined)
    await render().signIn()
    expect(render().error).toBe('')
  })
})

describe('B10 getRedirectResult', () => {
  it('is called exactly once per mount, with auth, and not again by re-render or signIn', async () => {
    coarse(true)
    mount()
    expect(authMocks.getRedirectResult).toHaveBeenCalledTimes(1)
    expect(authMocks.getRedirectResult).toHaveBeenCalledWith(fb.auth)
    render()
    await render().signIn()
    expect(authMocks.getRedirectResult).toHaveBeenCalledTimes(1)
  })

  it('a null result (no pending redirect) sets no error and keeps loading', async () => {
    mount()
    await settle()
    expect(render()).toMatchObject({ status: 'loading', error: '' })
  })

  it('a rejection after unmount does not set state', async () => {
    let fail: (reason: unknown) => void = () => undefined
    authMocks.getRedirectResult.mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject }))
    const unmount = mount()
    unmount()
    fail({ code: 'auth/internal-error' })
    await settle()
    expect(render().error).toBe('')
  })

  it('a redirect-returned verified but unlisted user is signed out with the invite-list message', async () => {
    authMocks.getRedirectResult.mockResolvedValueOnce({ user: { email: 'stranger@x.com' } })
    mount()
    const state = await emit({ email: 'Stranger@X.com', emailVerified: true })
    expect(authMocks.signOut).toHaveBeenCalledTimes(1)
    expect(state.status).toBe('signedOut')
    expect(state.error).toContain('stranger@x.com is not on the Sterlitee CRM invite list')
  })

  it('a redirect-returned unverified user is rejected', async () => {
    mount()
    const state = await emit({ email: 'a@x.com', emailVerified: false })
    expect(state).toMatchObject({ status: 'signedOut', error: 'Your Google email is not verified.' })
  })

  it('a redirect-returned listed user is allowed', async () => {
    storeMocks.getDoc.mockResolvedValue({ exists: () => true })
    mount()
    const state = await emit({ email: 'Listed@X.com', emailVerified: true, providerData: [{ providerId: 'google.com' }], getIdTokenResult: async () => ({ claims: {} }) })
    expect(state).toMatchObject({ status: 'allowed', email: 'listed@x.com', error: '' })
  })
})

describe('B10 errors map the same for redirect and popup', () => {
  const fresh = () => { harness.values = []; harness.effects = [] }
  const popupError = async (caught: unknown) => {
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) })
    authMocks.signInWithPopup.mockRejectedValueOnce(caught)
    fresh(); mount()
    await render().signIn()
    return render().error
  }
  const redirectStartError = async (caught: unknown) => {
    authMocks.getRedirectResult.mockRejectedValueOnce(caught)
    fresh(); mount()
    await settle()
    return render().error
  }
  const redirectCallError = async (caught: unknown) => {
    coarse(true)
    authMocks.signInWithRedirect.mockRejectedValueOnce(caught)
    fresh(); mount()
    await render().signIn()
    return render().error
  }

  it.each(['auth/popup-closed-by-user', 'auth/cancelled-popup-request', 'auth/network-request-failed', 'auth/internal-error', 'auth/unauthorized-domain'])('%s', async code => {
    const popup = await popupError({ code })
    expect(await redirectStartError({ code })).toBe(popup)
    expect(await redirectCallError({ code })).toBe(popup)
  })

  it('account-exists-with-different-credential maps to the same link-with-password message', async () => {
    authMocks.GoogleAuthProvider.credentialFromError.mockReturnValue({ providerId: 'google.com' })
    const caught = { code: 'auth/account-exists-with-different-credential', customData: { email: 'Ravi@Sterlitee.com' } }
    const popup = await popupError(caught)
    expect(popup).toContain('connect Google')
    expect(await redirectStartError(caught)).toBe(popup)
    expect(await redirectCallError(caught)).toBe(popup)
  })

  it('an error with no code is mapped (not thrown) on all three paths', async () => {
    const popup = await popupError(new Error('boom'))
    expect(popup).toBe('Google sign-in failed. Try again.')
    expect(await redirectStartError(new Error('boom'))).toBe(popup)
    expect(await redirectCallError(new Error('boom'))).toBe(popup)
  })

  it('user cancelling the redirect (auth/redirect-cancelled-by-user) shows no error, like closing the popup', async () => {
    expect(await redirectStartError({ code: 'auth/redirect-cancelled-by-user' })).toBe('')
  })

  it('a null/undefined rejection is mapped, not thrown (googleFailure reads .code without a null guard)', async () => {
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) })
    authMocks.signInWithPopup.mockRejectedValueOnce(undefined)
    fresh(); mount()
    await expect(render().signIn()).resolves.toBeUndefined()
    expect(render().error).toBe('Google sign-in failed. Try again.')
  })
})
