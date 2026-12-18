import './options'
import { getFirestore } from 'firebase-admin/firestore'
import { onDocumentCreated } from 'firebase-functions/v2/firestore'

const ACCESS_PATH = 'shared_documents/access'

type Entry = { email?: unknown; status?: unknown }
type AccessData = { users?: unknown; overrides?: unknown }

// Pure: returns the access document body with the email's Invited status flipped to Active, or null when nothing changes.
export function activateInvited(data: unknown, email: string): AccessData | null {
  const access = data as AccessData | null
  const target = String(email ?? '').trim().toLowerCase()
  const same = (value: unknown) => typeof value === 'string' && value.trim().toLowerCase() === target
  if (!access || typeof access !== 'object' || !target) return null
  let changed = false
  const users = Array.isArray(access.users)
    ? access.users.map((user: Entry) => {
        if (user && same(user.email) && user.status === 'Invited') {
          changed = true
          return { ...user, status: 'Active' }
        }
        return user
      })
    : access.users
  let overrides = access.overrides
  const overrideKey = overrides && typeof overrides === 'object' ? Object.keys(overrides).find(key => same(key) && (overrides as Record<string, Entry>)[key]?.status === 'Invited') : undefined
  if (overrideKey) {
    changed = true
    const map = overrides as Record<string, Entry>
    overrides = { ...map, [overrideKey]: { ...map[overrideKey], status: 'Active' } }
  }
  return changed ? { ...access, users, overrides } : null
}

export const accessSyncOnLogin = onDocumentCreated('activity_log/{id}', async event => {
  const entry = event.data?.data()
  if (entry?.event !== 'login' || typeof entry.email !== 'string') return
  const email = entry.email.trim().toLowerCase()
  const db = getFirestore()
  const ref = db.doc(ACCESS_PATH)
  await db.runTransaction(async tx => {
    const snapshot = await tx.get(ref)
    const stored = snapshot.data() as { doc?: unknown } | undefined
    const next = activateInvited(stored?.doc, email)
    if (next) tx.set(ref, { doc: next, updatedAt: new Date().toISOString() })
  })
})
