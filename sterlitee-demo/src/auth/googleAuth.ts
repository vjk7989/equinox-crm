import { useCallback, useEffect, useState } from 'react'
import { getDoc, doc } from 'firebase/firestore'
import { GoogleAuthProvider, type AuthCredential, linkWithCredential, linkWithPopup, onAuthStateChanged, signInWithCustomToken, signInWithEmailAndPassword, signInWithPopup, signInWithRedirect, getRedirectResult, sendPasswordResetEmail, signOut as firebaseSignOut } from 'firebase/auth'
import type { FirebaseError } from 'firebase/app'
import { httpsCallable } from 'firebase/functions'
import { auth, db, functions, googleProvider } from '../firebase'
import { OWNER_EMAIL } from './allowlist'

export type GoogleAuth = {
  status: 'loading' | 'signedOut' | 'allowed'
  email: string
  error: string
  mustChangePassword: boolean
  providers: string[]
  passwordOnly: boolean
  /** Resolves to the message to show in the form, or '' when the login was saved. */
  setOwnLogin: (username: string, password: string) => Promise<string>
  signIn: () => Promise<void>
  signInWithLogin: (login: string, password: string) => Promise<void>
  changePassword: (newPassword: string) => Promise<boolean>
  linkGoogle: () => Promise<boolean>
  signOut: () => Promise<void>
}

// Google credential from a sign-in that hit the one-account-per-email rule; attached after the next password sign-in.
let pendingGoogle: { credential: AuthCredential; email: string } | null = null

const GOOGLE_NEEDS_PASSWORD = 'This email already has a password. Sign in with your username or email and password once to connect Google.'
const WRONG_LOGIN = 'Wrong username or password'
const TOO_MANY = 'Too many attempts. Try again later.'
const DISABLED = 'This account is disabled. Ask the administrator.'
const GOOGLE_OFF = 'Google sign-in is off for this account. Use your username and password.'

export function ownLoginError(caught: unknown): string {
  const { code, message, details } = (caught ?? {}) as { code?: string; message?: string; details?: { userMessage?: boolean } }
  if (code === 'functions/internal' && details?.userMessage && message) return message
  if (code === 'functions/failed-precondition' || code === 'functions/invalid-argument' || code === 'functions/already-exists') return message || 'Could not set your login. Try again.'
  if (code === 'functions/permission-denied') return 'Only an admin can set this login.'
  if (code === 'functions/unavailable' || code === 'auth/network-request-failed') return 'Could not reach the server. Check the connection and try again.'
  return 'Could not set your login. Try again.'
}

async function signInWithUsername(username: string, password: string) {
  const result = await httpsCallable<{ username: string; password: string }, { token: string }>(functions, 'signInWithUsername')({ username: username.toLowerCase(), password })
  return signInWithCustomToken(auth, result.data.token)
}

// One generic message for every credential failure so the form never reveals whether an account exists.
function loginError(caught: unknown): string {
  const code = (caught as { code?: string } | null)?.code ?? ''
  if (code === 'auth/too-many-requests' || code === 'functions/resource-exhausted') return TOO_MANY
  if (code === 'auth/user-disabled' || code === 'functions/permission-denied' || code === 'functions/failed-precondition') return DISABLED
  if (code === 'auth/network-request-failed' || code === 'functions/unavailable' || code === 'functions/internal') return 'Sign-in failed. Check the connection and try again.'
  return WRONG_LOGIN
}

const providerIds = (user: { providerData?: { providerId: string }[] }) => (user.providerData ?? []).map(info => info.providerId)

const readClaims = async (user: { getIdTokenResult: (force?: boolean) => Promise<{ claims: Record<string, unknown> }> }, force = false): Promise<Record<string, unknown>> => {
  try {
    return (await user.getIdTokenResult(force)).claims
  } catch {
    return {}
  }
}

const prefersRedirect = () => typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches === true

function googleFailure(caught: unknown): string {
  const code = (caught as { code?: string } | null | undefined)?.code
  if (code === 'auth/account-exists-with-different-credential') {
    const credential = GoogleAuthProvider.credentialFromError(caught as FirebaseError)
    const conflicting = (caught as { customData?: { email?: string } }).customData?.email?.toLowerCase()
    pendingGoogle = credential && conflicting ? { credential, email: conflicting } : null
    return GOOGLE_NEEDS_PASSWORD
  }
  return code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request' || code === 'auth/redirect-cancelled-by-user' ? '' : 'Google sign-in failed. Try again.'
}

const notListed = (email: string) => `${email} is not on the Sterlitee CRM invite list. Ask ${OWNER_EMAIL} to add you.`

export function useGoogleAuth(): GoogleAuth {
  const [status, setStatus] = useState<GoogleAuth['status']>('loading')
  const [email, setEmail] = useState('')
  const [error, setError] = useState('')
  const [mustChangePassword, setMustChangePassword] = useState(false)
  const [providers, setProviders] = useState<string[]>([])
  const [passwordOnly, setPasswordOnly] = useState(false)

  useEffect(() => {
    let current = true
    // A rejection is reported once, then the state resets to signed out.
    const reject = async (message: string) => {
      await firebaseSignOut(auth).catch(() => undefined)
      if (!current) return
      setEmail('')
      setMustChangePassword(false)
      setProviders([])
      setError(message)
      setStatus('signedOut')
    }
    // Completes a redirect sign-in; the user itself arrives through onAuthStateChanged and the same allowlist check.
    void getRedirectResult(auth).catch(caught => {
      const message = googleFailure(caught)
      if (current && message) setError(message)
    })
    const unsubscribe = onAuthStateChanged(auth, async user => {
      if (!user) {
        if (!current) return
        setEmail('')
        setMustChangePassword(false)
        setProviders([])
        setStatus('signedOut')
        return
      }
      const address = (user.email ?? '').toLowerCase()
      if (!user.emailVerified || !address) {
        // A partner login is never email-verified and is not staff: the portal gate takes it, so it must not be signed out here.
        if (typeof (await readClaims(user)).portalPartnerId === 'string') return
        return reject('Your Google email is not verified.')
      }
      // Before the allowlist read: the rules refuse a blocked token, which would read as a failed check.
      const claims = await readClaims(user)
      if (claims.passwordOnly === true && (claims.firebase as { sign_in_provider?: string } | undefined)?.sign_in_provider === 'google.com') return reject(GOOGLE_OFF)
      try {
        const listed = address === OWNER_EMAIL || (await getDoc(doc(db, 'allowlist', address))).exists()
        if (!listed) return reject(notListed(address))
      } catch {
        return reject('Could not check the invite list. Try again.')
      }
      if (!current) return
      setError('')
      setMustChangePassword(claims.mustChangePassword === true)
      setPasswordOnly(claims.passwordOnly === true)
      setProviders(providerIds(user))
      setEmail(address)
      setStatus('allowed')
    })
    return () => {
      current = false
      unsubscribe()
    }
  }, [])

  const signIn = useCallback(async () => {
    setError('')
    try {
      if (prefersRedirect()) await signInWithRedirect(auth, googleProvider)
      else await signInWithPopup(auth, googleProvider)
    } catch (caught) {
      const message = googleFailure(caught)
      if (message) setError(message)
    }
  }, [])

  const signInWithLogin = useCallback(async (login: string, password: string) => {
    setError('')
    const name = login.trim()
    if (!name || !password) return setError(WRONG_LOGIN)
    try {
      let signedIn
      if (name.includes('@')) signedIn = await signInWithEmailAndPassword(auth, name.toLowerCase(), password)
      else signedIn = await signInWithUsername(name, password)
      const pending = pendingGoogle
      pendingGoogle = null
      // Linking is best effort: the password sign-in already succeeded, and an already-linked provider is fine.
      // Only the account whose email conflicted may receive the Google credential.
      // A username and password account never takes the held Google credential back.
      if (pending && signedIn.user.email?.toLowerCase() === pending.email && (await readClaims(signedIn.user)).passwordOnly !== true) {
        await linkWithCredential(signedIn.user, pending.credential).catch(() => undefined)
        setProviders(providerIds(signedIn.user))
      }
    } catch (caught) {
      setError(loginError(caught))
    }
  }, [])

  const changePassword = useCallback(async (newPassword: string) => {
    setError('')
    const address = auth.currentUser?.email ?? ''
    try {
      await httpsCallable<{ newPassword: string }, unknown>(functions, 'changeOwnPassword')({ newPassword })
    } catch (caught) {
      const { code, message } = (caught ?? {}) as { code?: string; message?: string }
      setError(code === 'functions/invalid-argument' && message ? message : 'Could not change the password. Try again.')
      return false
    }
    // The server revokes every session on a password change, so sign in again with the new password.
    try {
      if (!address) throw new Error('no email')
      const signedIn = await signInWithEmailAndPassword(auth, address, newPassword)
      setMustChangePassword((await readClaims(signedIn.user, true)).mustChangePassword === true)
    } catch {
      await firebaseSignOut(auth).catch(() => undefined)
      setMustChangePassword(false)
      setError('Password changed. Sign in with your new password.')
    }
    return true
  }, [])

  const setOwnLogin = useCallback(async (username: string, password: string) => {
    setError('')
    try {
      await httpsCallable<{ username: string; newPassword: string }, unknown>(functions, 'setOwnLogin')({ username, newPassword: password })
    } catch (caught) {
      return ownLoginError(caught)
    }
    // The server revokes every session, so sign in again with the new login.
    try {
      const signedIn = await signInWithUsername(username, password)
      await readClaims(signedIn.user, true)
      setMustChangePassword(false)
      setPasswordOnly(true)
      setProviders(providerIds(signedIn.user))
    } catch {
      await firebaseSignOut(auth).catch(() => undefined)
      setError('Login saved. Sign in with your username and password.')
    }
    return ''
  }, [])

  const linkGoogle = useCallback(async () => {
    setError('')
    if (!auth.currentUser) return false
    try {
      await linkWithPopup(auth.currentUser, googleProvider)
      setProviders(providerIds(auth.currentUser))
      return true
    } catch (caught) {
      const code = (caught as { code?: string } | null)?.code
      if (code === 'auth/provider-already-linked') {
        setProviders(providerIds(auth.currentUser))
        return true
      }
      if (code !== 'auth/popup-closed-by-user' && code !== 'auth/cancelled-popup-request') setError('Could not connect Google. Try again.')
      return false
    }
  }, [])

  const signOut = useCallback(async () => {
    pendingGoogle = null
    await firebaseSignOut(auth)
  }, [])

  return { status, email, error, mustChangePassword, providers, passwordOnly, setOwnLogin, signIn, signInWithLogin, changePassword, linkGoogle, signOut }
}

export type ResetOutcome = 'sent' | 'ask-admin' | 'empty'

// Same answer whether or not the address has an account, so the form cannot be used to find out who has one.
export async function requestPasswordReset(login: string): Promise<ResetOutcome> {
  const value = login.trim()
  if (!value) return 'empty'
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return 'ask-admin'
  await sendPasswordResetEmail(auth, value).catch(() => undefined)
  return 'sent'
}
