import { rowAfter, type Allocation, type LedgerRow } from './receiptLib'
// CRM approvals engine (pure). Separate from the HR engine but uses the same step model. Every value here is a default;
// the admin edits chains, bands, approvers, limits and self-approve in CRM settings (key `approvals`).
export type BuiltInApprovalType = 'discount' | 'restriction-lift' | 'owner-transfer' | 'meta-budget' | 'receipt-cancel' | 'vendor-payment' | 'refund' | 'commission-payout' | 'over-budget'
// Modules add their own with registerApprovalType.
export type ApprovalType = BuiltInApprovalType | (string & {})
export const APPROVAL_TYPES: ApprovalType[] = ['discount', 'restriction-lift', 'owner-transfer', 'meta-budget', 'receipt-cancel', 'vendor-payment', 'refund', 'commission-payout', 'over-budget']
// Raised by the server only; the amount is in paise and an approver may approve or reject, not reduce.
export const FINANCE_APPROVAL_TYPES: ApprovalType[] = ['vendor-payment', 'refund', 'commission-payout', 'over-budget']

export type Approver = { kind: 'role'; role: string } | { kind: 'person'; email: string }
// upTo null = no upper bound. Bands are matched in ascending upTo order (null last).
// A band may name a project, a company (entityId) or a category; it then applies only to subjects that carry it.
export type ApprovalBand = { upTo: number | null; steps: Approver[]; projectId?: string; entityId?: string; categoryId?: string }
const BAND_NAMES = ['projectId', 'entityId', 'categoryId'] as const
export type ApprovalSettings = {
  chains: Record<ApprovalType, ApprovalBand[]>
  // role -> largest discount the role may apply without approval; null = unlimited; a missing role = 0.
  discountLimits: Record<string, number | null>
  selfApprove: boolean
  // true: an admin may decide any pending step, including their own request (logged as override).
  adminOverride: boolean
}

export type ApprovalStepState = { approver: Approver; status: 'pending' | 'approved' | 'rejected'; actedBy?: string; actedAt?: number; note?: string }
export type ApprovalLogEntry = { at: number; by: string; action: 'submit' | 'auto-approve' | 'approve' | 'reduce' | 'reject'; note?: string; from?: number; to?: number; override?: true }
export type Approval = {
  type: ApprovalType
  subjectId: string
  amount: number
  requestedAmount: number
  steps: ApprovalStepState[]
  approverEmails: string[]
  approverRoles: string[]
  requestedBy: string
  status: 'pending' | 'approved' | 'rejected'
  log: ApprovalLogEntry[]
}
export type Requester = { email: string; role?: string }

export const DEFAULT_APPROVALS: ApprovalSettings = {
  chains: {
    discount: [
      { upTo: 100000, steps: [{ kind: 'role', role: 'manager' }] },
      { upTo: null, steps: [{ kind: 'role', role: 'manager' }, { kind: 'role', role: 'admin' }] },
    ],
    'restriction-lift': [{ upTo: null, steps: [{ kind: 'role', role: 'admin' }] }],
    'owner-transfer': [{ upTo: null, steps: [{ kind: 'role', role: 'admin' }] }],
    'meta-budget': [{ upTo: null, steps: [{ kind: 'role', role: 'admin' }] }],
    'receipt-cancel': [{ upTo: null, steps: [{ kind: 'role', role: 'admin' }] }],
    // Finance amounts are paise: 10000000 = Rs 1,00,000.
    'vendor-payment': [
      { upTo: 10000000, steps: [{ kind: 'role', role: 'accounts' }] },
      { upTo: null, steps: [{ kind: 'role', role: 'accounts' }, { kind: 'role', role: 'admin' }] },
    ],
    refund: [{ upTo: null, steps: [{ kind: 'role', role: 'admin' }] }],
    'commission-payout': [{ upTo: null, steps: [{ kind: 'role', role: 'manager' }, { kind: 'role', role: 'accounts' }] }],
    'over-budget': [{ upTo: null, steps: [{ kind: 'role', role: 'admin' }] }],
  },
  discountLimits: { executive: 0, manager: 50000, admin: null },
  selfApprove: false,
  adminOverride: true,
}

// Makes a new type known to the settings sanitizer and the chain builder; the client must import the registering module too.
const BUILT_IN_TYPES = Object.keys(DEFAULT_APPROVALS.chains)

export function registerApprovalType(type: string, chain: ApprovalBand[]): void {
  // A module can add a type, never change one.
  if (BUILT_IN_TYPES.includes(type) || (APPROVAL_TYPES.includes(type) && JSON.stringify(DEFAULT_APPROVALS.chains[type]) !== JSON.stringify(chain))) throw new Error(`Approval type ${type} already exists`)
  if (!APPROVAL_TYPES.includes(type)) APPROVAL_TYPES.push(type)
  DEFAULT_APPROVALS.chains[type] = chain
}

const lower = (value: unknown) => (typeof value === 'string' ? value.trim().toLowerCase() : '')
const isObj = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const own = <TValue,>(record: Record<string, TValue>, key: string): TValue | undefined => (Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined)
const clone = <TValue,>(value: TValue): TValue => JSON.parse(JSON.stringify(value)) as TValue

function sanitizeApprover(raw: unknown): Approver | null {
  if (!isObj(raw)) return null
  if (raw.kind === 'person') return lower(raw.email) ? { kind: 'person', email: lower(raw.email) } : null
  if (raw.kind === 'role') return lower(raw.role) ? { kind: 'role', role: lower(raw.role) } : null
  return null
}

function sanitizeBands(raw: unknown): ApprovalBand[] {
  if (!Array.isArray(raw)) return []
  const bands: ApprovalBand[] = []
  for (const item of raw) {
    if (!isObj(item) || !Array.isArray(item.steps)) continue
    const upTo = item.upTo === null || item.upTo === undefined ? null : typeof item.upTo === 'number' && Number.isFinite(item.upTo) && item.upTo >= 0 ? item.upTo : undefined
    if (upTo === undefined) continue
    const steps = item.steps.map(sanitizeApprover).filter((step): step is Approver => !!step)
    const named = BAND_NAMES.filter(key => item[key] !== undefined && item[key] !== null && item[key] !== '')
    // A band with an unreadable name is dropped: without the name it would apply to everything.
    if (named.some(key => typeof item[key] !== 'string')) continue
    if (steps.length) bands.push({ upTo, steps, ...Object.fromEntries(named.map(key => [key, item[key] as string])) })
  }
  return bands.sort((a, b) => (a.upTo ?? Infinity) - (b.upTo ?? Infinity))
}

// Anything missing or malformed falls back to the default for that part; an empty doc gives the defaults.
export function sanitizeApprovals(raw: unknown): ApprovalSettings {
  const source = isObj(raw) ? raw : {}
  const rawChains = isObj(source.chains) ? source.chains : {}
  const chains = {} as Record<ApprovalType, ApprovalBand[]>
  for (const type of APPROVAL_TYPES) {
    const bands = sanitizeBands(own(rawChains, type))
    chains[type] = bands.length ? bands : clone(DEFAULT_APPROVALS.chains[type])
  }
  // Stored limits are merged onto the defaults, so saving one role keeps the others.
  const discountLimits = clone(DEFAULT_APPROVALS.discountLimits)
  if (isObj(source.discountLimits)) {
    for (const [role, value] of Object.entries(source.discountLimits)) {
      const key = lower(role)
      if (key && key !== '__proto__' && (value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 0))) discountLimits[key] = value as number | null
    }
  }
  return { chains, discountLimits, selfApprove: source.selfApprove === true, adminOverride: source.adminOverride !== false }
}

export function needsApproval(amount: number, role: string, limits: Record<string, number | null>): boolean {
  if (!Number.isFinite(amount)) return true
  const key = lower(role)
  const limit = Object.prototype.hasOwnProperty.call(limits, key) ? limits[key] : 0
  if (limit === null) return false
  return amount > (limit ?? 0)
}

const sameApprover = (a: Approver, b: Approver) => (a.kind === 'person' && b.kind === 'person' ? a.email === b.email : a.kind === 'role' && b.kind === 'role' && a.role === b.role)

// Project outranks category, which outranks company; a band naming nothing ranks 0.
const rankOf = (band: ApprovalBand) => (band.projectId ? 4 : 0) + (band.categoryId ? 2 : 0) + (band.entityId ? 1 : 0)

// The closest named band that matches and covers the amount; otherwise, among the bands naming nothing, the one whose
// upTo covers the amount (the last band when none does). A subject with several categories needs each one's approvers. Person steps naming the requester are dropped unless
// selfApprove is on; an emptied chain falls back to an admin step. Repeated approvers collapse to one step.
export function buildSteps(type: ApprovalType, amount: number, settings: ApprovalSettings, requester: Requester, subject: Record<string, unknown> = {}): ApprovalStepState[] {
  const configured = own(settings.chains, type)
  const all = Array.isArray(configured) ? configured : []
  const general = all.filter(band => !rankOf(band))
  const bands = [...(general.length ? general : DEFAULT_APPROVALS.chains[type])].sort((a, b) => (a.upTo ?? Infinity) - (b.upTo ?? Infinity))
  // A subject may ask to be banded on more than its own amount (an order, on all orders of its requisition); never on less.
  const banded = typeof subject.bandAmount === 'number' && subject.bandAmount > amount ? subject.bandAmount : amount
  const covers = (item: ApprovalBand) => item.upTo === null || banded <= item.upTo
  const named = all.filter(rankOf).sort((a, b) => rankOf(b) - rankOf(a) || (a.upTo ?? Infinity) - (b.upTo ?? Infinity))
  const categories: unknown[] = Array.isArray(subject.categoryIds) && subject.categoryIds.length ? subject.categoryIds : [subject.categoryId]
  const me = lower(requester.email)
  // An admin step stands in per category, so none is left without an approver because the requester was its only one.
  const chosen = categories.flatMap((category): Approver[] => {
    const band = named.find(item => (!item.projectId || item.projectId === subject.projectId)
      && (!item.entityId || item.entityId === subject.entityId) && (!item.categoryId || item.categoryId === category) && covers(item))
      ?? bands.find(covers) ?? bands[bands.length - 1]
    const others = band.steps.filter(step => settings.selfApprove || step.kind !== 'person' || step.email !== me)
    return others.length ? others : [{ kind: 'role', role: 'admin' }]
  })
  const approvers: Approver[] = []
  for (const step of chosen) if (!approvers.some(existing => sameApprover(existing, step))) approvers.push({ ...step })
  return approvers.map(approver => ({ approver, status: 'pending' as const }))
}

const pendingStep = (steps: ApprovalStepState[]) => steps.find(step => step.status === 'pending')
export const approverEmailsOf = (steps: ApprovalStepState[]): string[] => {
  const step = pendingStep(steps)
  return step && step.approver.kind === 'person' ? [step.approver.email] : []
}
export const approverRolesOf = (steps: ApprovalStepState[]): string[] => {
  const step = pendingStep(steps)
  return step && step.approver.kind === 'role' ? [step.approver.role] : []
}

export type DecideResult = { ok: true; approval: Approval } | { ok: false; error: string }

// Only the current pending step moves, and only for its approver (or an admin while adminOverride is on) (a person step needs that email, a role step that allowlist role).
// 'reduce' approves the step at a lower amount. The requester cannot decide their own request unless selfApprove is on.
export function decide(approval: Approval, actor: Requester, decision: 'approve' | 'reduce' | 'reject', note = '', amount?: number, selfApprove = false, now = Date.now(), adminOverride = true): DecideResult {
  if (approval.status !== 'pending') return { ok: false, error: 'This approval is already closed' }
  const email = lower(actor.email)
  if (!email) return { ok: false, error: 'Sign in to decide' }
  const override = adminOverride && lower(actor.role) === 'admin'
  const isSelf = email === lower(approval.requestedBy)
  if (!selfApprove && !override && isSelf) return { ok: false, error: 'You cannot decide your own request' }
  const index = approval.steps.findIndex(step => step.status === 'pending')
  if (index < 0) return { ok: false, error: 'This approval has no pending step' }
  const approver = approval.steps[index].approver
  const allowed = approver.kind === 'person' ? approver.email === email : !!actor.role && approver.role === lower(actor.role)
  if (!allowed && !override) return { ok: false, error: 'This step is waiting for someone else' }
  let nextAmount = approval.amount
  if (decision === 'reduce') {
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0 || amount >= approval.amount) return { ok: false, error: 'A reduced amount must be lower than the requested amount' }
    nextAmount = amount
  }
  const trimmed = note.trim()
  const steps = approval.steps.map((step, i): ApprovalStepState => (i === index
    ? { ...step, status: decision === 'reject' ? 'rejected' : 'approved', actedBy: email, actedAt: now, ...(trimmed ? { note: trimmed } : {}) }
    : step))
  const status = decision === 'reject' ? 'rejected' : steps.every(step => step.status === 'approved') ? 'approved' : 'pending'
  const entry: ApprovalLogEntry = { at: now, by: email, action: decision, ...(trimmed ? { note: trimmed } : {}), ...(decision === 'reduce' ? { from: approval.amount, to: nextAmount } : {}), ...(override && (!allowed || (isSelf && !selfApprove)) ? { override: true as const } : {}) }
  const open = status === 'pending'
  return { ok: true, approval: { ...approval, amount: nextAmount, steps, status, approverEmails: open ? approverEmailsOf(steps) : [], approverRoles: open ? approverRolesOf(steps) : [], log: [...approval.log, entry] } }
}

// Payment rows hold whole rupees (`amount`, `paid`) and, once a receipt touched them, the exact `paidPaise`. Shared by recordReceipt and receipt-cancel.
export function ledgerRowOf(id: string, data: Record<string, unknown>): LedgerRow {
  const track = data.track === 'ats' || data.track === 'atb' ? data.track : undefined
  const due = typeof data.due === 'string' ? data.due.slice(0, 10) : ''
  const paidPaise = Number.isInteger(data.paidPaise) ? (data.paidPaise as number) : Math.round((Number(data.paid) || 0) * 100)
  return { id, dueOn: due || '9999-12-31', amountPaise: Math.round((Number(data.amount) || 0) * 100), paidPaise, ...(track ? { track } : {}) }
}
export function paymentPatch(row: LedgerRow, allocations: Allocation[], today: string): { paidPaise: number; paid: number; status: string } {
  const after = rowAfter(row, allocations, today)
  return { paidPaise: after.paidPaise, paid: after.paidPaise / 100, status: after.status === 'Pending' ? 'Due' : after.status }
}
