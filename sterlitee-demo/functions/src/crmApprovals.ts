import './options'
import { FieldValue, getFirestore, type Firestore, type Transaction } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { APPROVAL_TYPES, FINANCE_APPROVAL_TYPES, buildSteps, decide, ledgerRowOf, needsApproval, paymentPatch, sanitizeApprovals, type Approval, type ApprovalLogEntry, type ApprovalSettings, type ApprovalType, type BuiltInApprovalType } from './crm/approvalsLib'
import { registeredApproval, type ApprovalHandler, type Outcome } from './approvalRegistry'
import { sanitizeLists } from './crm/listsLib'
import { negateTax, reverseTaxed, rowEffect, type TaxedAllocation, type TaxSnapshot } from './crm/taxSnapshot'
import { istToday, reverse, type Allocation } from './crm/receiptLib'
import { requireActor } from './hr/auth'
import { OWNER_EMAIL } from './lib'

const SETTINGS_PATH = 'shared_documents/crm_settings'
type Row = Record<string, unknown>
type LogEntry = ApprovalLogEntry & { supersedes?: string; notifyFallback?: true }

async function loadSettings(db: Firestore, tx?: Transaction): Promise<ApprovalSettings & { ownerParties: string[] }> {
  const doc = ((await (tx ? tx.get(db.doc(SETTINGS_PATH)) : db.doc(SETTINGS_PATH).get())).data() as { doc?: { approvals?: unknown; lists?: unknown } } | undefined)?.doc
  const parties = (sanitizeLists(doc?.lists) as unknown as { ownerParties?: { id: string; active: boolean }[] }).ownerParties ?? []
  return { ...sanitizeApprovals(doc?.approvals), ownerParties: parties.filter(party => party.active).map(party => party.id) }
}

// What each kind carries besides the amount. A discount and a restriction lift carry nothing; an owner change names the new party.
export type ApprovalPayload = { ownerParty: string; ownerSharePct?: number }
function checkPayload(type: ApprovalType, raw: unknown, ownerParties: string[]): ApprovalPayload | undefined {
  if (type !== 'owner-transfer') {
    if (raw !== undefined && raw !== null) throw new HttpsError('invalid-argument', 'This approval takes no extra details')
    return undefined
  }
  const body = raw as Row | null | undefined
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => key !== 'ownerParty' && key !== 'ownerSharePct')) throw new HttpsError('invalid-argument', 'Name the new owner party')
  if (typeof body.ownerParty !== 'string' || !ownerParties.includes(body.ownerParty)) throw new HttpsError('invalid-argument', 'The new owner must be an active owner party')
  const share = body.ownerSharePct
  if (share !== undefined && (typeof share !== 'number' || !Number.isFinite(share) || share < 0 || share > 100)) throw new HttpsError('invalid-argument', 'Share must be between 0 and 100')
  return { ownerParty: body.ownerParty, ...(share === undefined ? {} : { ownerSharePct: share }) }
}

// What a final approval does to its subject. The two unit outcomes are wired in A2.2. Handlers run inside the decide
// transaction after every read is done.
// Villa outcomes are applied here, in the decide transaction, rather than through applyUnitApproval (which opens its own
// transaction and ignores a restriction that is already gone). The stamp keeps unitHistory from logging the write again.
const UNIT_STAMP = 'system:unit-controls'
async function readUnit(tx: Transaction, db: Firestore, approval: Approval) {
  const ref = db.doc(`crm_units/${approval.subjectId}`)
  const snap = await tx.get(ref)
  if (!snap.exists) throw new HttpsError('not-found', 'Villa not found')
  return { ref, unit: snap.data() as Row }
}
function writeUnit(tx: Transaction, db: Firestore, ref: ReturnType<Firestore['doc']>, patch: Row, event: Row) {
  tx.update(ref, { ...patch, updatedBy: UNIT_STAMP, updated: FieldValue.serverTimestamp() })
  tx.set(db.collection('unit_events').doc(), Object.fromEntries(Object.entries(event).filter(([, value]) => value !== undefined)))
}
const ownerText = (party: string, share?: number) => `${party}${share === undefined ? '' : ` ${share}%`}`
// Approval only flips the subject; paying is a separate recorded step (ADR 4). A subject that has moved on is not touched.
const WAITING = ['requested', 'pending-approval']
const SETTLED = ['approved', 'paid', 'reversed', 'cancelled']
// A bill approved over budget goes back to 'open' so it can be paid; the others become 'approved'.
const financeOutcome = (collection: string, approvedStatus = 'approved', settled = SETTLED): Outcome => async (tx, db, approval, by, id) => {
  const ref = db.doc(`${collection}/${approval.subjectId}`)
  const snap = await tx.get(ref)
  if (!snap.exists) throw new HttpsError('not-found', 'Subject not found')
  if (settled.includes(String(snap.data()?.status))) throw new HttpsError('failed-precondition', 'This request has already been settled')
  tx.update(ref, { status: approvedStatus, approvedBy: by, approvedAt: FieldValue.serverTimestamp(), approvalId: id })
}
const negated = (split: Record<string, number>): Record<string, number> => Object.fromEntries(Object.entries(split).map(([key, value]) => [key, -value]))
const OUTCOMES: Record<BuiltInApprovalType, Outcome> = {
  'vendor-payment': financeOutcome('crm_vendor_payments'),
  refund: financeOutcome('crm_refunds'),
  'commission-payout': financeOutcome('crm_commission_payouts'),
  'over-budget': financeOutcome('crm_bills', 'open', [...SETTLED, 'open', 'part-paid']),
  discount: async (tx, db, approval, by, id) => {
    const ref = db.doc(`crm_deals/${approval.subjectId}`)
    if (!(await tx.get(ref)).exists) throw new HttpsError('not-found', 'Deal not found')
    tx.update(ref, { approvedDiscount: approval.amount, discountApprovedBy: by, discountApprovalId: id })
  },
  'restriction-lift': async (tx, db, approval, by) => {
    const { ref, unit } = await readUnit(tx, db, approval)
    const restriction = unit.restriction as { typeId?: string } | null | undefined
    if (!restriction) throw new HttpsError('failed-precondition', 'The restriction was already lifted')
    writeUnit(tx, db, ref, { restriction: FieldValue.delete() }, { unitId: approval.subjectId, kind: 'lift', from: String(restriction.typeId ?? ''), to: '', by, at: Date.now(), reason: approval.log[0]?.note })
  },
  'owner-transfer': async (tx, db, approval, by) => {
    const { ref, unit } = await readUnit(tx, db, approval)
    const payload = (approval as Approval & { payload?: ApprovalPayload }).payload
    if (!payload) throw new HttpsError('failed-precondition', 'This approval has no new owner')
    // The party list can change between the request and the final approval.
    if (!(await loadSettings(db, tx)).ownerParties.includes(payload.ownerParty)) throw new HttpsError('failed-precondition', 'That owner party is no longer available')
    const before = typeof unit.ownerParty === 'string' && unit.ownerParty ? ownerText(unit.ownerParty, typeof unit.ownerSharePct === 'number' ? unit.ownerSharePct : undefined) : ''
    writeUnit(tx, db, ref, { ownerParty: payload.ownerParty, ownerSharePct: payload.ownerSharePct ?? FieldValue.delete() }, { unitId: approval.subjectId, kind: 'owner', from: before, to: ownerText(payload.ownerParty, payload.ownerSharePct), by, at: Date.now(), reason: approval.log[0]?.note })
  },
  // Only marks the change approved; the metaChangeApply trigger makes the Graph call.
  'meta-budget': async (tx, db, approval, by) => {
    tx.update(db.doc(`meta_changes/${approval.subjectId}`), { status: 'approved', approvedAt: FieldValue.serverTimestamp(), approvedBy: by })
  },
  // Keeps the receipt and writes a reversal beside it; the rows it paid are recomputed. Nothing is deleted.
  'receipt-cancel': async (tx, db, approval, by, id) => {
    const ref = db.doc(`crm_receipts/${approval.subjectId}`)
    const snap = await tx.get(ref)
    if (!snap.exists) throw new HttpsError('not-found', 'Receipt not found')
    const receipt = snap.data() as Row
    const booking = (await tx.get(db.doc(`crm_bookings/${String(receipt.bookingId)}`))).data()
    if (receipt.status !== 'active' || receipt.reversalOf) throw new HttpsError('failed-precondition', 'The receipt was already cancelled')
    // Advance that was later put on other rows is taken back too; each use stays on file, marked reversed.
    const applied = (await tx.get(db.collection(`crm_receipts/${approval.subjectId}/applications`))).docs.filter(found => found.data().status === 'active')
    const direct = Array.isArray(receipt.allocations) ? (receipt.allocations as TaxedAllocation[]) : []
    const allocations = [...direct, ...applied.flatMap(found => (found.data().allocations ?? []) as TaxedAllocation[])]
    // Rows priced before GST were paid down by the taxable part only.
    const back = reverse(rowEffect(allocations))
    const rowRefs = [...new Set(allocations.map(item => item.rowId))].map(rowId => db.doc(`crm_payments/${rowId}`))
    const rows = await Promise.all(rowRefs.map(rowRef => tx.get(rowRef)))
    // Demands that these rows had closed are reopened (same number); reads stay ahead of the writes.
    const closed = (await Promise.all(allocations.map(item => tx.get(db.collection('crm_demands').where('paymentIds', 'array-contains', item.rowId))))).flatMap(found => found.docs).filter(found => found.data().status === 'paid')
    const today = istToday()
    rows.forEach((row, index) => {
      if (!row.exists) return
      const patch = paymentPatch(ledgerRowOf(row.id, row.data() as Row), back.filter(item => item.rowId === row.id), today)
      // The money comes off a cancelled instalment too, but it stays cancelled.
      tx.update(rowRefs[index], row.data()?.status === 'Cancelled' ? { ...patch, status: 'Cancelled' } : patch)
    })
    for (const demand of new Map(closed.map(found => [found.id, found])).values()) tx.update(db.doc(`crm_demands/${demand.id}`), { status: 'open', paidAt: FieldValue.delete(), reopenedAt: Date.now() })
    const reversalRef = db.collection('crm_receipts').doc()
    tx.set(reversalRef, { ...receipt, number: `${String(receipt.number)}-R`, execEmail: receipt.execEmail ?? booking?.execEmail ?? null, amountPaise: -Number(receipt.amountPaise), advancePaise: -(Number(receipt.advancePaise) || 0), advanceLeftPaise: 0, ...(receipt.trackSplit ? { trackSplit: negated(receipt.trackSplit as Record<string, number>) } : {}), ...(receipt.tax ? { tax: negateTax(receipt.tax as TaxSnapshot) } : {}), allocations: reverseTaxed(direct), status: 'cancelled', reconciled: false, reconciledLineId: null, reversalOf: ref.id, approvalId: id, createdBy: by, created: FieldValue.serverTimestamp() })
    for (const found of applied) {
      const items = (found.data().allocations ?? []) as TaxedAllocation[]
      tx.update(found.ref, { status: 'reversed', reversedBy: by, reversedAt: FieldValue.serverTimestamp() })
      tx.set(db.collection(`crm_receipts/${approval.subjectId}/applications`).doc(), { allocations: reverseTaxed(items), amountPaise: -Number(found.data().amountPaise), appliedOn: istToday(), status: 'reversal', reversalOf: found.id, by, created: FieldValue.serverTimestamp() })
    }
    tx.update(ref, { status: 'cancelled', advanceLeftPaise: 0, cancelledBy: by, cancelledAt: FieldValue.serverTimestamp(), reversalId: reversalRef.id, approvalId: id })
  },
}
const SUBJECT_COLLECTION: Record<BuiltInApprovalType, string> = { discount: 'crm_deals', 'restriction-lift': 'crm_units', 'owner-transfer': 'crm_units', 'meta-budget': 'meta_changes', 'receipt-cancel': 'crm_receipts', 'vendor-payment': 'crm_vendor_payments', refund: 'crm_refunds', 'commission-payout': 'crm_commission_payouts', 'over-budget': 'crm_bills' }

const text = (value: unknown, label: string, max: number): string => {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string' || value.trim().length > max) throw new HttpsError('invalid-argument', `${label} must be text up to ${max} characters`)
  return value.trim()
}
const idOf = (value: unknown, label: string): string => {
  const id = text(value, label, 200)
  if (!id || id.includes('/') || id === '.' || id === '..' || /^__.*__$/.test(id)) throw new HttpsError('invalid-argument', `${label} is required`)
  return id
}
const isType = (value: unknown): value is ApprovalType => typeof value === 'string' && APPROVAL_TYPES.includes(value)

// The built-in behaviour, else a registered type's own handler.
function handlerOf(type: ApprovalType): ApprovalHandler {
  if (!Object.prototype.hasOwnProperty.call(OUTCOMES, type)) {
    const registered = registeredApproval(type)
    if (registered) return registered
    throw new HttpsError('failed-precondition', 'This approval type is not available')
  }
  const builtIn = type as BuiltInApprovalType
  const finance = FINANCE_APPROVAL_TYPES.includes(type)
  const restricted = finance || type === 'meta-budget' || type === 'receipt-cancel'
  const reject: Outcome | undefined = type === 'meta-budget'
    ? async (tx, db, approval) => { tx.update(db.doc(`meta_changes/${approval.subjectId}`), { status: 'rejected' }) }
    : finance
      // A payout or bill may be cancelled while its approval waits; only a subject still waiting is marked rejected.
      ? async (tx, db, approval, _by, id) => {
          const subjectRef = db.doc(`${SUBJECT_COLLECTION[builtIn]}/${approval.subjectId}`)
          if (WAITING.includes(String((await tx.get(subjectRef)).data()?.status))) tx.update(subjectRef, { status: 'rejected', approvalId: id })
        }
      : undefined
  return { collection: SUBJECT_COLLECTION[builtIn], approve: OUTCOMES[builtIn], reject, serverOnly: restricted, noReduce: restricted }
}

// Emails waiting on the current pending step: the named person, or everyone holding the role (matched case-insensitively; the
// owner counts as admin). With nobody to ask, the admins and the owner are told instead, and `fallback` says so.
async function pendingRecipients(tx: Transaction, db: Firestore, approval: Approval): Promise<{ emails: string[]; fallback: boolean }> {
  if (approval.approverEmails.length) return { emails: approval.approverEmails, fallback: false }
  const members = (await tx.get(db.collection('allowlist'))).docs.map(row => ({ email: row.id.toLowerCase(), role: String(row.data().role ?? '').trim().toLowerCase() }))
  const holders = (roles: string[]) => {
    const found = new Set(members.filter(member => roles.includes(member.role)).map(member => member.email))
    if (roles.includes('admin')) found.add(OWNER_EMAIL)
    return found
  }
  const emails = holders(approval.approverRoles)
  emails.delete(approval.requestedBy)
  if (emails.size) return { emails: [...emails], fallback: false }
  const admins = holders(['admin'])
  admins.delete(approval.requestedBy)
  return { emails: [...admins], fallback: true }
}

function notify(tx: Transaction, db: Firestore, id: string, approval: Approval, recipients: string[], now: number, kind: 'approval_pending' | 'approval_decided') {
  const turn = approval.log.length
  const title = kind === 'approval_pending'
    ? `Approval needed: ${approval.type} ${approval.amount ? `of ${approval.amount} ` : ''}from ${approval.requestedBy}`
    : `Your ${approval.type} request was ${approval.status}${approval.status === 'approved' && approval.amount ? ` at ${approval.amount}` : ''}`
  for (const toEmail of recipients) {
    // Fixed id: a retried call overwrites instead of notifying twice.
    tx.set(db.doc(`notifications/approval-${id}-${turn}-${toEmail}`), { toEmail, kind, leadId: '', approvalId: id, title, at: new Date(now).toISOString(), read: false })
  }
}

// Other approvals of the same type for the same subject. Only the subject is queried, so no composite index is needed.
async function sameSubject(tx: Transaction, db: Firestore, type: ApprovalType, subjectId: string): Promise<{ id: string; status: string; at: number }[]> {
  const rows = await tx.get(db.collection('approvals').where('subjectId', '==', subjectId))
  return rows.docs.filter(row => row.data().type === type).map(row => ({ id: row.id, status: String(row.data().status), at: Number((row.data().log as { at?: number }[] | undefined)?.[0]?.at ?? 0) }))
}

type NewApproval = { type: ApprovalType; subjectId: string; amount: number; note: string; payload?: ApprovalPayload }

async function createApproval(db: Firestore, who: { email: string; role?: string }, input: NewApproval, settings: ApprovalSettings) {
  const { type, subjectId, amount, note, payload } = input
  const now = Date.now()
  const noteField = note ? { note } : {}

  return db.runTransaction(async tx => {
    const subject = db.doc(`${handlerOf(type).collection}/${subjectId}`)
    const found = await tx.get(subject)
    if (!found.exists) throw new HttpsError('not-found', 'Subject not found')
    const dealValue = found.data()?.value
    if (type === 'discount' && typeof dealValue === 'number' && dealValue > 0 && amount > dealValue) throw new HttpsError('invalid-argument', 'The discount cannot be more than the deal value')
    const existing = await sameSubject(tx, db, type, subjectId)
    // A retry (or a second click) while one is open returns the open one.
    const open = existing.find(row => row.status === 'pending')
    if (open) {
      handlerOf(type).submit?.(tx, subject)
      return { id: open.id, status: 'pending' }
    }
    const previous = existing.filter(row => row.status === 'approved').sort((a, b) => b.at - a.at)[0]
    const ref = db.collection('approvals').doc()
    const auto = type === 'discount' && !needsApproval(amount, who.role ?? '', settings.discountLimits)
    const steps = auto ? [] : buildSteps(type, amount, settings, { email: who.email, role: who.role }, found.data())
    const first = steps[0]?.approver
    const approval: Approval = {
      type, subjectId, amount, requestedAmount: amount, steps, approverEmails: first?.kind === 'person' ? [first.email] : [], approverRoles: first?.kind === 'role' ? [first.role] : [],
      requestedBy: who.email, status: auto ? 'approved' : 'pending', log: [],
    }
    const recipients = auto ? { emails: [], fallback: false } : await pendingRecipients(tx, db, approval)
    const entry: LogEntry = { at: now, by: who.email, action: auto ? 'auto-approve' : 'submit', ...noteField, ...(previous ? { supersedes: previous.id } : {}), ...(recipients.fallback ? { notifyFallback: true as const } : {}) }
    approval.log = [entry]
    if (auto) await handlerOf(type).approve(tx, db, approval, who.email, ref.id)
    tx.set(ref, { ...approval, ...(payload ? { payload } : {}), created: FieldValue.serverTimestamp() })
    notify(tx, db, ref.id, approval, recipients.emails, now, 'approval_pending')
    if (approval.status === 'pending') handlerOf(type).submit?.(tx, subject)
    return { id: ref.id, status: approval.status }
  })
}

// For server code only (metaCampaigns, metaCreate): the browser may not submit a meta-budget request.
export async function submitServerApproval(db: Firestore, input: { type: ApprovalType; subjectId: string; amount: number; requestedBy: string; summary: string }) {
  return createApproval(db, { email: input.requestedBy }, { type: input.type, subjectId: input.subjectId, amount: input.amount, note: input.summary.trim().slice(0, 500) }, await loadSettings(db))
}

export const crmApprovalSubmit = onCall(async request => {
  const db = getFirestore()
  const who = await requireActor(db, request)
  const data = (request.data ?? {}) as Row
  if (!isType(data.type)) throw new HttpsError('invalid-argument', 'Unknown approval type')
  const type = data.type
  if (handlerOf(type).serverOnly) throw new HttpsError('permission-denied', 'This approval is created by the server only')
  const subjectId = idOf(data.subjectId, 'Subject')
  const amount = data.amount
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) throw new HttpsError('invalid-argument', 'Amount must be a number, zero or more')
  const note = text(data.note, 'Note', 500)
  const settings = await loadSettings(db)
  const payload = checkPayload(type, data.payload, settings.ownerParties)
  return createApproval(db, who, { type, subjectId, amount, note, payload }, settings)
})

export const crmApprovalDecide = onCall({ memory: '1GiB', timeoutSeconds: 300 }, async request => {
  const db = getFirestore()
  const who = await requireActor(db, request)
  const data = (request.data ?? {}) as Row
  const id = idOf(data.id, 'Approval')
  if (data.decision !== 'approve' && data.decision !== 'reduce' && data.decision !== 'reject') throw new HttpsError('invalid-argument', 'Decision must be approve, reduce or reject')
  const decision = data.decision
  const note = text(data.note, 'Note', 500)
  if (data.amount !== undefined && (typeof data.amount !== 'number' || !Number.isFinite(data.amount))) throw new HttpsError('invalid-argument', 'Amount must be a number')
  const settings = await loadSettings(db)
  const now = Date.now()

  // Read for either answer, so that neither gains on the other when two arrive together. A long check runs only for
  // someone who may take this step.
  const early = (await db.doc(`approvals/${id}`).get()).data() as Approval | undefined
  const prepare = early && decision === 'approve' ? registeredApproval(early.type)?.prepare : undefined
  const step = prepare && decide(early!, { email: who.email, role: who.role }, decision, note, undefined, settings.selfApprove, now, settings.adminOverride)
  const prepared = step?.ok && step.approval.status === 'approved' ? await prepare!(db, step.approval) : undefined

  return db.runTransaction(async tx => {
    const ref = db.doc(`approvals/${id}`)
    const snap = await tx.get(ref)
    if (!snap.exists) throw new HttpsError('not-found', 'Approval not found')
    const result = decide(snap.data() as Approval, { email: who.email, role: who.role }, decision, note, data.amount as number | undefined, settings.selfApprove, now, settings.adminOverride)
    if (!result.ok) throw new HttpsError('failed-precondition', result.error)
    const next = result.approval
    const handler = handlerOf(next.type)
    if (handler.noReduce && decision === 'reduce') throw new HttpsError('invalid-argument', 'This request can only be approved or rejected')
    if (decision !== 'reject') await handler.check?.(tx, db, next, data)
    const recipients = next.status === 'pending' ? await pendingRecipients(tx, db, next) : { emails: [], fallback: false }
    if (recipients.fallback) next.log = next.log.map((entry, index) => (index === next.log.length - 1 ? ({ ...entry, notifyFallback: true } as LogEntry) : entry))
    const outcome = next.status === 'approved' ? await handler.approve(tx, db, next, who.email, id, prepared) : undefined
    if (next.status === 'rejected') await handler.reject?.(tx, db, next, who.email, id)
    tx.update(ref, { steps: next.steps, status: next.status, amount: next.amount, approverEmails: next.approverEmails, approverRoles: next.approverRoles, log: next.log, updated: FieldValue.serverTimestamp() })
    if (next.status === 'pending') notify(tx, db, id, next, recipients.emails, now, 'approval_pending')
    else notify(tx, db, id, next, [next.requestedBy], now, 'approval_decided')
    return { id, status: next.status, ...(outcome ? { note: outcome } : {}) }
  })
})
