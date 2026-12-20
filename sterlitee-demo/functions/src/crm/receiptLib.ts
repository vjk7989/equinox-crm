import { istDate } from './moneyLib'

// Receipt allocation and ageing. Pure; all money is integer paise; dates are IST 'YYYY-MM-DD'.
// Opening-balance receipts (opening: true) and TDS (26QB) receipts are ordinary receipts here.

export type Track = 'ats' | 'atb'
export type AllocationOrder = 'oldest-due' | 'schedule'
export const DEFAULT_ALLOCATION_ORDER: AllocationOrder = 'oldest-due'
export const DEFAULT_AGEING_BOUNDS = [30, 60, 90]

export interface LedgerRow {
  id: string
  dueOn: string
  amountPaise: number
  paidPaise?: number
  track?: Track
}
export interface Allocation { rowId: string; amountPaise: number }
export interface AllocateResult { allocations: Allocation[]; advancePaise: number }

const isPaise = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n)

export function istToday(now: number = Date.now()): string {
  return istDate(now)
}
export function dayNumber(d: string): number {
  return Math.floor(Date.parse(`${d}T00:00:00Z`) / 86_400_000)
}
export function outstandingPaise(r: LedgerRow): number {
  return Math.max(0, r.amountPaise - (r.paidPaise ?? 0))
}

export interface AllocateOptions { track?: Track; targets?: Allocation[] }

// track: only rows of that track take money (untracked rows are excluded). targets are filled first, then the rest by order.
export function allocate(amountPaise: number, rows: LedgerRow[], order: AllocationOrder = DEFAULT_ALLOCATION_ORDER, opts: AllocateOptions = {}): AllocateResult {
  if (!isPaise(amountPaise) || amountPaise < 0) throw new Error('amountPaise must be a non-negative integer')
  const ids = new Set<string>()
  for (const r of rows) {
    if (!isPaise(r.amountPaise) || r.amountPaise < 0) throw new Error(`row ${r.id}: amountPaise must be a non-negative integer`)
    if (r.paidPaise !== undefined && (!isPaise(r.paidPaise) || r.paidPaise < 0)) throw new Error(`row ${r.id}: paidPaise must be a non-negative integer`)
    if (ids.has(r.id)) throw new Error(`duplicate row id ${r.id}`)
    ids.add(r.id)
  }
  const eligible = opts.track ? rows.filter((r) => r.track === opts.track) : rows
  const taken = new Map<string, number>()
  let left = amountPaise
  for (const t of opts.targets ?? []) {
    const row = eligible.find((r) => r.id === t.rowId)
    if (!row) throw new Error(`unknown target row ${t.rowId}`)
    if (!isPaise(t.amountPaise) || t.amountPaise <= 0) throw new Error(`target ${t.rowId}: amountPaise must be a positive integer`)
    const total = (taken.get(t.rowId) ?? 0) + t.amountPaise
    if (total > outstandingPaise(row)) throw new Error(`target ${t.rowId} exceeds outstanding`)
    taken.set(t.rowId, total)
    left -= t.amountPaise
  }
  if (left < 0) throw new Error('targets exceed the receipt amount')
  const allocations: Allocation[] = [...taken].map(([rowId, amount]) => ({ rowId, amountPaise: amount }))
  const open = eligible.map((r, i) => ({ r, i })).filter(({ r }) => outstandingPaise(r) - (taken.get(r.id) ?? 0) > 0)
  const key = (r: LedgerRow) => r.dueOn || '9999-12-31'
  if (order === 'oldest-due') open.sort((a, b) => (key(a.r) < key(b.r) ? -1 : key(a.r) > key(b.r) ? 1 : a.i - b.i))
  for (const { r } of open) {
    if (left <= 0) break
    const room = outstandingPaise(r) - (taken.get(r.id) ?? 0)
    const take = Math.min(left, room)
    const existing = allocations.find((x) => x.rowId === r.id)
    if (existing) existing.amountPaise += take
    else allocations.push({ rowId: r.id, amountPaise: take })
    left -= take
  }
  return { allocations, advancePaise: left }
}

export function applyAdvance(advancePaise: number, rows: LedgerRow[], order: AllocationOrder = DEFAULT_ALLOCATION_ORDER, track?: Track): AllocateResult {
  return allocate(advancePaise, rows, order, { track })
}

// Exact split of allocations by the track of their rows; rows without a track count as none.
export function trackSplit(allocations: Allocation[], rows: LedgerRow[]): { ats: number; atb: number; none: number } {
  const out = { ats: 0, atb: 0, none: 0 }
  const byId = new Map(rows.map((r) => [r.id, r]))
  for (const a of allocations) out[byId.get(a.rowId)?.track ?? 'none'] += a.amountPaise
  return out
}

export function reverse(allocations: Allocation[]): Allocation[] {
  return allocations.map((a) => ({ rowId: a.rowId, amountPaise: -a.amountPaise }))
}

export type RowStatus = 'Pending' | 'Partial' | 'Paid' | 'Overdue'
export function rowAfter(row: LedgerRow, allocations: Allocation[], today: string): { paidPaise: number; balancePaise: number; status: RowStatus } {
  const paidPaise = (row.paidPaise ?? 0) + allocations.filter((a) => a.rowId === row.id).reduce((s, a) => s + a.amountPaise, 0)
  const balancePaise = Math.max(0, row.amountPaise - paidPaise)
  const status: RowStatus = balancePaise === 0 ? 'Paid' : row.dueOn < today ? 'Overdue' : paidPaise > 0 ? 'Partial' : 'Pending'
  return { paidPaise, balancePaise, status }
}

export interface AgeingBucket { label: string; fromDays: number; toDays: number | null; ats: number; atb: number; total: number }

/** bounds e.g. [30,60,90] gives 0-30, 31-60, 61-90, 90+. Only overdue balances are aged (days past due >= 1). */
export function ageing(rows: LedgerRow[], today: string, bounds: number[] = DEFAULT_AGEING_BOUNDS): AgeingBucket[] {
  const b = [...new Set(bounds.filter((n) => Number.isInteger(n) && n > 0))].sort((x, y) => x - y)
  const buckets: AgeingBucket[] = b.map((hi, i) => ({
    label: `${i === 0 ? 0 : b[i - 1] + 1}-${hi}`, fromDays: i === 0 ? 0 : b[i - 1] + 1, toDays: hi, ats: 0, atb: 0, total: 0,
  }))
  const last = b.length ? b[b.length - 1] : 0
  buckets.push({ label: `${last}+`, fromDays: last + 1, toDays: null, ats: 0, atb: 0, total: 0 })
  for (const r of rows) {
    const bal = outstandingPaise(r)
    const days = dayNumber(today) - dayNumber(r.dueOn)
    if (bal <= 0 || !Number.isFinite(days) || days < 1) continue
    const bk = buckets.find((x) => x.toDays === null || days <= x.toDays)!
    bk[r.track === 'atb' ? 'atb' : 'ats'] += bal
    bk.total += bal
  }
  return buckets
}
