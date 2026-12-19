import { useEffect, useState } from 'react'
import { doc, getDoc } from 'firebase/firestore'
import { auth, db } from '../firebase'

export type DeskRole = 'loading' | 'desk' | 'staff' | 'refused' | 'error'
export const DESK_REFUSED = 'GRE desk accounts sign in with username and password.'

// Desk accounts sign in through signInWithUsername, so only a custom-token session counts; anything else for the same email is refused.
// A failed read is 'error' (never staff): the caller offers Retry (bump `attempt`) and Sign out.
export function useDeskRole(email: string, attempt = 0): DeskRole {
  const [result, setResult] = useState<{ email: string; role: DeskRole } | null>(null)
  useEffect(() => {
    let current = true
    void (async () => {
      let role: DeskRole = 'staff'
      try {
        const entry = await getDoc(doc(db, 'allowlist', email))
        if (entry.data()?.role === 'gre-desk') {
          const token = await auth.currentUser?.getIdTokenResult()
          role = token?.signInProvider === 'custom' ? 'desk' : 'refused'
        }
      } catch {
        role = 'error'
      }
      if (current) setResult({ email, role })
    })()
    return () => { current = false }
  }, [email, attempt])
  return result?.email === email ? result.role : 'loading'
}
