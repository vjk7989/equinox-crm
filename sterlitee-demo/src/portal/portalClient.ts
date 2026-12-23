import { useCallback, useEffect, useState } from 'react'
import { isSignInWithEmailLink, onAuthStateChanged, sendSignInLinkToEmail, signInWithEmailAndPassword, signInWithEmailLink, signOut as firebaseSignOut, type User } from 'firebase/auth'
import { collection, doc, getDoc, getDocs, query, where } from 'firebase/firestore'
import { httpsCallable } from 'firebase/functions'
import { DEFAULT_LISTS } from '../../functions/src/crm/listsLib'
import { app, auth, db, functions } from '../firebase'

type Row = Record<string, any> & { id: string }
export type PortalData = { bookings: Row[]; receipts: Row[]; demands: Row[]; documents: Row[]; services: Row[]; designChanges: Row[]; balances?: Record<string, number>; demandsLeft?: Record<string, number> }
export type PortalAuth =
  | { status: 'loading' }
  | { status: 'signedOut' }
  | { status: 'notPortal'; email: string }
  | { status: 'signedIn'; email: string; customerId: string }

const EMAIL_KEY = 'portalSignInEmail'

export const isPortalHash = (hash: string) => /^#\/portal(\/|$)/.test(hash)

// A failed token lookup fails closed: the portal (sign-in) is shown, never the staff app.
// The claim is set by the portalInvite function; staff tokens never carry it.
export async function portalClaim(user: User | null): Promise<string> {
  if (!user) return ''
  const claim = (await user.getIdTokenResult()).claims.portalCustomerId
  return typeof claim === 'string' ? claim : ''
}

// 'partner': a channel partner or agency login (portalPartnerId claim); true: a buyer.
async function portalKind(user: User | null): Promise<boolean | 'partner'> {
  if (user && typeof (await user.getIdTokenResult()).claims.portalPartnerId === 'string') return 'partner'
  return !!(await portalClaim(user))
}

export function usePortalClaim(): boolean | 'partner' | null {
  const [portal, setPortal] = useState<boolean | 'partner' | null>(null)
  useEffect(() => {
    let asked = 0
    let answered = 0
    return onAuthStateChanged(auth, user => {
      const turn = ++asked
      // An answer for an account before the one already answered is out of date.
      const answer = (kind: boolean | 'partner') => { if (turn > answered) { answered = turn; setPortal(kind) } }
      void portalKind(user).then(answer, () => answer(true))
    })
  }, [])
  return portal
}

export function usePortalAuth() {
  const [state, setState] = useState<PortalAuth>({ status: 'loading' })
  const [error, setError] = useState('')
  const [linkSent, setLinkSent] = useState(false)
  const linkPending = isSignInWithEmailLink(auth, window.location.href)
  useEffect(() => {
    let latest: User | null = null
    return onAuthStateChanged(auth, user => {
      latest = user
      if (!user) return setState({ status: 'signedOut' })
      const email = user.email ?? ''
      const answer = (next: PortalAuth) => { if (latest === user) setState(next) }
      void portalClaim(user).then(customerId => answer(customerId ? { status: 'signedIn', email, customerId } : { status: 'notPortal', email }), () => answer({ status: 'signedOut' }))
    })
  }, [])

  const attempt = async (work: () => Promise<unknown>) => {
    setError('')
    try { await work(); return true } catch { setError('Could not sign in. Check your details and try again.'); return false }
  }
  const signIn = (email: string, password: string) => attempt(() => signInWithEmailAndPassword(auth, email.trim(), password))
  const sendLink = async (email: string) => {
    const ok = await attempt(() => sendSignInLinkToEmail(auth, email.trim(), { url: `${window.location.origin}${window.location.pathname}#/portal`, handleCodeInApp: true }))
    if (ok) { window.localStorage.setItem(EMAIL_KEY, email.trim()); setLinkSent(true) }
  }
  const finishLink = (email: string) => attempt(async () => { await signInWithEmailLink(auth, email.trim(), window.location.href); window.localStorage.removeItem(EMAIL_KEY) })
  const signOut = () => firebaseSignOut(auth)
  return { state, error, linkSent, linkPending, storedEmail: window.localStorage.getItem(EMAIL_KEY) ?? '', signIn, sendLink, finishLink, signOut }
}

const rowsOf = async (name: string, ...filters: ReturnType<typeof where>[]): Promise<Row[]> =>
  (await getDocs(query(collection(db, name), ...filters))).docs.map(snapshot => ({ ...snapshot.data(), id: snapshot.id }) as Row).filter(row => row.archived !== true)

// Every query carries the customerId filter (and documents the visible/active filters) so the security rules can prove it.
export async function loadPortalData(customerId: string): Promise<PortalData> {
  const own = where('customerId', '==', customerId)
  const [bookings, receipts, demands, documents, services, designChanges, dues] = await Promise.all([
    rowsOf('crm_bookings', own), rowsOf('crm_receipts', own), rowsOf('crm_demands', own),
    rowsOf('crm_documents', own, where('portalVisible', '==', true), where('archived', '==', false)),
    rowsOf('crm_service_requests', own), rowsOf('crm_design_changes', own),
    // Worked out by the server. Without it the tile shows a dash; the rest of the portal still loads.
    call('portalBalances', {}).then(data => data as Pick<PortalData, 'balances' | 'demandsLeft'>, () => undefined),
  ])
  return { bookings, receipts, demands, documents, services, designChanges, balances: dues?.balances, demandsLeft: dues?.demandsLeft }
}

export type ScheduleSummary = { agreedPaise: number; receivedPaise: number; balancePaise: number; nextDue: { dueOn: string; amountPaise: number } | null }
// Opening-balance receipts count as money received but are never listed or sent to the buyer.
export function scheduleSummary(data: PortalData, bookingId: string): ScheduleSummary {
  const agreedPaise = Number(data.bookings.find(booking => booking.id === bookingId)?.agreedValuePaise) || 0
  const receivedPaise = data.receipts.filter(receipt => receipt.bookingId === bookingId && receipt.status === 'active').reduce((sum, receipt) => sum + (Number(receipt.amountPaise) || 0), 0)
  const open = data.demands.filter(demand => demand.bookingId === bookingId && demand.status === 'open' && demand.dueOn).sort((a, b) => String(a.dueOn).localeCompare(String(b.dueOn)))
  // What is left of a demand, not what it first asked for. A paid one stays 'open' until the daily run, so it is passed over.
  const left = (demand: Row) => data.demandsLeft?.[String(demand.id)] ?? Math.min(Number(demand.amountPaise) || 0, data.balances?.[bookingId] ?? Infinity)
  const next = open.map(demand => ({ dueOn: String(demand.dueOn), amountPaise: left(demand) })).find(demand => demand.amountPaise > 0)
  return { agreedPaise, receivedPaise, balancePaise: Math.max(0, agreedPaise - receivedPaise), nextDue: next ?? null }
}

// Money held as an advance: received, but not yet set against an instalment, so the balance does not allow for it.
export const advanceHeldPaise = (data: PortalData, bookingId: string): number => data.receipts
  .filter(receipt => receipt.bookingId === bookingId && receipt.status === 'active' && !receipt.reversalOf)
  .reduce((sum, receipt) => sum + (Number(receipt.advanceLeftPaise ?? receipt.advancePaise) || 0), 0)

export const visibleReceipts = (data: PortalData) => data.receipts.filter(receipt => receipt.opening !== true)

export const documentUrl = (row: Row) =>
  `https://firebasestorage.googleapis.com/v0/b/${app.options.storageBucket}/o/${encodeURIComponent(String(row.pdfPath))}?alt=media&token=${encodeURIComponent(String(row.pdfToken))}`

const call = async (name: string, data: Record<string, unknown>) => (await httpsCallable(functions, name)(data)).data
export async function raiseServiceRequest(bookingId: string, category: string, description: string) {
  if (!description.trim()) throw new Error('Describe the problem')
  if (!(await loadServiceCategories()).some(item => item.value === category)) throw new Error('Choose a valid category')
  return call('serviceCreate', { bookingId, category, description })
}
export const respondToQuote = (id: string, decision: 'approve' | 'reject') => call('designChangeRespond', { id, decision })

export type ServiceCategory = { value: string; label: string }
// Admin-edited categories are published to portal_config/public; the defaults apply only while that document is missing.
export async function loadServiceCategories(): Promise<ServiceCategory[]> {
  const fallback = DEFAULT_LISTS.serviceCategories.map(item => ({ value: item.id, label: item.label }))
  try {
    const snapshot = await getDoc(doc(db, 'portal_config', 'public'))
    if (!snapshot.exists()) return fallback
    const list = snapshot.data().serviceCategories
    return Array.isArray(list) ? list.filter(item => item && typeof item.id === 'string').map(item => ({ value: item.id, label: String(item.label ?? item.id) })) : fallback
  } catch {
    return fallback
  }
}
