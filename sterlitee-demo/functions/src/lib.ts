// Pure helpers kept free of firebase imports so they can be unit-tested directly.
export const OWNER_EMAIL = 'info@sterlitee.com'
export const BUILT_IN_ROLE_IDS = ['admin', 'manager', 'executive', 'accounts', 'hr', 'gre-desk']
export const MIN_PASSWORD = 8
export const MAX_PASSWORD = 128
// __name__ ids are reserved by Firestore.
const USERNAME_PATTERN = /^(?!__.*__$)[a-z0-9._-]{3,30}$/
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export const normaliseEmail = (value: unknown): string => (typeof value === 'string' ? value.trim().toLowerCase() : '')
export const normaliseUsername = (value: unknown): string => (typeof value === 'string' ? value.trim().toLowerCase() : '')
// A stored YYYY-MM-DD as people read it, "30 Dec 2026". Read in UTC, so the day never moves.
export const dayText = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric' })
export const isOwnerEmail = (email: string): boolean => normaliseEmail(email) === OWNER_EMAIL

export const isValidUsername = (username: string): boolean => USERNAME_PATTERN.test(username)
export const isValidEmail = (email: string): boolean => email.length <= 120 && EMAIL_PATTERN.test(email)

export function passwordError(value: unknown): string {
  if (typeof value !== 'string' || value.length < MIN_PASSWORD) return `Password must be at least ${MIN_PASSWORD} characters`
  return value.length > MAX_PASSWORD ? `Password must be at most ${MAX_PASSWORD} characters` : ''
}

// The password an admin sets for their own username login is held to a higher floor than a temporary one.
export const MIN_OWN_PASSWORD = 12
export function ownPasswordError(value: unknown): string {
  if (typeof value !== 'string' || value.length < MIN_OWN_PASSWORD) return `Password must be at least ${MIN_OWN_PASSWORD} characters`
  return passwordError(value)
}

// An account that moved to username and password refuses Google tokens. firestore.rules and storage.rules repeat this.
export const googleBlocked = (token: { passwordOnly?: unknown; firebase?: { sign_in_provider?: unknown } } | undefined): boolean =>
  token?.passwordOnly === true && token.firebase?.sign_in_provider === 'google.com'

export type CreateUserInput = { name: string; email: string; username: string; role: string; tempPassword: string }

// Returns the cleaned input or a message for the admin; never used on the sign-in path.
export function parseCreateUser(data: unknown): { ok: true; value: CreateUserInput } | { ok: false; error: string } {
  const raw = (data ?? {}) as Record<string, unknown>
  const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 100) : ''
  const email = normaliseEmail(raw.email)
  const username = normaliseUsername(raw.username)
  const role = typeof raw.role === 'string' ? raw.role.trim().slice(0, 60) : ''
  if (!name) return { ok: false, error: 'Name is required' }
  if (!isValidEmail(email)) return { ok: false, error: 'Enter a valid email' }
  if (!isValidUsername(username)) return { ok: false, error: 'Username must be 3-30 characters: a-z, 0-9, dot, dash or underscore' }
  if (!role) return { ok: false, error: 'Role is required' }
  const tempPasswordError = passwordError(raw.tempPassword)
  if (tempPasswordError) return { ok: false, error: tempPasswordError }
  return { ok: true, value: { name, email, username, role, tempPassword: raw.tempPassword as string } }
}

export type SignInFailure = { code: 'unauthenticated' | 'resource-exhausted' | 'permission-denied'; message: string }
export const WRONG_LOGIN: SignInFailure = { code: 'unauthenticated', message: 'Wrong username or password' }

// Only throttling and disabled accounts get their own message; everything else must look like a wrong password.
export function mapSignInError(identityToolkitMessage: unknown): SignInFailure {
  const code = typeof identityToolkitMessage === 'string' ? identityToolkitMessage : ''
  if (code.startsWith('TOO_MANY_ATTEMPTS_TRY_LATER')) return { code: 'resource-exhausted', message: 'Too many attempts. Try again later.' }
  if (code.startsWith('USER_DISABLED')) return { code: 'permission-denied', message: 'This account is deactivated' }
  return WRONG_LOGIN
}

// Custom role ids come from the stored access document; shape is untrusted so read defensively.
export function roleIdsFromAccessDoc(stored: unknown): string[] {
  const roles = (stored as { doc?: { roles?: unknown } } | null)?.doc?.roles
  if (!Array.isArray(roles)) return []
  return roles.map(role => (role as { id?: unknown } | null)?.id).filter((id): id is string => typeof id === 'string')
}
