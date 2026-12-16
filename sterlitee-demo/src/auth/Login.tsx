import { useState } from 'react'
import { MIN_PASSWORD } from './directory'
import { RegalParkLogo, Wordmark } from '../ui'

function Hero() {
  return (
    <div className="login-hero">
      <Wordmark height={52} />
      <p>Sales CRM</p>
      <div className="login-project"><small>Now booking</small><RegalParkLogo height={58} /></div>
    </div>
  )
}

export function Login({ error, onSignIn, onSignInWithLogin }: { error: string; onSignIn: () => void; onSignInWithLogin: (login: string, password: string) => Promise<void> }) {
  const [login, setLogin] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    setBusy(true)
    await onSignInWithLogin(login, password)
    setBusy(false)
  }
  return (
    <div className="login">
      <Hero />
      <div className="login-box">
        <div className="login-brand"><h1>Sign in</h1><p>Use your Sterlitee CRM account</p></div>
        <form onSubmit={e => { e.preventDefault(); void submit() }}>
          <label className="in"><span>Username or email</span><input value={login} autoFocus autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} inputMode="email" enterKeyHint="next" onChange={e => setLogin(e.target.value)} /></label>
          <label className="in"><span>Password</span><input type="password" value={password} autoComplete="current-password" onChange={e => setPassword(e.target.value)} /></label>
          {error && <p className="login-err">{error}</p>}
          <button className="btn pri wide" type="submit" disabled={busy}>Sign in</button>
        </form>
        <p className="muted" style={{ textAlign: 'center', margin: '12px 0' }}>or</p>
        <button className="btn wide" onClick={onSignIn}>Sign in with Google</button>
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
          {(problem || error) && <p className="login-err">{problem || error}</p>}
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
