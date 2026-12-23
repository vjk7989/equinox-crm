import { useEffect, useRef, useState } from 'react'
import { ConfirmDialog } from '../ui/Dialog'
import { clearConstructionDrafts, unsentKeys } from './drafts'

// Put up by the Sign out button. Only that button removes unsent entries; the idle sign-out keeps them.
export function SignOutCheck({ email, onSignOut, onCancel }: { email: string; onSignOut: () => void; onCancel: () => void }) {
  const [count, setCount] = useState(0)
  const leaving = useRef(false)
  const leave = () => {
    if (leaving.current) return
    leaving.current = true
    void clearConstructionDrafts(email).catch(() => {}).then(onSignOut)
  }
  useEffect(() => {
    let current = true
    // A phone that cannot be read must not stop the person signing out.
    unsentKeys(email).then(keys => { if (current) { if (keys.length) setCount(keys.length); else leave() } }, () => { if (current) onSignOut() })
    return () => { current = false }
  }, [])
  if (!count) return null
  return <ConfirmDialog title="Sign out and lose unsent entries?" body={`${count} construction ${count > 1 ? 'entries have' : 'entry has'} not been sent. Signing out removes ${count > 1 ? 'them' : 'it'} from this phone.`} confirmLabel="Sign out" destructive onConfirm={leave} onCancel={onCancel} />
}
