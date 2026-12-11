import { useState } from 'react'
import { RegalParkLogo, Wordmark } from '../ui'
import { PASSWORD, ROLES } from './roles'
import { isSharedStoreConfigured } from './sharedStore'
import { logEvent } from './activityLog'
import { findUser, roleForUser, type Directory, type User } from './directory'

export function Login({ directory, onSignIn, onReset }: { directory: Directory; onSignIn: (user: User, via: 'demo card' | 'login form') => void; onReset: () => void }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const reset = () => {
    if (isSharedStoreConfigured && !confirm('This resets roles, users, leads, deals, templates, lead statuses and deal stage rules for everyone. Timeline entries and recordings are kept. Continue?')) return
    onReset()
  }
  const created = directory.users.filter(user => !user.builtIn && user.status !== 'Deactivated')
  const submit = () => {
    const user = findUser(directory, email)
    const failed = (message: string, detail: string) => {
      logEvent('login_failed', { email: email.trim() || '(blank)', name: user?.name, detail })
      setError(message)
    }
    if (!user) return failed('No account found for this email', 'unknown email')
    if (user.status === 'Deactivated') return failed('This account has been deactivated', 'deactivated')
    if (password !== PASSWORD) return failed('Incorrect password', 'wrong password')
    setError('')
    onSignIn(user, 'login form')
  }
  return (
    <div className="login">
      <div className="login-hero">
        <Wordmark height={52} />
        <p>Sales CRM</p>
        <div className="login-project"><small>Now booking</small><RegalParkLogo height={58} /></div>
      </div>
      <div className="login-box">
        <div className="login-brand"><h1>Sign in</h1><p>Use your Sterlitee work email</p></div>
        <form onSubmit={e => { e.preventDefault(); submit() }}>
          <label className="in"><span>Email</span><input type="text" value={email} onChange={e => setEmail(e.target.value)} placeholder="you@sterlitee.in" /></label>
          <label className="in"><span>Password</span><input type="password" value={password} onChange={e => setPassword(e.target.value)} placeholder="Password" /></label>
          {error && <p className="login-err">{error}</p>}
          <button className="btn pri wide" type="submit">Sign in</button>
        </form>
      </div>
      <div className="demo">
        <h2>Demo credentials</h2>
        <p className="muted">Pick a role to sign in instantly. Password for all accounts: <b>{PASSWORD}</b></p>
        <div className="demo-grid">
          {ROLES.map(template => {
            const user = findUser(directory, template.email)
            const role = user ? roleForUser(directory, user) : template
            const disabled = !user || user.status === 'Deactivated'
            return (
              <div className="demo-card" key={template.id}>
                <div className="demo-role">{role.label}</div>
                <div className="demo-person">{template.person}</div>
                <dl><dt>Email</dt><dd>{template.email}</dd><dt>Password</dt><dd>{PASSWORD}</dd></dl>
                <p>{role.description}</p>
                <button className="btn pri wide" disabled={disabled} onClick={() => user && onSignIn(user, 'demo card')}>{!user ? 'Account removed' : disabled ? 'Account deactivated' : `Sign in as ${role.label}`}</button>
              </div>
            )
          })}
        </div>
        {created.length > 0 && <>
          <h2 className="demo-sub">Users created by admin</h2>
          <div className="demo-grid">
            {created.map(user => {
              const role = roleForUser(directory, user)
              return (
                <div className="demo-card" key={user.email}>
                  <div className="demo-role">{role.label}</div>
                  <div className="demo-person">{user.name}</div>
                  <dl><dt>Email</dt><dd>{user.email}</dd><dt>Password</dt><dd>{PASSWORD}</dd><dt>Status</dt><dd>{user.status}</dd></dl>
                  <p>{role.description}</p>
                  <button className="btn pri wide" onClick={() => onSignIn(user, 'demo card')}>Sign in as {user.name}</button>
                </div>
              )
            })}
          </div>
        </>}
        <p className="login-reset"><button type="button" onClick={reset}>Reset demo data</button></p>
      </div>
    </div>
  )
}
