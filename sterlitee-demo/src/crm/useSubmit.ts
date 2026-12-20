import { useRef, useState } from 'react'

export const SAVE_ERROR = "Couldn't save. Check your connection and try again."

// Firestore errors carry a code such as 'permission-denied'; show it so a rules problem is not mistaken for a bad connection.
const CODE_SHAPE = /^([a-z]+\/)?[a-z]+(-[a-z]+)*$/
export const saveErrorText = (error: unknown) => {
  const raw = typeof error === 'object' && error !== null && 'code' in error ? (error as { code: unknown }).code : ''
  if (typeof raw !== 'string' || raw.length > 40 || !CODE_SHAPE.test(raw)) return SAVE_ERROR
  return SAVE_ERROR.replace('.', ` (${raw.replace(/^[a-z]+\//, '').replace(/-/g, ' ')}).`)
}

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
    } catch (error) {
      setError(saveErrorText(error))
      return false
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }
  return { busy, error, submit }
}
