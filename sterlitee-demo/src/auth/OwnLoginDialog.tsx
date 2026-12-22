import { useState, type FormEvent } from 'react'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { Dialog } from '../ui/Dialog'
import { Field } from '../ui/Field'
import { USERNAME_PATTERN } from './directory'
import { PasswordInput } from './Login'

const MIN_OWN_PASSWORD = 12
const MAX_OWN_PASSWORD = 128

export function OwnLoginDialog({ title, onSave, onClose }: { title: string; onSave: (username: string, password: string) => Promise<string>; onClose: (saved: boolean) => void }) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [errors, setErrors] = useState<{ username?: string; password?: string; confirm?: string; form?: string }>({})
  const [busy, setBusy] = useState(false)
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const found = {
      username: USERNAME_PATTERN.test(username.trim()) ? undefined : 'Use 3-30 lowercase letters, digits, dots, dashes or underscores',
      password: password.length < MIN_OWN_PASSWORD ? `Password must be at least ${MIN_OWN_PASSWORD} characters` : undefined,
      confirm: password === confirm ? undefined : 'Passwords do not match',
    }
    setErrors(found)
    if (found.username || found.password || found.confirm) return
    setBusy(true)
    const problem = await onSave(username.trim(), password)
    setBusy(false)
    if (problem) setErrors({ form: problem })
    else onClose(true)
  }
  return (
    <Dialog title={title} busy={busy} onClose={() => onClose(false)}
      footer={requestClose => <><Button disabled={busy} onClick={requestClose}>Cancel</Button><Button type="submit" form="own-login" variant="primary" busy={busy}>Save login</Button></>}>
      <form id="own-login" noValidate onSubmit={event => void submit(event)}>
        <Field label="Username" required error={errors.username}><input name="username" value={username} maxLength={30} autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} onChange={e => setUsername(e.target.value.toLowerCase())} /></Field>
        <Field label="New password" required hint={`At least ${MIN_OWN_PASSWORD} characters`} error={errors.password}><PasswordInput name="new-password" value={password} maxLength={MAX_OWN_PASSWORD} autoComplete="new-password" onChange={setPassword} /></Field>
        <Field label="Confirm password" required error={errors.confirm}><PasswordInput name="confirm-password" value={confirm} maxLength={MAX_OWN_PASSWORD} autoComplete="new-password" onChange={setConfirm} /></Field>
        <p className="muted">Google sign-in will be turned off for this account. If you forget the password, use Forgot password on the sign-in page.</p>
        {errors.form && <Banner tone="bad">{errors.form}</Banner>}
      </form>
    </Dialog>
  )
}
