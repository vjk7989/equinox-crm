// Pure money core for Meta management: unit conversion, guardrails, plain-English text, audit.
import type { Firestore } from 'firebase-admin/firestore';

export type BudgetField = 'daily_budget' | 'lifetime_budget';
export type Verdict = 'ok' | 'approval' | 'admin-only';

export type Guardrails = {
  approvalAbovePct: number;
  approvalAboveRupees: number;
  hardMaxDailyBudget: number;
  publishAlwaysNeedsApproval: boolean;
  allowedRoles: string[];
};

export const DEFAULT_GUARDRAILS: Guardrails = {
  approvalAbovePct: 20,
  approvalAboveRupees: 2000,
  hardMaxDailyBudget: 10000,
  publishAlwaysNeedsApproval: true,
  allowedRoles: [],
};

export const toMinor = (rupees: number, offset = 100): number => Math.round(rupees * offset);
export const fromMinor = (minor: number, offset = 100): number => minor / offset;

const DAY_MS = 86400000;

/** Daily-equivalent of a budget (same unit as input). Lifetime is spread over whole days left (min 1). */
export function dailyEquivalent(
  budget: number,
  field: BudgetField,
  now: Date,
  end?: Date | null,
): number {
  if (field === 'daily_budget') return budget;
  if (!end || Number.isNaN(end.getTime())) return budget;
  const days = Math.max(1, Math.floor((end.getTime() - now.getTime()) / DAY_MS));
  return budget / days;
}

/** Amounts are daily-equivalent rupees; status is a Meta status such as ACTIVE or PAUSED. */
export type ChangeSide = { daily?: number; status?: string };

export type EvalInput = {
  kind: 'budget' | 'status' | 'publish';
  before: ChangeSide;
  after: ChangeSide;
  actorRole: string;
};

const PAUSE_STATES = ['PAUSED', 'ARCHIVED', 'DELETED']
const KINDS = ['budget', 'status', 'publish'];
const statusOf = (v: unknown): string => String(v ?? '').toUpperCase();

function withDefaults(g: Guardrails): Guardrails {
  const d = DEFAULT_GUARDRAILS;
  const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
  return {
    approvalAbovePct: num(g.approvalAbovePct, d.approvalAbovePct),
    approvalAboveRupees: num(g.approvalAboveRupees, d.approvalAboveRupees),
    hardMaxDailyBudget: num(g.hardMaxDailyBudget, d.hardMaxDailyBudget),
    publishAlwaysNeedsApproval: typeof g.publishAlwaysNeedsApproval === 'boolean' ? g.publishAlwaysNeedsApproval : d.publishAlwaysNeedsApproval,
    allowedRoles: Array.isArray(g.allowedRoles) ? g.allowedRoles : d.allowedRoles,
  };
}

export function evaluate(guardrails: Guardrails, i: EvalInput): Verdict {
  if (i.actorRole === 'admin') return 'ok';
  // Missing guardrails are a caller bug: let it throw below rather than approve.
  const g = guardrails && typeof guardrails === 'object' ? withDefaults(guardrails) : guardrails;
  const afterStatus = statusOf(i.after.status);
  if (PAUSE_STATES.includes(afterStatus)) return 'ok';
  const resume = afterStatus === 'ACTIVE' && statusOf(i.before.status) !== 'ACTIVE';
  if (!KINDS.includes(i.kind)) return 'approval';
  if (i.kind === 'status' && !resume) return 'ok';

  const afterAmt = Number(i.after.daily);
  const beforeAmt = resume || i.kind === 'publish' ? 0 : Number(i.before.daily);
  const delta = afterAmt - beforeAmt;
  if (!resume && i.kind !== 'publish' && delta <= 0) return 'ok';

  if (afterAmt > g.hardMaxDailyBudget) return 'admin-only';
  if (!Number.isFinite(afterAmt) || !Number.isFinite(beforeAmt)) return 'approval';
  if (i.kind === 'publish' && g.publishAlwaysNeedsApproval) return 'approval';
  if (delta <= 0) return 'ok';
  const pct = beforeAmt <= 0 ? Infinity : (delta / beforeAmt) * 100;
  // A resume has no percentage: it restarts the whole budget, so only the rupee threshold applies.
  const pctApplies = !(resume && i.kind !== 'publish');
  if (delta > g.approvalAboveRupees || (pctApplies && pct > g.approvalAbovePct)) return 'approval';
  return 'ok';
}

const inr = (n: number): string => '₹' + Math.round(n).toLocaleString('en-IN');

/** before/after are daily-equivalent rupees. */
export function moneyText(i: { before: number; after: number; field: BudgetField }): string {
  const delta = i.after - i.before;
  if (!Number.isFinite(delta)) return "The spend change can't be calculated. Check the amounts.";
  if (delta === 0) return 'Spend does not change.';
  if (delta < 0) return 'This lowers spend.';
  const per = i.field === 'lifetime_budget' ? ' (lifetime budget, shown per day)' : '';
  return (
    `Daily spend can rise by up to ${inr(delta)} (from ${inr(i.before)} to ${inr(i.after)})${per}. ` +
    'Meta may spend up to 1.75× the daily budget on a single day.'
  );
}

export type AuditInput = {
  by: string;
  role: string;
  source: 'user' | 'approval' | 'auto-pause';
  action: string;
  level?: string;
  objectId?: string;
  objectName?: string;
  before?: unknown;
  after?: unknown;
  money?: { dailyDelta: number; currency: string; text: string };
  result: 'ok' | 'error' | 'pending-approval' | 'stale';
  error?: string;
  approvalId?: string;
  changeId?: string;
  at?: Date;
};

const TOKEN_RE = /^(EAA[A-Za-z0-9]{10,}|[A-Za-z0-9_-]{40,})$/;
const TOKEN_IN_TEXT = /EAA[A-Za-z0-9]{10,}|[A-Za-z0-9_-]{40,}/g;
const ID_FIELDS = ['by', 'objectId', 'approvalId', 'changeId'];

const scrubText = (v: string): string => (TOKEN_RE.test(v) ? '***' : v.replace(TOKEN_IN_TEXT, '***'));

// Firestore rejects undefined at any depth, so it is dropped here too.
function scrub(v: unknown): unknown {
  if (typeof v === 'string') return scrubText(v);
  if (Array.isArray(v)) return v.map(x => (x === undefined ? null : scrub(x)));
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    return Object.fromEntries(
      Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [scrubText(k), scrub(x)]),
    );
  }
  return v;
}

export function auditEntry(input: AuditInput): Record<string, unknown> {
  const { at, ...rest } = input;
  const keep = Object.fromEntries(ID_FIELDS.filter(k => (rest as Record<string, unknown>)[k] !== undefined).map(k => [k, (rest as Record<string, unknown>)[k]]));
  return { at: at ?? new Date(), ...(scrub(rest) as Record<string, unknown>), ...keep };
}

export async function writeAudit(db: Firestore, entry: Record<string, unknown>): Promise<void> {
  await db.collection('meta_audit').add(entry);
}
