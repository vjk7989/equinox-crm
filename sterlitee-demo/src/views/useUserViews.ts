import { useEffect, useState } from 'react'
import { changeUserViews, loadUserViews, type UserViews } from './userViews'

// stored is null until loaded, so nothing is offered before the views are seen.
export function useUserViews() {
  const [stored, setStored] = useState<UserViews | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let current = true
    loadUserViews().then(found => { if (current) setStored(found) }, () => { if (current) setError('Your saved views could not be loaded.') })
    return () => { current = false }
  }, [])
  // Shown at once; if the save fails, what the server holds is shown again. Resolves false on failure.
  const keep = async (change: (current: UserViews) => UserViews) => {
    setStored(current => current && change(current))
    setError('')
    try {
      setStored(await changeUserViews(change))
      return true
    } catch {
      setError('Not saved. Try again.')
      setStored(await loadUserViews().catch(() => stored))
      return false
    }
  }
  return { stored, keep, error }
}
