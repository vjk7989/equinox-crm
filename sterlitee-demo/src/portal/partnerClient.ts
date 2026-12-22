// The channel partner and agency portal reaches its records through callables only: no Firestore reads, no listeners.
import { signInWithEmailAndPassword } from 'firebase/auth'
import { httpsCallable } from 'firebase/functions'
import { auth, functions } from '../firebase'

// The server's minimum for username accounts (MIN_OWN_PASSWORD in functions/src/lib.ts).
export const PARTNER_MIN_PASSWORD = 12

export type Registration = { id: string; customerName: string; phone: string; project: string; submittedAt: string; status: 'registered' | 'already-registered'; protectedUntil: string; stage: string }
export type PartnerVisit = { customerName: string; when: string; status: string }
export type PartnerCommission = { id: string; customerName: string; kind: string; status: string; amountPaise: number; accruedOn: string; paidOn: string; disputed: boolean }
export type AgencyContract = { id: string; title: string; from: string; to: string; amountPaise: number; terms: string; status: string }
export type AgencyTarget = { month: string; leads: number; visits: number; bookings: number }
export type AgencyClaim = { id: string; kind: string; invoiceNo: string; invoiceDate: string; amountPaise: number; description: string; status: string; reason: string; billStatus: string; paidPaise: number }
export type PartnerPortalData = {
  partner: { name: string; kind: 'cp' | 'agency' }
  // Not sent yet; the defaults apply without it.
  security?: unknown
  registrations?: Registration[]; visits?: PartnerVisit[]; commissions?: PartnerCommission[]
  contracts?: AgencyContract[]; targets?: AgencyTarget[]; claims?: AgencyClaim[]
}
export type RegisterInput = { name: string; phone: string; email: string; project: string }
export type RegisterResult = { status: 'registered' | 'already-registered'; registeredOn: string; protectedUntil?: string }
export type ClaimInput = { kind: 'invoice' | 'claim'; invoiceNo: string; invoiceDate: string; amountPaise: number; contractId: string; description: string }

export type PortalResult<TData> = { ok: true; data: TData } | { ok: false; code: string; error: string }
// These codes carry a message written for the person using the screen.
const SHOWN = ['functions/already-exists', 'functions/failed-precondition', 'functions/invalid-argument', 'functions/not-found']

async function call<TData>(name: string, data: object): Promise<PortalResult<TData>> {
  try {
    return { ok: true, data: (await httpsCallable(functions, name)(data)).data as TData }
  } catch (caught) {
    const { code = '', message } = (caught ?? {}) as { code?: string; message?: string }
    return { ok: false, code, error: SHOWN.includes(code) && message && message !== 'not-found' ? message : "Couldn't reach the server. Try again." }
  }
}

export const loadPartnerData = () => call<PartnerPortalData>('partnerPortalData', {})
export const registerCustomer = (input: RegisterInput) => call<RegisterResult>('partnerPortalRegister', input)
export const submitClaim = (input: ClaimInput) => call<{ id: string }>('partnerPortalClaim', input)

// Returns whether the login still has to change its password, or an error to show.
export async function changePartnerPassword(newPassword: string): Promise<{ ok: true; mustChange: boolean } | { ok: false; error: string; signOut: boolean }> {
  const email = auth.currentUser?.email ?? ''
  const changed = await call('changeOwnPassword', { newPassword })
  if (!changed.ok) return { ok: false, error: changed.error, signOut: changed.code === 'functions/unauthenticated' }
  // The server revokes every session on a password change, so sign in again with the new password.
  try {
    const signedIn = await signInWithEmailAndPassword(auth, email, newPassword)
    return { ok: true, mustChange: (await signedIn.user.getIdTokenResult(true)).claims.mustChangePassword === true }
  } catch {
    return { ok: false, error: 'Password changed. Sign in with your new password.', signOut: true }
  }
}

export const rupeesToPaise = (text: string): number | null => (/^\d{1,10}(\.\d{1,2})?$/.test(text.trim()) && Number(text) > 0 ? Math.round(Number(text) * 100) : null)
