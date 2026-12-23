import { useEffect, useState } from 'react'
import { collection, onSnapshot, query, where, type Query } from 'firebase/firestore'
import { httpsCallable } from 'firebase/functions'
import { db, functions } from '../firebase'
// Registers the procurement approval types, so they are listed and shown in rupees.
import '../../functions/src/procurement/procLib'
import type { Approval, ApprovalLogEntry, ApprovalStepState, ApprovalType, Approver } from '../../functions/src/crm/approvalsLib'

export type ApprovalPayload = { ownerParty: string; ownerSharePct?: number }
export type ApprovalRow = Approval & { id: string; payload?: ApprovalPayload }

// Names for the three built-in approval kinds; the kinds themselves are fixed by the server.
export const APPROVAL_LABELS: Record<ApprovalType, string> = { requisition: 'Purchase requisition', 'purchase-order': 'Purchase order', 'bill-release': 'Release held bill', 'vendor-kyc': 'Vendor KYC', discount: 'Discount', 'restriction-lift': 'Lift villa restriction', 'owner-transfer': 'Change villa owner', 'mkt-reallocation': 'Marketing budget move', 'meta-budget': 'Meta budget / spend', 'receipt-cancel': 'Cancel receipt', 'vendor-payment': 'Vendor payment', refund: 'Customer refund', 'commission-payout': 'Commission payout', 'over-budget': 'Over budget', partner: 'New partner', attribution: 'Customer partner change', 'task-close': 'Close task', 'workflow-step': 'Workflow step', 'privacy-erase': 'Erase personal details' }
export const approvalLabel = (type: string) => (Object.prototype.hasOwnProperty.call(APPROVAL_LABELS, type) ? APPROVAL_LABELS[type as ApprovalType] : type)

const text = (value: unknown) => (typeof value === 'string' ? value : '')
const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [])

function parseApprover(raw: unknown): Approver {
  const row = (raw ?? {}) as Record<string, unknown>
  return row.kind === 'person' ? { kind: 'person', email: text(row.email) } : { kind: 'role', role: text(row.role) }
}

export function parseApproval(id: string, data: Record<string, unknown>): ApprovalRow {
  // A missing status reads as open; an unrecognised one reads as closed so it is never offered for decision.
  const status: Approval['status'] = data.status === undefined || data.status === 'pending' ? 'pending' : data.status === 'approved' ? 'approved' : 'rejected'
  const steps = (Array.isArray(data.steps) ? data.steps : []).map((raw): ApprovalStepState => {
    const step = (raw ?? {}) as Record<string, unknown>
    return { approver: parseApprover(step.approver), status: step.status === 'approved' || step.status === 'rejected' ? step.status : 'pending', ...(text(step.actedBy) ? { actedBy: text(step.actedBy) } : {}), ...(num(step.actedAt) ? { actedAt: num(step.actedAt) } : {}), ...(text(step.note) ? { note: text(step.note) } : {}) }
  })
  const log = (Array.isArray(data.log) ? data.log : []).map((raw): ApprovalLogEntry => {
    const entry = (raw ?? {}) as Record<string, unknown>
    const action = ['submit', 'auto-approve', 'approve', 'reduce', 'reject'].includes(text(entry.action)) ? (entry.action as ApprovalLogEntry['action']) : 'submit'
    return { at: num(entry.at), by: text(entry.by), action, ...(text(entry.note) ? { note: text(entry.note) } : {}), ...(typeof entry.from === 'number' ? { from: entry.from } : {}), ...(typeof entry.to === 'number' ? { to: entry.to } : {}), ...(entry.override === true ? { override: true as const } : {}) }
  })
  const rawPayload = (data.payload ?? null) as Record<string, unknown> | null
  const payload: ApprovalPayload | undefined = rawPayload && text(rawPayload.ownerParty) ? { ownerParty: text(rawPayload.ownerParty), ...(typeof rawPayload.ownerSharePct === 'number' ? { ownerSharePct: rawPayload.ownerSharePct } : {}) } : undefined
  return {
    id, type: (text(data.type) || 'discount') as ApprovalType, subjectId: text(data.subjectId), amount: num(data.amount), requestedAmount: num(data.requestedAmount) || num(data.amount),
    steps, approverEmails: list(data.approverEmails), approverRoles: list(data.approverRoles), requestedBy: text(data.requestedBy), status, log, ...(payload ? { payload } : {}),
  }
}

const lower = (value: string) => value.trim().toLowerCase()

// The two inbox lists. "Waiting" is open approvals whose current step names me (by email or role); "mine" is everything I asked for.
export const waitingForMe = (rows: ApprovalRow[], email: string, role: string) =>
  rows.filter(row => row.status === 'pending' && (row.approverEmails.includes(lower(email)) || (!!role && row.approverRoles.includes(lower(role))))).sort((a, b) => lastAt(b) - lastAt(a))
export const myRequests = (rows: ApprovalRow[], email: string) => rows.filter(row => row.requestedBy === lower(email)).sort((a, b) => lastAt(b) - lastAt(a))
export const lastAt = (row: ApprovalRow) => row.log.reduce((latest, entry) => Math.max(latest, entry.at), 0)

// Exactly the three queries the Firestore rules can prove (a filter on each field the read rule checks).
export function inboxQueries(email: string, role: string): Query[] {
  const approvals = collection(db, 'approvals')
  return [
    query(approvals, where('approverEmails', 'array-contains', lower(email))),
    ...(role ? [query(approvals, where('approverRoles', 'array-contains', lower(role)))] : []),
    query(approvals, where('requestedBy', '==', lower(email))),
  ]
}

export function useApprovals(email: string, role: string): { rows: ApprovalRow[]; failed: boolean; loading: boolean } {
  // Snapshots are filed under the user they were opened for, so a late one from a previous user or role is never shown.
  const who = `${lower(email)}|${lower(role)}`
  const [parts, setParts] = useState<Record<string, ApprovalRow[]>>({})
  const [failedFor, setFailedFor] = useState('')
  useEffect(() => {
    const stops = inboxQueries(email, role).map((q, index) => onSnapshot(q, snapshot => setParts(current => ({ ...current, [`${who}#${index}`]: snapshot.docs.map(row => parseApproval(row.id, row.data())) })), () => setFailedFor(who)))
    return () => stops.forEach(stop => stop())
  }, [email, role, who])
  const byId = new Map<string, ApprovalRow>()
  for (const [key, part] of Object.entries(parts)) if (key.startsWith(`${who}#`)) for (const row of part) byId.set(row.id, row)
  const loaded = Object.keys(parts).filter(key => key.startsWith(`${who}#`)).length
  return { rows: [...byId.values()], failed: failedFor === who, loading: failedFor !== who && loaded < (role ? 3 : 2) }
}

export type CallResult = { ok: true; id: string; status: string } | { ok: false; error: string }

async function call(name: string, data: Record<string, unknown>): Promise<CallResult> {
  try {
    const response = await httpsCallable(functions, name)(data)
    const body = (response.data ?? {}) as { id?: string; status?: string }
    return { ok: true, id: text(body.id), status: text(body.status) }
  } catch (caught) {
    const { code, message } = (caught && typeof caught === 'object' ? caught : {}) as { code?: unknown; message?: unknown }
    if (code === 'functions/permission-denied') return { ok: false, error: 'Not permitted' }
    // The server words its own refusals ("This step is waiting for someone else"); the SDK's bare code names are not shown.
    const own = typeof code === 'string' && ['functions/failed-precondition', 'functions/invalid-argument', 'functions/not-found'].includes(code) && typeof message === 'string' && message.trim()
    return { ok: false, error: own ? (message as string) : 'Request failed. Try again.' }
  }
}

export const decideApproval = (id: string, decision: 'approve' | 'reduce' | 'reject', note: string, amount?: number, erase?: { listSeen?: string; historyAccepted?: boolean }) =>
  call('crmApprovalDecide', { id, decision, ...(erase?.listSeen ? { listSeen: erase.listSeen } : {}), ...(erase?.historyAccepted ? { historyAccepted: true } : {}), ...(note.trim() ? { note: note.trim() } : {}), ...(decision === 'reduce' ? { amount } : {}) })
export const submitApproval = (type: ApprovalType, subjectId: string, amount: number, note = '', payload?: ApprovalPayload) =>
  call('crmApprovalSubmit', { type, subjectId, amount, ...(note.trim() ? { note: note.trim() } : {}), ...(payload ? { payload } : {}) })

// The payload in words, e.g. "New owner: Landowner (40%)". partyLabels maps owner-party ids to the admin's names.
export const payloadText = (payload: ApprovalPayload | undefined, partyLabels: Record<string, string> = {}): string =>
  payload ? `New owner: ${Object.prototype.hasOwnProperty.call(partyLabels, payload.ownerParty) ? partyLabels[payload.ownerParty] : payload.ownerParty}${payload.ownerSharePct === undefined ? '' : ` (${payload.ownerSharePct}%)`}` : ''

// What a step is waiting on, for display. roleLabels maps role ids to the admin's names for them.
export const approverText = (approver: Approver, roleLabels: Record<string, string> = {}) => (approver.kind === 'person' ? approver.email : Object.prototype.hasOwnProperty.call(roleLabels, approver.role) ? roleLabels[approver.role] : approver.role)

// Checks a reduce before it is sent; the server checks again.
export function reduceError(raw: string, current: number): string {
  const value = Number(raw)
  if (!raw.trim() || !Number.isFinite(value) || value <= 0) return 'Enter the lower amount to approve'
  if (!Number.isInteger(value)) return 'Enter a whole rupee amount'
  return value >= current ? 'The reduced amount must be lower than the requested amount' : ''
}

// "3 h ago" for the request card; the clock is passed in so it is testable.
export function ageText(at: number, now: number): string {
  if (!at) return ''
  const minutes = Math.max(0, Math.floor((now - at) / 60_000))
  if (minutes < 60) return `${minutes} min ago`
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h ago`
  return `${Math.floor(minutes / 1440)} d ago`
}
