import { needsApproval } from '../../functions/src/crm/approvalsLib'
import type { ApprovalRow } from './approvalsClient'

// The most a role may give without asking: a number, null for no limit, 0 when the role has no entry.
export function limitFor(role: string, limits: Record<string, number | null>): number | null {
  const key = role.trim().toLowerCase()
  return Object.prototype.hasOwnProperty.call(limits, key) ? limits[key] : 0
}

export type DiscountCheck = { ok: true; amount: number; needsApproval: boolean } | { ok: false; error: string }

// A discount is a whole-rupee amount above zero and no more than the deal value.
export function checkDiscount(raw: string, dealValue: number, role: string, limits: Record<string, number | null>): DiscountCheck {
  // Plain digits only: Number() would also accept '0x10' and '1e3'.
  const amount = /^\d+(\.\d+)?$/.test(raw.trim()) ? Number(raw.trim()) : Number.NaN
  if (!Number.isFinite(amount) || amount <= 0) return { ok: false, error: 'Enter the discount in rupees' }
  if (!Number.isInteger(amount)) return { ok: false, error: 'Use whole rupees' }
  if (dealValue > 0 && amount > dealValue) return { ok: false, error: 'The discount cannot be more than the deal value' }
  return { ok: true, amount, needsApproval: needsApproval(amount, role, limits) }
}

export type DiscountState =
  | { kind: 'none' }
  | { kind: 'waiting'; amount: number; approvalId: string; waitingOn: string[] }
  | { kind: 'approved'; amount: number; by: string; approvalId: string }

// The approved figure is written to the deal by the server; an open request for it comes from the caller's own inbox rows.
export function discountState(deal: { approvedDiscount?: unknown; discountApprovedBy?: unknown; discountApprovalId?: unknown }, rows: ApprovalRow[], dealId: string): DiscountState {
  const started = (row: ApprovalRow) => row.log?.[0]?.at ?? 0
  // Newest first; the id breaks a tie so the answer does not depend on row order.
  const open = rows.filter(row => row.type === 'discount' && row.subjectId === dealId && row.status === 'pending').sort((a, b) => started(b) - started(a) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[0]
  if (open) return { kind: 'waiting', amount: open.amount, approvalId: open.id, waitingOn: [...open.approverEmails, ...open.approverRoles] }
  if (typeof deal.approvedDiscount === 'number' && deal.approvedDiscount > 0) return { kind: 'approved', amount: deal.approvedDiscount, by: String(deal.discountApprovedBy ?? ''), approvalId: String(deal.discountApprovalId ?? '') }
  return { kind: 'none' }
}

// What the buyer pays after an approved discount; never below zero.
export const netValue = (value: number, approvedDiscount: unknown): number => (Number.isFinite(value) ? Math.max(0, value - (typeof approvedDiscount === 'number' && Number.isFinite(approvedDiscount) && approvedDiscount > 0 ? approvedDiscount : 0)) : 0)
