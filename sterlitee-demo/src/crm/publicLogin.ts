import { doc, setDoc } from 'firebase/firestore'
import { db } from '../firebase'
import { withTimeout } from '../auth/sharedStore'

// The sign-in page runs before anyone is signed in, so it reads its support contact from this public document.
export async function publishSupportContact(email: string, phone: string): Promise<boolean> {
  try {
    await withTimeout(setDoc(doc(db, 'shared_public', 'login'), { supportEmail: email, supportPhone: phone }, { merge: true }))
    return true
  } catch {
    return false
  }
}
