import { useEffect, useState } from 'react'
import { deviceId, endSession, listSessions, type DeviceSession } from './session'
import { fmtDT } from '../data/util'
import { Button } from '../ui/Button'
import { LoadError } from '../ui/LoadError'
import { SkeletonRows } from '../ui/Skeleton'

const failureText = (error: unknown) => {
  const { code, message } = error as { code?: string; message?: string }
  // An undeployed function also answers not-found, so the server's own text decides.
  if (code === 'functions/not-found' && message === 'No account for that email') return 'This person has not signed in yet, so there are no devices to show.'
  return String(code).endsWith('permission-denied') ? String(message) : "Couldn't reach the server. Try again."
}

// people: the other accounts an admin may look at; leave empty for everyone else.
export function SessionsPanel({ people = [] }: { people?: { email: string; name: string }[] }) {
  const [email, setEmail] = useState('')
  const [rows, setRows] = useState<DeviceSession[] | null>(null)
  const [error, setError] = useState<{ message: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let current = true
    setRows(null)
    setError(null)
    listSessions(email || undefined).then(found => { if (current) setRows(found) }, failure => { if (current) setError({ message: failureText(failure) }) })
    return () => { current = false }
  }, [email, attempt])
  const end = async (target: { deviceId?: string; all?: true }) => {
    setBusy(true)
    try {
      await endSession(email ? { ...target, email } : target)
      setAttempt(count => count + 1)
    } catch (failure) {
      setError({ message: failureText(failure) })
    } finally {
      setBusy(false)
    }
  }
  const open = (rows ?? []).filter(row => !row.endedAt)
  return (
    <>
      {people.length > 0 && <label className="in"><span>Devices of</span><select value={email} onChange={event => setEmail(event.target.value)}><option value="">Me</option>{people.map(person => <option key={person.email} value={person.email}>{person.name}</option>)}</select></label>}
      {error && <LoadError message={error.message} onRetry={() => setAttempt(attempt + 1)} />}
      {!rows && !error && <SkeletonRows rows={3} />}
      {rows && !open.length && <p className="muted">No signed-in devices.</p>}
      {open.map(row => <div className="fr" key={row.deviceId}><div><b>{row.label || 'Device'}</b>{!email && row.deviceId === deviceId() && ' (this device)'}<br /><small className="muted">Last seen {fmtDT(row.lastSeen)}</small></div><Button size="sm" disabled={busy} onClick={() => void end({ deviceId: row.deviceId })}>Sign out</Button></div>)}
      {open.length > 1 && <Button busy={busy} onClick={() => void end({ all: true })}>Sign out all devices</Button>}
    </>
  )
}
