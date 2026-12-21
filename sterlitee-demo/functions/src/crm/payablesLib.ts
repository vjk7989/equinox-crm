import { istDate } from './moneyLib'
import { ageing, allocate, outstandingPaise, type AgeingBucket, type Allocation, type AllocationOrder, type LedgerRow } from './receiptLib'
import { gstOnTaxable, tdsOn, type GstSplit, type TdsSection as TaxLibTdsSection } from './taxLib'
import type { FinanceSettings } from './financeSettingsLib'

// Vendor bills and expenses: parsing, GST, TDS, duplicates, ageing, payment allocation. Pure; paise; IST dates.
// Payments settle netPayablePaise (total less TDS), so a bill's ledger row amount is its net payable.

export type BillKind = 'bill' | 'expense'
export type PayeeKind = 'individual' | 'company'
export interface BillVendor { id: string; state?: string; termsDays?: number; tdsSection?: string; payeeKind?: PayeeKind; archived?: boolean }
export interface ListItem { id: string; archived?: boolean }
export interface BillInput {
  kind?: unknown
  entityId?: unknown
  projectId?: unknown
  vendorBillNo?: unknown
  billDate?: unknown
  departmentId?: unknown
  headId?: unknown
  taxablePaise?: unknown
  gstRateBp?: unknown
  tdsSection?: unknown // omitted: the vendor's default; '' : none
}
export interface BillContext {
  today: string
  vendor: BillVendor
  settings: FinanceSettings
  departments: ListItem[]
  heads: ListItem[]
  ytdTdsBasePaise?: number // taxable paid to this vendor under the section so far this FY
}
export interface PayableBill {
  kind: BillKind
  entityId: string
  projectId: string
  vendorId: string
  vendorBillNo: string
  billDate: string
  dueOn: string
  departmentId: string
  headId: string
  taxablePaise: number
  gstRateBp: number
  tax: { cgst: number; sgst: number; igst: number }
  tdsSection: string
  tdsPaise: number
  totalPaise: number
  netPayablePaise: number
}
export type ParseResult = { ok: true; bill: PayableBill } | { ok: false; errors: string[] }

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
const isPaise = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n)

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${istDate(date)}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)
}

/** IGST when the vendor's state differs from the home state; CGST+SGST otherwise (also when either state is unknown). */
export function isInterState(vendorState: string | undefined, homeState: string | undefined): boolean {
  const v = (vendorState ?? '').trim().toLowerCase(), h = (homeState ?? '').trim().toLowerCase()
  return !!v && !!h && v !== h
}

export function tdsTable(settings: FinanceSettings): Record<string, TaxLibTdsSection> {
  return Object.fromEntries(settings.tax.tdsSections.filter((s) => s.active).map((s) => [s.id, {
    rateBp: { individual: s.rateBp.individual, company: s.rateBp.company, default: s.rateBp.company },
    singleLimitPaise: s.singleLimitPaise,
    annualLimitPaise: s.annualLimitPaise,
  }]))
}

export function parseBillInput(input: BillInput, ctx: BillContext): ParseResult {
  const errors: string[] = []
  const kind = input.kind === 'expense' ? 'expense' : input.kind === undefined || input.kind === 'bill' ? 'bill' : (errors.push('kind must be bill or expense'), 'bill')
  const entityId = text(input.entityId), projectId = text(input.projectId), vendorBillNo = text(input.vendorBillNo)
  if (!entityId) errors.push('entity is required')
  if (!projectId) errors.push('project is required')
  if (ctx.vendor.archived) errors.push('vendor is archived')
  if (kind === 'bill' && !vendorBillNo) errors.push('vendor bill number is required')

  let billDate = ''
  try { billDate = typeof input.billDate === 'string' ? istDate(input.billDate) : (() => { throw new Error('x') })() } catch { errors.push('bill date is invalid') }
  if (billDate && input.billDate !== billDate) errors.push('bill date must be YYYY-MM-DD')
  else if (billDate && billDate > ctx.today) errors.push('bill date cannot be in the future')

  const departmentId = text(input.departmentId), headId = text(input.headId)
  if (!ctx.departments.some((d) => d.id === departmentId && !d.archived)) errors.push('department must be an active department')
  if (!ctx.heads.some((h) => h.id === headId && !h.archived)) errors.push('expense head must be an active head')

  const taxablePaise = input.taxablePaise
  if (!isPaise(taxablePaise) || taxablePaise <= 0) errors.push('taxable amount must be a positive whole number of paise')
  const gstRateBp = input.gstRateBp === undefined ? 0 : input.gstRateBp
  if (!isPaise(gstRateBp) || gstRateBp < 0 || gstRateBp > 10_000) errors.push('GST rate must be 0 to 10000 basis points')

  const tdsSection = input.tdsSection === undefined ? ctx.vendor.tdsSection ?? '' : text(input.tdsSection)
  const table = tdsTable(ctx.settings)
  if (tdsSection && !Object.prototype.hasOwnProperty.call(table, tdsSection)) errors.push(`TDS section ${tdsSection} is not active`)

  const termsDays = ctx.vendor.termsDays ?? 0
  if (!Number.isInteger(termsDays) || termsDays < 0 || termsDays > 3650) errors.push('vendor payment terms are invalid')
  if (errors.length) return { ok: false, errors }

  const taxable = taxablePaise as number, rate = gstRateBp as number
  const gst: GstSplit = gstOnTaxable(taxable, rate, isInterState(ctx.vendor.state, ctx.settings.tax.homeState))
  const tdsPaise = tdsSection ? tdsOn(taxable, tdsSection, ctx.vendor.payeeKind ?? 'company', table, ctx.ytdTdsBasePaise ?? 0) : 0
  const totalPaise = taxable + gst.total
  return {
    ok: true,
    bill: {
      kind, entityId, projectId, vendorId: ctx.vendor.id, vendorBillNo, billDate, dueOn: addDays(billDate, termsDays),
      departmentId, headId, taxablePaise: taxable, gstRateBp: rate,
      tax: { cgst: gst.cgst, sgst: gst.sgst, igst: gst.igst },
      tdsSection, tdsPaise, totalPaise, netPayablePaise: totalPaise - tdsPaise,
    },
  }
}

const billNoKey = (s: string): string => s.trim().toLowerCase()

/** Same vendor + same vendor bill number (case-insensitive) among bills that are not cancelled. Expenses without a number never clash. */
export function isDuplicateBill(existing: { id?: string; vendorId: string; vendorBillNo: string; status?: string }[], vendorId: string, vendorBillNo: string, excludeId?: string): boolean {
  const k = billNoKey(vendorBillNo)
  if (!k) return false
  return existing.some((b) => b.vendorId === vendorId && b.status !== 'cancelled' && (excludeId === undefined || b.id !== excludeId) && billNoKey(b.vendorBillNo) === k)
}

export interface StoredBill { id: string; vendorId: string; dueOn: string; netPayablePaise: number; paidPaise?: number; status?: string }

/** A bill counts as owed once it is approved to stand: not cancelled, not rejected, and not an over-budget bill still waiting for approval. */
export const isOwed = (b: { status?: string }): boolean => b.status !== 'cancelled' && b.status !== 'rejected' && b.status !== 'pending-approval'

/** A bill as a receiptLib ledger row (net payable is what gets settled). Bills that are not owed have no row. */
export function billLedgerRow(b: StoredBill): LedgerRow | null {
  return !isOwed(b) ? null : { id: b.id, dueOn: b.dueOn, amountPaise: b.netPayablePaise, paidPaise: b.paidPaise ?? 0 }
}
const rowsOf = (bills: StoredBill[]): LedgerRow[] => bills.map(billLedgerRow).filter((r): r is LedgerRow => r !== null)

export interface PayablesAgeing { buckets: AgeingBucket[]; outstandingPaise: number; byVendor: { vendorId: string; buckets: AgeingBucket[]; outstandingPaise: number }[] }

/** Overdue balances only (as receiptLib.ageing); outstandingPaise counts everything owed and unpaid, due or not. Cancelled, rejected and pending-approval bills are not owed. */
export function payablesAgeing(bills: StoredBill[], today: string, bounds?: number[]): PayablesAgeing {
  const live = bills.filter(isOwed)
  const ids = [...new Set(live.map((b) => b.vendorId))].sort()
  const out = (list: StoredBill[]) => list.reduce((n, b) => n + outstandingPaise(billLedgerRow(b)!), 0)
  return {
    buckets: ageing(rowsOf(live), today, bounds),
    outstandingPaise: out(live),
    byVendor: ids.map((vendorId) => {
      const mine = live.filter((b) => b.vendorId === vendorId)
      return { vendorId, buckets: ageing(rowsOf(mine), today, bounds), outstandingPaise: out(mine) }
    }),
  }
}

/** Split one vendor payment across that vendor's bills. Over-payment is refused (no vendor advances here). */
export function allocatePayment(amountPaise: number, bills: StoredBill[], order: AllocationOrder = 'oldest-due', targets?: Allocation[]): Allocation[] {
  bills = bills.filter(isOwed)
  if (new Set(bills.map((b) => b.vendorId)).size > 1) throw new Error('a payment can settle only one vendor\'s bills')
  const res = allocate(amountPaise, rowsOf(bills), order, { targets })
  if (res.advancePaise > 0) throw new Error('payment exceeds the outstanding bills')
  return res.allocations
}
