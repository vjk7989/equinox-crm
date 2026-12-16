import { deleteDoc, doc, setDoc } from 'firebase/firestore'
import { db } from '../firebase'

export const OWNER_EMAIL = 'info@sterlitee.com'

// Document id is the lowercased email so the security rules can look it up directly.
const entryRef = (email: string) => doc(db, 'allowlist', email.trim().toLowerCase())

export async function setAllowlistEntry(email: string, role: string): Promise<boolean> {
  try {
    await setDoc(entryRef(email), { role, email: email.trim().toLowerCase() })
    return true
  } catch {
    return false
  }
}

export async function removeAllowlistEntry(email: string): Promise<boolean> {
  try {
    await deleteDoc(entryRef(email))
    return true
  } catch {
    return false
  }
}
