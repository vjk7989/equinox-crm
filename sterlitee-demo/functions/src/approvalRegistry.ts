// Approval types added by modules: the module calls registerApproval at load, and crmApprovals runs its handler.
import type { DocumentReference, Firestore, Transaction } from 'firebase-admin/firestore'
import { registerApprovalType, type Approval, type ApprovalBand } from './crm/approvalsLib'

// Runs inside the decide transaction, before anything else is written: do every read first. A returned text is shown to the approver.
export type Outcome = (tx: Transaction, db: Firestore, approval: Approval, by: string, id: string, prepared?: unknown) => Promise<void | string>

export type ApprovalHandler = {
  // Where the subject lives; a request needs the document to exist.
  collection: string
  approve: Outcome
  // Runs before any approval step is taken and may refuse it, from what the caller sent. Reads only.
  check?: (tx: Transaction, db: Firestore, approval: Approval, input: Record<string, unknown>) => Promise<void>
  reject?: Outcome
  // Runs before the decide transaction, for reads too long to hold one open. What it returns is passed to approve.
  prepare?: (db: Firestore, approval: Approval) => Promise<unknown>
  // Runs inside the transaction that raises the request, or finds it already open: writes only.
  submit?: (tx: Transaction, subject: DocumentReference) => void
  // Raised by server code only, never by the browser.
  serverOnly: boolean
  // Approve or reject only.
  noReduce: boolean
}

const added = new Map<string, ApprovalHandler>()

export function registerApproval(type: string, chain: ApprovalBand[], handler: ApprovalHandler): void {
  if (added.has(type)) throw new Error(`Approval type ${type} is already registered`)
  registerApprovalType(type, chain)
  added.set(type, handler)
}

export const registeredApproval = (type: string): ApprovalHandler | undefined => added.get(type)
