import { useEffect, useState } from 'react'
import { collection, doc, onSnapshot, query, where, type Query } from 'firebase/firestore'
import { httpsCallable } from 'firebase/functions'
import { db, functions } from '../../firebase'
import type { Role } from '../../auth/roles'
import type { RoleKey } from '../../../functions/src/crm/bookingSettingsLib'
import type { CrmSettings } from '../crmSettings'

export type BookingStatus = 'provisional' | 'confirmed' | 'cancelled'
type Row = Record<string, unknown>

export type BookingRow = {
  id: string
  number: string
  dealId: string
  unitId: string
  customerId: string
  bookedOn: string
  agreedValuePaise: number
  status: BookingStatus
  kycComplete: boolean
  execEmail: string
  entityId: string
  projectId: string
  archived: boolean
  // The whole stored document, for panels that need fields not listed above (ats, atb, loan, registration, handover).
  data: Row
}

export type CustomerRow = { id: string; applicants: Row[]; kyc: Record<string, Record<string, Row>>; data: Row }

// Props every booking-file tab panel receives.
export type BookingPanelProps = { booking: BookingRow; customer: CustomerRow | null; settings: CrmSettings; role: Role }

const text = (value: unknown) => (typeof value === 'string' ? value : '')

export function parseBooking(id: string, data: Row): BookingRow {
  const status = data.status === 'confirmed' || data.status === 'cancelled' ? data.status : 'provisional'
  return {
    id, number: text(data.number), dealId: text(data.dealId), unitId: text(data.unitId), customerId: text(data.customerId), bookedOn: text(data.bookedOn),
    agreedValuePaise: typeof data.agreedValuePaise === 'number' && Number.isFinite(data.agreedValuePaise) ? data.agreedValuePaise : 0,
    status, kycComplete: data.kycComplete !== false, execEmail: text(data.execEmail), entityId: text(data.entityId), projectId: text(data.projectId), archived: data.archived === true, data,
  }
}

export function parseCustomer(id: string, data: Row): CustomerRow {
  return {
    id, applicants: Array.isArray(data.applicants) ? data.applicants.filter((item): item is Row => !!item && typeof item === 'object') : [],
    kyc: data.kyc && typeof data.kyc === 'object' ? (data.kyc as CustomerRow['kyc']) : {}, data,
  }
}

// Staff read all bookings; an executive may only read their own, so that query carries the execEmail filter the rules check.
export function bookingsQuery(email: string, ownOnly: boolean): Query {
  const bookings = collection(db, 'crm_bookings')
  return ownOnly ? query(bookings, where('execEmail', '==', email.trim().toLowerCase())) : query(bookings)
}

export function useBookings(email: string, ownOnly: boolean): { rows: BookingRow[]; loading: boolean; failed: boolean; retry: () => void } {
  const who = `${email.trim().toLowerCase()}|${ownOnly}`
  const [snap, setSnap] = useState<{ who: string; rows: BookingRow[] } | null>(null)
  const [failedFor, setFailedFor] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    setFailedFor('')
    return onSnapshot(bookingsQuery(email, ownOnly), snapshot => setSnap({ who, rows: snapshot.docs.map(row => parseBooking(row.id, row.data())) }), () => setFailedFor(who))
  }, [email, ownOnly, who, attempt])
  const loaded = snap?.who === who
  return { rows: loaded ? snap.rows : [], loading: !loaded && failedFor !== who, failed: failedFor === who, retry: () => setAttempt(count => count + 1) }
}

export function useCustomer(customerId: string): CustomerRow | null {
  const [state, setState] = useState<CustomerRow | null>(null)
  useEffect(() => {
    if (!customerId) return undefined
    return onSnapshot(doc(db, 'crm_customers', customerId), snapshot => setState(snapshot.exists() ? parseCustomer(snapshot.id, snapshot.data()) : null), () => setState(null))
  }, [customerId])
  return state?.id === customerId ? state : null
}

export type BookingCall<TData = Row> = { ok: true; data: TData } | { ok: false; error: string }

// One place for the server's refusal wording: its own failed-precondition / invalid-argument / not-found messages are shown as written.
export async function callBooking<TData = Row>(name: string, data: Row): Promise<BookingCall<TData>> {
  try {
    const response = await httpsCallable(functions, name)(data)
    return { ok: true, data: (response.data ?? {}) as TData }
  } catch (caught) {
    const { code, message } = (caught && typeof caught === 'object' ? caught : {}) as { code?: unknown; message?: unknown }
    if (code === 'functions/permission-denied') return { ok: false, error: 'Not permitted' }
    const own = typeof code === 'string' && ['functions/failed-precondition', 'functions/invalid-argument', 'functions/not-found'].includes(code) && typeof message === 'string' && message.trim()
    return { ok: false, error: own ? (message as string) : 'Request failed. Try again.' }
  }
}

export type ApplicantInput = { applicantId?: string; name: string; phone: string; email: string; pan: string; address: string; buyerType: string }
export type MissingKycItem = { applicant: number; name: string; docId: string; label: string }
export type ConfirmResult = { ok: true; kycComplete: boolean; missing: MissingKycItem[]; warning: string }

export const updateApplicants = (bookingId: string, applicants: ApplicantInput[]) => callBooking('bookingUpdateApplicants', { bookingId, applicants })
export const verifyKyc = (bookingId: string, applicant: number, docId: string) => callBooking('bookingSetKyc', { bookingId, action: 'verify', applicant, docId })
export const waiveKyc = (bookingId: string, applicant: number, docId: string, reason: string) => callBooking('bookingSetKyc', { bookingId, action: 'waive', applicant, docId, reason })
export const requestKycUpload = (bookingId: string, applicant: number, docId: string, file: { name: string; type: string; size: number }) =>
  callBooking<{ url: string; path: string; contentType: string }>('bookingSetKyc', { bookingId, action: 'upload', applicant, docId, ...file })
export const confirmBooking = (bookingId: string) => callBooking<ConfirmResult>('bookingConfirm', { bookingId })
export const setAgreementStep = (bookingId: string, track: 'ats' | 'atb', status: string) => callBooking('bookingAgreementStep', { bookingId, track, status })
export const archiveBooking = (bookingId: string, reason: string) => callBooking('bookingArchive', { bookingId, reason })

// The role lists are admin-editable; admin always passes, as on the server.
export const mayDo = (role: Role, settings: CrmSettings, key: RoleKey): boolean => role.id === 'admin' || settings.bookings.roles[key].includes(role.id)
