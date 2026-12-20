import { useEffect, useState } from 'react'
import { doc, getDoc } from 'firebase/firestore'
import { Eye, EyeOff } from 'lucide-react'
import { db } from '../firebase'
import { MIN_PASSWORD } from './directory'
import { requestPasswordReset } from './googleAuth'
import { Wordmark } from '../ui'

const FALLBACK_SUPPORT = { email: 'info@sterlitee.com', phone: '+91 90080 32626' }
const RESET_MESSAGES = {
  sent: 'If an account exists for that email, a password reset link has been sent.',
  'ask-admin': 'Ask your admin to reset your password.',
  empty: 'Enter your username or email first.',
}

// The sign-in page runs before anyone is signed in, so the contact comes from the public shared_public/login document.
function useSupportContact() {
  const [contact, setContact] = useState(FALLBACK_SUPPORT)
  useEffect(() => {
    let current = true
    getDoc(doc(db, 'shared_public', 'login')).then(snapshot => {
      const data = snapshot.data()
      if (current && data) setContact({ email: typeof data.supportEmail === 'string' && data.supportEmail ? data.supportEmail : FALLBACK_SUPPORT.email, phone: typeof data.supportPhone === 'string' && data.supportPhone ? data.supportPhone : FALLBACK_SUPPORT.phone })
    }).catch(() => undefined)
    return () => { current = false }
  }, [])
  return contact
}

function Footer() {
  const contact = useSupportContact()
  return (
    <p className="muted login-help" style={{ textAlign: 'center', fontSize: 12, margin: '16px 0 0' }}>
      Need help? <a href={`mailto:${contact.email}`}>{contact.email}</a> · {contact.phone}<br />© Sterlitee
    </p>
  )
}

function PasswordInput({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [shown, setShown] = useState(false)
  return (
    <span style={{ position: 'relative', display: 'block' }}>
      <input type={shown ? 'text' : 'password'} value={value} autoComplete="current-password" style={{ paddingRight: 40, width: '100%' }} onChange={e => onChange(e.target.value)} />
      <button type="button" className="ico" aria-label={shown ? 'Hide password' : 'Show password'} aria-pressed={shown} style={{ position: 'absolute', right: 4, top: '50%', transform: 'translateY(-50%)' }} onClick={() => setShown(!shown)}>{shown ? <EyeOff size={16} /> : <Eye size={16} />}</button>
    </span>
  )
}

function Hero() {
  return (
    <div className="login-hero">
      <Wordmark height={52} />
      <div className="login-project"><h2 style={{ margin: 0, color: '#fff', fontSize: 20 }}>Welcome to Sterlitee CRM</h2><small>Sign in with your company account</small></div>
    </div>
  )
}

export function Login({ error, onSignIn, onSignInWithLogin }: { error: string; onSignIn: () => void; onSignInWithLogin: (login: string, password: string) => Promise<void> }) {
  const [login, setLogin] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [resetMessage, setResetMessage] = useState('')
  const [failure, setFailure] = useState('')
  const submit = async () => {
    setBusy(true)
    setFailure('')
    try {
      await onSignInWithLogin(login, password)
    } catch {
      setFailure('Sign-in failed. Try again.')
    } finally {
      setBusy(false)
    }
  }
  const forgot = async () => setResetMessage(RESET_MESSAGES[await requestPasswordReset(login)])
  return (
    <div className="login">
      <Hero />
      <div className="login-box">
        <div className="login-brand"><h1>Sign in</h1></div>
        <form onSubmit={e => { e.preventDefault(); void submit() }}>
          <label className="in"><span>Username or email</span><input value={login} autoFocus autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} inputMode="email" enterKeyHint="next" onChange={e => setLogin(e.target.value)} /></label>
          <label className="in"><span>Password</span><PasswordInput value={password} onChange={setPassword} /></label>
          {(error || failure) && <p className="login-err" role="alert">{error || failure}</p>}
          <button className="btn pri wide" type="submit" disabled={busy}>Sign in</button>
        </form>
        <p className="login-reset"><button type="button" onClick={() => void forgot()}>Forgot password?</button></p>
        {resetMessage && <p className="muted" role="status" style={{ textAlign: 'center', margin: '8px 0 0' }}>{resetMessage}</p>}
        <p className="muted" style={{ textAlign: 'center', margin: '12px 0' }}>or</p>
        <button className="btn wide" onClick={onSignIn}>Sign in with Google</button>
        <Footer />
      </div>
    </div>
  )
}

// Admin-issued temporary passwords must be replaced before the app opens.
export function ChangePassword({ error, onChange, onSignOut }: { error: string; onChange: (password: string) => Promise<boolean>; onSignOut: () => void }) {
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [problem, setProblem] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    if (password.length < MIN_PASSWORD) return setProblem(`Password must be at least ${MIN_PASSWORD} characters.`)
    if (password !== confirm) return setProblem('Passwords do not match.')
    setProblem('')
    setBusy(true)
    await onChange(password)
    setBusy(false)
  }
  return (
    <div className="login">
      <Hero />
      <div className="login-box">
        <div className="login-brand"><h1>Set a new password</h1><p>Your temporary password must be replaced before you continue.</p></div>
        <form onSubmit={e => { e.preventDefault(); void submit() }}>
          <label className="in"><span>New password</span><input type="password" value={password} autoFocus autoComplete="new-password" onChange={e => setPassword(e.target.value)} /></label>
          <label className="in"><span>Confirm password</span><input type="password" value={confirm} autoComplete="new-password" onChange={e => setConfirm(e.target.value)} /></label>
          {(problem || error) && <p className="login-err" role="alert">{problem || error}</p>}
          <button className="btn pri wide" type="submit" disabled={busy}>Save password</button>
        </form>
        <button className="btn wide" style={{ marginTop: 8 }} onClick={onSignOut}>Sign out</button>
      </div>
    </div>
  )
}

// Signed in with Google and on the invite list, but the directory has no active role for this email.
export function NoAccess({ email, loading, onSignOut }: { email: string; loading: boolean; onSignOut: () => void }) {
  return (
    <div className="login">
      <Hero />
      <div className="login-box">
        {loading ? <div className="login-brand"><p>Loading your workspace…</p></div> : <>
          <div className="login-brand"><h1>No access</h1><p>{email} has no active role. Ask an admin to set one up.</p></div>
          <button className="btn wide" onClick={onSignOut}>Sign out</button>
        </>}
      </div>
    </div>
  )
}
