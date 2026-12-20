import { useEffect, useState } from 'react'
import { collection, onSnapshot, query, where } from 'firebase/firestore'
import { db } from '../firebase'
import { callFn, isoOf, type Row } from './booking/documentsClient'

const text = (value: unknown) => (typeof value === 'string' ? value : '')

export type HistoryEntry = { at: string; by: string; action: string; status: string; note: string }
export type ServiceRow = {
  id: string; number: string; kind: string; category: string; description: string; bookingId: string; customerId: string; ownerEmail: string; targetAt: string; status: string
  archived: boolean; underDlp: boolean; escalatedAt: string; history: HistoryEntry[]
}

export function parseService(id: string, data: Row): ServiceRow {
  const history = (Array.isArray(data.history) ? data.history : []).map((raw: Row): HistoryEntry => ({ at: isoOf(raw?.at), by: text(raw?.by), action: text(raw?.action), status: text(raw?.status), note: text(raw?.note) }))
  return {
    id, number: text(data.number), kind: text(data.kind), category: text(data.category), description: text(data.description), bookingId: text(data.bookingId), customerId: text(data.customerId),
    ownerEmail: text(data.ownerEmail), targetAt: isoOf(data.targetAt), status: text(data.status), archived: data.archived === true, underDlp: data.underDlp === true, escalatedAt: isoOf(data.escalatedAt), history,
  }
}

export type SlaState = 'on-time' | 'due-soon' | 'overdue' | 'closed' | 'none'
export const SLA_LABEL: Record<SlaState, string> = { 'on-time': 'On time', 'due-soon': 'Due soon', overdue: 'Overdue', closed: 'Closed', none: 'No SLA' }
const DUE_SOON_MS = 6 * 3_600_000

// "Due soon" is the last six hours before targetAt; a closed request is never late.
export function slaState(targetAt: string, closed: boolean, now: number = Date.now()): SlaState {
  if (closed) return 'closed'
  const target = Date.parse(targetAt)
  if (!Number.isFinite(target)) return 'none'
  return target < now ? 'overdue' : target - now <= DUE_SOON_MS ? 'due-soon' : 'on-time'
}

// Overdue first, then the soonest target.
const RANK: Record<SlaState, number> = { overdue: 0, 'due-soon': 1, 'on-time': 2, none: 3, closed: 4 }
export const slaRank = (state: SlaState) => RANK[state]

export const bySla = (a: ServiceRow, b: ServiceRow) => (Date.parse(a.targetAt) || Infinity) - (Date.parse(b.targetAt) || Infinity)

// Staff who see only their own records are limited to requests they own, as the Firestore rule requires.
export function useServiceRequests(email: string, ownOnly: boolean): { rows: ServiceRow[]; loading: boolean; failed: boolean } {
  const key = `${ownOnly}|${email}`
  const [state, setState] = useState<{ key: string; rows: ServiceRow[]; failed: boolean }>({ key: '', rows: [], failed: false })
  useEffect(() => {
    const source = collection(db, 'crm_service_requests')
    return onSnapshot(ownOnly ? query(source, where('ownerEmail', '==', email.trim().toLowerCase())) : source,
      snapshot => setState({ key, rows: snapshot.docs.map(row => parseService(row.id, row.data())), failed: false }),
      () => setState({ key, rows: [], failed: true }))
  }, [email, ownOnly, key])
  return { rows: state.key === key ? state.rows : [], loading: state.key !== key, failed: state.key === key && state.failed }
}

export const serviceUpdate = (input: { id: string; status?: string; note?: string; ownerEmail?: string }) => callFn<{ id: string; status: string; ownerEmail: string }>('serviceUpdate', input)

// ---- Design changes --------------------------------------------------------------------------------------------

export type DesignRow = { id: string; bookingId: string; request: string; status: string; quotePaise: number | null; requestedBy: string; requestedAt: string; quoteDocumentId: string; history: HistoryEntry[] }

export function parseDesignChange(id: string, data: Row): DesignRow {
  const history = (Array.isArray(data.history) ? data.history : []).map((raw: Row): HistoryEntry => ({ at: isoOf(raw?.at), by: text(raw?.by), action: text(raw?.action), status: text(raw?.status), note: text(raw?.note) }))
  return {
    id, bookingId: text(data.bookingId), request: text(data.request), status: text(data.status), quotePaise: Number.isFinite(data.quotePaise) ? data.quotePaise : null,
    requestedBy: text(data.requestedBy), requestedAt: isoOf(data.requestedAt), quoteDocumentId: text(data.quoteDocumentId), history,
  }
}

export const DESIGN_STATUS_LABEL: Record<string, string> = { requested: 'Requested', quoted: 'Quoted', 'buyer-approved': 'Approved', rejected: 'Rejected', demanded: 'Approved, payment due' }

// The quote is typed in whole rupees; the server takes a positive whole number.
const MAX_QUOTE_RUPEES = 1e12
export function quoteError(raw: string): string {
  const value = Number(raw)
  if (!raw.trim() || !Number.isFinite(value) || value <= 0) return 'Enter the quote in rupees'
  if (!Number.isInteger(value)) return 'Enter a whole rupee amount'
  return value > MAX_QUOTE_RUPEES ? 'Quote can be at most ₹1,00,000 crore' : ''
}

export const designChangeRequest = (bookingId: string, request: string) => callFn('designChangeRequest', { bookingId, request })
export const designChangeQuote = (id: string, quoteRupees: number) => callFn<{ id: string; quotePaise: number; url: string }>('designChangeQuote', { id, quoteRupees })
export const designChangeRespond = (id: string, decision: 'approve' | 'reject', note: string) => callFn('designChangeRespond', { id, decision, ...(note.trim() ? { note: note.trim() } : {}) })
