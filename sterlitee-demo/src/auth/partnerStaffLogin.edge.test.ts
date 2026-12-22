import { createElement as h } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from './miniRender.testutil'

const api = vi.hoisted(() => ({ listener: null as null | ((user: unknown) => unknown), signOut: vi.fn(), call: vi.fn(), custom: vi.fn(), popup: vi.fn(), listed: vi.fn() }))
vi.mock('react', async original => (await import('./miniRender.testutil')).miniHooks(await original<typeof import('react')>()))
vi.mock('../firebase', () => ({ auth: {}, db: {}, functions: {}, googleProvider: {} }))
vi.mock('firebase/auth', () => ({
  onAuthStateChanged: (_: unknown, listener: (user: unknown) => unknown) => { api.listener = listener; return () => {} },
  signOut: api.signOut, getRedirectResult: async () => null, signInWithCustomToken: api.custom, signInWithPopup: api.popup,
  signInWithRedirect: vi.fn(), signInWithEmailAndPassword: vi.fn(), linkWithCredential: vi.fn(), linkWithPopup: vi.fn(), sendPasswordResetEmail: vi.fn(), GoogleAuthProvider: { credentialFromError: () => null },
}))
vi.mock('firebase/firestore', () => ({ doc: (...path: unknown[]) => path, getDoc: api.listed }))
vi.mock('firebase/functions', () => ({ httpsCallable: (_: unknown, name: string) => (data: unknown) => api.call(name, data) }))
vi.mock('./activityLog', () => ({ logEvent: vi.fn(), logAudit: vi.fn() }))

import { useGoogleAuth, type GoogleAuth } from './googleAuth'
import { clearSignOutReason, noteSignOut, signOutMessage } from './signOutReason'

let hook: GoogleAuth
const start = async (user: unknown) => { const view = mount(() => h(function Probe() { hook = useGoogleAuth(); return null })); await api.listener!(user); await view.settle(); return view }
const account = (emailVerified: boolean, claims: object) => ({ email: 'someone@example.invalid', emailVerified, providerData: [], getIdTokenResult: async () => ({ claims }) })

beforeEach(() => {
  for (const mock of [api.signOut, api.call, api.custom, api.popup]) mock.mockReset().mockResolvedValue(undefined)
  api.listed.mockReset().mockResolvedValue({ exists: () => true })
})

describe('the staff sign-in hook and partner logins', () => {
  it('a partner login is never let into the staff app and never signed out by it', async () => {
    await start(account(false, { portalPartnerId: 'p1' }))
    expect(hook.status).not.toBe('allowed')
    expect(api.signOut).not.toHaveBeenCalled()
    expect(api.listed).not.toHaveBeenCalled()
  })
  it('an unverified account that is not a partner is still refused', async () => {
    for (const claims of [{}, { portalPartnerId: 5 }]) {
      await start(account(false, claims))
      expect(hook.status).toBe('signedOut')
    }
    expect(api.signOut).toHaveBeenCalledTimes(2)
  })
  it('staff on the invite list still get in with Google, and others do not', async () => {
    await start(account(true, { firebase: { sign_in_provider: 'google.com' } }))
    expect(hook.status).toBe('allowed')
    await hook.signIn()
    expect(api.popup).toHaveBeenCalledTimes(1)
    api.listed.mockResolvedValue({ exists: () => false })
    await start(account(true, { firebase: { sign_in_provider: 'google.com' } }))
    expect(hook.status).toBe('signedOut')
  })
  it('a username signs in through the server, and a refused one opens no session', async () => {
    api.call.mockRejectedValue({ code: 'functions/permission-denied', message: 'x' })
    const view = await start(null)
    await hook.signInWithLogin(' First.Agency ', 'a long password')
    await view.settle()
    expect(api.call.mock.calls[0]).toEqual(['signInWithUsername', expect.objectContaining({ username: 'first.agency' })])
    expect(api.custom).not.toHaveBeenCalled()
    expect(hook.error).not.toBe('')
    expect(hook.status).toBe('signedOut')
  })
})

describe('why the person was signed out', () => {
  it('is kept until cleared, ignores junk, and survives blocked storage', () => {
    const store = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value) }, removeItem: (key: string) => { store.delete(key) } })
    noteSignOut('idle')
    expect(signOutMessage()).toContain('nothing happened')
    clearSignOutReason()
    expect(signOutMessage()).toBe('')
    for (const junk of ['toString', '__proto__', '']) { store.set('crm.signOutReason', junk); expect(signOutMessage()).toBe('') }
    vi.stubGlobal('localStorage', undefined)
    expect(() => { noteSignOut('limit'); clearSignOutReason() }).not.toThrow()
    expect(signOutMessage()).toBe('')
    vi.unstubAllGlobals()
  })
})
