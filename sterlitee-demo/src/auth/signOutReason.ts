// Why the last sign-out happened by itself, kept until the sign-in page has said so once.
export type SignOutReason = 'idle' | 'limit' | 'remote'

const KEY = 'crm.signOutReason'
const MESSAGES: Record<SignOutReason, string> = {
  idle: 'You were signed out because nothing happened for a while.',
  limit: 'You were signed out because you reached the longest session allowed. Sign in again.',
  remote: 'You were signed out from another device.',
}

export function noteSignOut(reason: SignOutReason): void {
  try { localStorage.setItem(KEY, reason) } catch { /* storage blocked: the sign-in page just says nothing */ }
}

export function signOutMessage(): string {
  try {
    const reason = localStorage.getItem(KEY)
    return reason && Object.prototype.hasOwnProperty.call(MESSAGES, reason) ? MESSAGES[reason as SignOutReason] : ''
  } catch { return '' }
}

export function clearSignOutReason(): void {
  try { localStorage.removeItem(KEY) } catch { /* as above */ }
}
