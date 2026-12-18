import { useRef, useState } from 'react'

export const SAVE_ERROR = "Couldn't save. Check your connection and try again."

// One save at a time: a second call while one is in flight is ignored, and a failure leaves the form open with a message.
export function useSubmit() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const inFlight = useRef(false)
  const submit = async (action: () => void | Promise<void>): Promise<boolean> => {
    if (inFlight.current) return false
    inFlight.current = true
    setBusy(true)
    setError('')
    try {
      await action()
      return true
    } catch {
      setError(SAVE_ERROR)
      return false
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }
  return { busy, error, submit }
}
