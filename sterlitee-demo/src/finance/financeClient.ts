import { httpsCallable } from 'firebase/functions'
import { functions } from '../firebase'
import { budgetDocId, budgetVsActual, overBudgetCheck, periodKey, type Budget, type BudgetRow, type BudgetBill, type OverBudgetResult } from '../../functions/src/crm/budgetLib'
import { resolveTags, type Entity, type ProjectMeta } from '../../functions/src/crm/entityLib'
import type { BudgetPeriod, FinanceSettings } from '../../functions/src/crm/financeSettingsLib'
import { fyOf, toPaise } from '../../functions/src/crm/moneyLib'
import { isDuplicateBill, parseBillInput, payablesAgeing, tdsTable, type BillVendor, type PayableBill } from '../../functions/src/crm/payablesLib'
import { vendorProblems, type VendorField } from '../../functions/src/crm/vendorLib'
import { percentToBp } from '../pages/crmSettings/financeSettingsForm'
import type { Row } from '../crm/receivablesClient'

export type { Row }
export { useCollection } from '../crm/receivablesClient'

// Same as callFn, but the server's "already exists" refusals (duplicate bill number, PAN, GSTIN) reach the screen in its own words.
const OWN_CODES = ['failed-precondition', 'invalid-argument', 'not-found', 'already-exists'].map(code => `functions/${code}`)
export type CallResult<T = Record<string, any>> = { ok: true; data: T } | { ok: false; error: string }
export async function callFinance<T = Record<string, any>>(name: string, data: Record<string, unknown>): Promise<CallResult<T>> {
  try {
    const response = await httpsCallable(functions, name)(data)
    return { ok: true, data: (response.data ?? {}) as T }
  } catch (caught) {
    const { code, message } = (caught && typeof caught === 'object' ? caught : {}) as { code?: unknown; message?: unknown }
    if (code === 'functions/permission-denied') return { ok: false, error: 'Not permitted' }
    const own = typeof code === 'string' && OWN_CODES.includes(code) && typeof message === 'string' && message.trim()
    return { ok: false, error: own ? (message as string) : 'Request failed. Try again.' }
  }
}

// ---- vendors ----
export type VendorDraft = {
  id: string; name: string; kindId: string; pan: string; gstin: string; state: string; tdsSection: string; termsDays: string
  payeeKind: 'individual' | 'company'; contactName: string; contactPhone: string; contactEmail: string; bankName: string; bankLast4: string
}
export const blankVendor = (): VendorDraft => ({ id: '', name: '', kindId: '', pan: '', gstin: '', state: '', tdsSection: '', termsDays: '30', payeeKind: 'company', contactName: '', contactPhone: '', contactEmail: '', bankName: '', bankLast4: '' })
export const vendorDraftOf = (row: Row): VendorDraft => ({
  id: row.id, name: String(row.name ?? ''), kindId: String(row.kindId ?? ''), pan: String(row.pan ?? ''), gstin: String(row.gstin ?? ''), state: String(row.state ?? ''),
  tdsSection: String(row.tdsSection ?? ''), termsDays: String(row.termsDays ?? 30), payeeKind: row.payeeKind === 'individual' ? 'individual' : 'company',
  contactName: String(row.contact?.name ?? ''), contactPhone: String(row.contact?.phone ?? ''), contactEmail: String(row.contact?.email ?? ''),
  bankName: String(row.bankName ?? ''), bankLast4: String(row.bankLast4 ?? ''),
})

export type { VendorField }
// Field -> message, in the server's words (same vendorProblems the server runs), plus duplicate PAN/GSTIN against the loaded vendors. Empty when the server would accept it.
export function vendorErrors(draft: VendorDraft, ctx: { kindIds: string[]; tdsIds: string[]; vendors: Row[] }): Partial<Record<VendorField, string>> {
  const out: Partial<Record<VendorField, string>> = {}
  const pan = draft.pan.trim().toUpperCase(), gstin = draft.gstin.trim().toUpperCase()
  const problems = vendorProblems({ name: draft.name.trim(), kindId: draft.kindId, pan, gstin, tdsSection: draft.tdsSection.trim(), termsDays: draft.termsDays.trim(), bankLast4: draft.bankLast4.trim() }, ctx)
  for (const problem of problems) if (!out[problem.field]) out[problem.field] = problem.message
  const live = ctx.vendors.filter(vendor => vendor.id !== draft.id && vendor.archived !== true)
  if (!out.pan && pan && live.some(vendor => vendor.pan === pan)) out.pan = 'A vendor with this PAN already exists'
  if (!out.gstin && gstin && live.some(vendor => vendor.gstin === gstin)) out.gstin = 'A vendor with this GSTIN already exists'
  return out
}

const vendorPayload = (draft: VendorDraft) => ({
  ...(draft.id ? { id: draft.id } : {}), name: draft.name.trim(), kindId: draft.kindId, pan: draft.pan.trim().toUpperCase(), gstin: draft.gstin.trim().toUpperCase(), state: draft.state.trim(),
  tdsSection: draft.tdsSection.trim(), termsDays: draft.termsDays.trim() === '' ? 30 : Number(draft.termsDays), payeeKind: draft.payeeKind,
  contact: { name: draft.contactName.trim(), phone: draft.contactPhone.trim(), email: draft.contactEmail.trim() }, bankName: draft.bankName.trim(), bankLast4: draft.bankLast4.trim(),
})
export const saveVendor = (draft: VendorDraft) => callFinance<{ id: string }>('vendorSave', vendorPayload(draft))
export const archiveVendor = (id: string, archived: boolean) => callFinance<{ id: string; archived: boolean }>('vendorArchive', { id, archived })

// ---- bills ----
export type BillDraft = {
  kind: 'bill' | 'expense'; vendorId: string; vendorBillNo: string; billDate: string; projectId: string; unitId: string; departmentId: string; headId: string
  taxable: string; gstPercent: string; tds: string // tds: 'vendor' = the vendor's default, '' = none, else a section id
}
export const blankBill = (today: string): BillDraft => ({ kind: 'bill', vendorId: '', vendorBillNo: '', billDate: today, projectId: '', unitId: '', departmentId: '', headId: '', taxable: '', gstPercent: '', tds: 'vendor' })

export type FinanceContext = { finance: FinanceSettings; entities: Entity[]; projectMeta: Record<string, ProjectMeta>; departments: { id: string; active: boolean }[]; expenseHeads: { id: string; active: boolean }[] }
export type BillPreview = { errors: string[]; bill?: PayableBill; duplicate: boolean; budget?: OverBudgetResult }

// A rejected or cancelled bill is not spend (as the server counts it).
const spending = (row: Row) => row.status !== 'cancelled' && row.status !== 'rejected'

/** What the server will work out for this bill: the same pure functions, run on the same inputs. The server has the last word. */
export function billPreview(draft: BillDraft, ctx: { today: string; settings: FinanceContext; vendors: Row[]; bills: Row[]; budgets: Row[] }): BillPreview {
  const vendorRow = ctx.vendors.find(vendor => vendor.id === draft.vendorId)
  const duplicate = !!vendorRow && isDuplicateBill(ctx.bills.map(bill => ({ id: bill.id, vendorId: String(bill.vendorId), vendorBillNo: String(bill.vendorBillNo ?? ''), status: String(bill.status ?? '') })), draft.vendorId, draft.vendorBillNo)
  if (!vendorRow) return { errors: ['Choose a vendor'], duplicate }
  const tagged = resolveTags(ctx.settings, { projectId: draft.projectId, unitId: draft.unitId })
  if (!tagged.ok) return { errors: [tagged.error], duplicate }
  let taxablePaise: number
  try { taxablePaise = toPaise(draft.taxable) } catch { return { errors: ['Amount is not valid'], duplicate } }
  const gstRateBp = draft.gstPercent.trim() === '' ? 0 : percentToBp(draft.gstPercent)
  if (gstRateBp === null) return { errors: ['GST rate is not a valid percentage'], duplicate }
  const vendor: BillVendor = { id: vendorRow.id, state: String(vendorRow.state ?? ''), termsDays: Number(vendorRow.termsDays) || 0, tdsSection: String(vendorRow.tdsSection ?? ''), payeeKind: vendorRow.payeeKind === 'individual' ? 'individual' : 'company', archived: vendorRow.archived === true }
  const section = draft.tds === 'vendor' ? vendor.tdsSection ?? '' : draft.tds
  const ytdTdsBasePaise = !section || !draft.billDate ? 0 : ctx.bills.filter(bill => bill.vendorId === vendor.id && spending(bill) && bill.tdsSection === section && fyOf(String(bill.billDate)) === fyOf(draft.billDate)).reduce((sum, bill) => sum + Number(bill.taxablePaise || 0), 0)
  const parsed = parseBillInput(
    { ...tagged.tags, kind: draft.kind, vendorBillNo: draft.vendorBillNo, billDate: draft.billDate, departmentId: draft.departmentId, headId: draft.headId, taxablePaise, gstRateBp, ...(draft.tds === 'vendor' ? {} : { tdsSection: draft.tds }) },
    { today: ctx.today, vendor, settings: ctx.settings.finance, ytdTdsBasePaise, departments: ctx.settings.departments.map(item => ({ id: item.id, archived: !item.active })), heads: ctx.settings.expenseHeads.map(item => ({ id: item.id, archived: !item.active })) },
  )
  if (!parsed.ok) return { errors: parsed.errors, duplicate }
  const bill = parsed.bill
  const key = { entityId: bill.entityId, projectId: bill.projectId, departmentId: bill.departmentId, headId: bill.headId }
  const sameSlot = ctx.bills.filter(row => spending(row) && row.entityId === key.entityId && row.projectId === key.projectId && row.departmentId === key.departmentId && row.headId === key.headId)
  const policy = ctx.settings.finance.budget
  const budget = overBudgetCheck(ctx.budgets as unknown as Budget[], sameSlot as unknown as BudgetBill[], { ...key, billDate: bill.billDate, taxablePaise: bill.taxablePaise }, policy.period, policy.overBudget)
  return { errors: [], bill, duplicate, budget }
}

export const createBill = (draft: BillDraft) => callFinance<{ id: string; number: string; status: string; holdReason?: string; warning?: string }>('billCreate', {
  kind: draft.kind, vendorId: draft.vendorId, vendorBillNo: draft.vendorBillNo.trim(), billDate: draft.billDate, projectId: draft.projectId, ...(draft.unitId ? { unitId: draft.unitId } : {}), departmentId: draft.departmentId, headId: draft.headId,
  taxable: draft.taxable.trim(), gstRateBp: draft.gstPercent.trim() === '' ? 0 : percentToBp(draft.gstPercent) ?? 0, ...(draft.tds === 'vendor' ? {} : { tdsSection: draft.tds }),
})

// ---- bill list ----
export const BILL_STATUS: Record<string, { label: string; tone: 'good' | 'warn' | 'bad' | 'info' | 'mute' }> = {
  open: { label: 'Open', tone: 'info' }, 'part-paid': { label: 'Part paid', tone: 'warn' }, paid: { label: 'Paid', tone: 'good' },
  'pending-approval': { label: 'Awaiting approval', tone: 'warn' }, cancelled: { label: 'Cancelled', tone: 'mute' }, rejected: { label: 'Rejected', tone: 'bad' },
}
export const billStatusOf = (row: Record<string, unknown>) => BILL_STATUS[String(row.status)] ?? { label: String(row.status ?? 'Open'), tone: 'mute' as const }

export type BillFilters = { status: string; vendorId: string; projectId: string; search: string }
export const NO_FILTERS: BillFilters = { status: '', vendorId: '', projectId: '', search: '' }
export function filterBills(rows: Row[], filters: BillFilters, vendorName: (id: string) => string): Row[] {
  const needle = filters.search.trim().toLowerCase()
  return rows.filter(row => (!filters.status || row.status === filters.status) && (!filters.vendorId || row.vendorId === filters.vendorId) && (!filters.projectId || row.projectId === filters.projectId)
    && (!needle || [row.number, row.vendorBillNo, vendorName(String(row.vendorId))].some(value => String(value ?? '').toLowerCase().includes(needle))))
}

/** Villas of a project for the bill's Villa picker, by unit number. */
export const villasOf = (units: Row[], projectId: string) => units.filter(unit => projectId && unit.project === projectId).map(unit => ({ id: unit.id, label: String(unit.unitNo ?? unit.id) }))
  .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }))

export const vendorTdsIds = (finance: FinanceSettings) => Object.keys(tdsTable(finance))

// ---- cancel a bill ----
/** A reason must have text once trimmed. */
export const cleanReason = (reason: string): string | null => (reason.trim() ? reason.trim() : null)
export const cancelBill = (id: string, reason: string) => callFinance('billCancel', { id, reason })
export const canCancelBill = (row: Row) => row.status !== 'cancelled' && row.status !== 'rejected'

// ---- ageing ----
const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)
/** Overdue balances by vendor: the server's own function, so the screen and the export agree on what is owed. */
export function vendorAgeing(bills: Row[], today: string) {
  return payablesAgeing(bills.map(bill => ({ id: bill.id, vendorId: String(bill.vendorId), dueOn: String(bill.dueOn), netPayablePaise: num(bill.netPayablePaise), paidPaise: num(bill.paidPaise), status: String(bill.status ?? '') })), today)
}

// ---- vendor payments ----
export const PAYMENT_STATUS: Record<string, { label: string; tone: 'good' | 'warn' | 'bad' | 'info' | 'mute' }> = {
  requested: { label: 'Awaiting approval', tone: 'warn' }, approved: { label: 'Approved, not paid', tone: 'info' }, rejected: { label: 'Rejected', tone: 'bad' },
  paid: { label: 'Paid', tone: 'good' }, reversed: { label: 'Reversed', tone: 'mute' },
}
export const paymentStatusOf = (row: Record<string, unknown>) => PAYMENT_STATUS[String(row.status)] ?? { label: String(row.status ?? ''), tone: 'mute' as const }
// A reversal is stored as a mirror entry; the reversed original already tells the story.
export const isReversalEntry = (row: Row) => Boolean(row.reversalOf)
export const canRecordPayment = (row: Row) => row.status === 'approved'
export const canReversePayment = (row: Row) => row.status === 'paid' && !row.reversalOf

export type PayableLine = { bill: Row; outstandingPaise: number; heldPaise: number; availablePaise: number }
/** One vendor's bills that can still be paid: open or part paid, less what other requests already hold. */
export function payableLines(bills: Row[], payments: Row[], vendorId: string): PayableLine[] {
  const held = new Map<string, number>()
  for (const payment of payments) {
    if (payment.vendorId !== vendorId || (payment.status !== 'requested' && payment.status !== 'approved')) continue
    for (const line of (payment.allocations ?? []) as { billId: string; amountPaise: number }[]) held.set(line.billId, (held.get(line.billId) ?? 0) + num(line.amountPaise))
  }
  return bills.filter(bill => bill.vendorId === vendorId && (bill.status === 'open' || bill.status === 'part-paid') && bill.hold !== true)
    .map(bill => {
      const outstandingPaise = num(bill.netPayablePaise) - num(bill.paidPaise), heldPaise = held.get(bill.id) ?? 0
      return { bill, outstandingPaise, heldPaise, availablePaise: outstandingPaise - heldPaise }
    })
    .filter(line => line.availablePaise > 0)
    .sort((a, b) => String(a.bill.dueOn).localeCompare(String(b.bill.dueOn)))
}

/** What is wrong with the chosen amounts, in the server's words, or ''. picked: bill id -> typed rupees. */
export function paymentProblem(lines: PayableLine[], picked: Record<string, string>): string {
  const chosen = lines.filter(line => (picked[line.bill.id] ?? '').trim() !== '')
  if (!chosen.length) return 'Choose the bills to pay'
  let total = 0
  for (const line of chosen) {
    let paise: number
    try { paise = toPaise(picked[line.bill.id]) } catch { return 'Amount is not valid' }
    if (paise <= 0) return 'Each amount must be more than 0'
    if (paise > line.availablePaise) return 'An amount is more than the bill still owes'
    total += paise
  }
  if (new Set(chosen.map(line => line.bill.entityId)).size > 1) return 'A payment can cover only one company'
  return total > 0 ? '' : 'Each amount must be more than 0'
}

export const requestVendorPayment = (vendorId: string, picked: Record<string, string>, note: string) => callFinance<{ id: string; amountPaise: number }>('vendorPaymentRequest', {
  vendorId, note: note.trim(), allocations: Object.entries(picked).filter(([, amount]) => amount.trim() !== '').map(([billId, amount]) => ({ billId, amount: amount.trim() })),
})
export const CASH_MODE = 'Cash'
/** What is wrong with a payment record, in the server's words, or ''. */
export function recordProblem(input: { mode: string; reference: string; paidOn: string; today: string }): string {
  if (!input.mode) return 'Choose a payment mode from the list'
  if (input.mode !== CASH_MODE && !input.reference.trim()) return 'Enter the payment reference'
  if (!input.paidOn) return 'Paid date is required'
  return input.paidOn > input.today ? 'The date cannot be in the future' : ''
}
export const recordVendorPayment = (input: { id: string; mode: string; reference: string; paidOn: string; bankAccountId: string }) => callFinance<{ id: string; number: string }>('vendorPaymentRecord', {
  id: input.id, mode: input.mode, reference: input.reference.trim(), paidOn: input.paidOn, ...(input.bankAccountId ? { bankAccountId: input.bankAccountId } : {}),
})
export const reverseVendorPayment = (id: string, reason: string) => callFinance('vendorPaymentReverse', { id, reason })

// ---- budgets ----
/** Fallback share used when the settings carry none (finance.budget.warnBp is the admin's value). */
export const NEAR_LIMIT_BP = 8000

export type BudgetTone = 'good' | 'warn' | 'bad' | 'mute'
/** ok below the admin's warn share (default 80%), warn from there to the limit, bad over it; mute with no budget. */
export function budgetTone(row: Pick<BudgetRow, 'budgetPaise' | 'actualPaise' | 'unbudgeted'>, warnBp: number = NEAR_LIMIT_BP): BudgetTone {
  if (row.unbudgeted || row.budgetPaise <= 0) return row.actualPaise > 0 ? 'warn' : 'mute'
  const usedBp = (row.actualPaise * 10_000) / row.budgetPaise
  return usedBp > 10_000 ? 'bad' : usedBp >= warnBp ? 'warn' : 'good'
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const QUARTER_MONTHS = ['Apr to Jun', 'Jul to Sep', 'Oct to Dec', 'Jan to Mar']
/** Period keys to choose from: the financial years before, of and after today (April to March). Same key format as the server's periodKey. */
export function periodOptions(period: BudgetPeriod, today: string): { key: string; label: string }[] {
  const startYear = Number(fyOf(today).slice(0, 4))
  const out: { key: string; label: string }[] = []
  for (const start of [startYear - 1, startYear, startYear + 1]) {
    const fy = `${start}-${String((start + 1) % 100).padStart(2, '0')}`
    if (period === 'year') out.push({ key: fy, label: `FY ${fy}` })
    else if (period === 'quarter') QUARTER_MONTHS.forEach((months, index) => out.push({ key: `${fy}-Q${index + 1}`, label: `FY ${fy} Q${index + 1} (${months})` }))
    else for (let i = 0; i < 12; i++) { const month = (3 + i) % 12, year = month >= 3 ? start : start + 1; out.push({ key: `${year}-${String(month + 1).padStart(2, '0')}`, label: `${MONTHS[month]} ${year}` }) }
  }
  return out
}
export const currentPeriodKey = (period: BudgetPeriod, today: string) => periodKey(today, period)

export type BudgetCell = BudgetRow & { id: string }
/** Budget and spend for one project and period, keyed "departmentId|headId". Spend is counted by the server's own budgetVsActual. */
export function budgetGrid(budgets: Row[], bills: Row[], input: { projectId: string; period: BudgetPeriod; key: string }): Map<string, BudgetCell> {
  const lines = budgets.filter(row => row.projectId === input.projectId && row.periodKey === input.key) as unknown as Budget[]
  const spent = bills.filter(row => row.projectId === input.projectId) as unknown as BudgetBill[]
  const out = new Map<string, BudgetCell>()
  for (const row of budgetVsActual(lines, spent, input.period)) if (row.periodKey === input.key) out.set(`${row.departmentId}|${row.headId}`, { ...row, id: budgetDocId(row, input.key) })
  return out
}

export type Revision = { at: string; by: string; fromPaise: number | null; toPaise: number; reason?: string }
/** Newest first. The stored list is never changed; a change adds one. */
export const revisionsOf = (budget: Row | undefined): Revision[] => [...((budget?.revisions ?? []) as Revision[])].reverse()

/** What is wrong with a typed budget amount, or ''. */
export function budgetProblem(amount: string): string {
  if (!amount.trim()) return 'Enter an amount in rupees'
  if (amount.trim().startsWith('-')) return 'A budget cannot be negative'
  try { toPaise(amount); return '' } catch { return 'Amount is not valid' }
}
export const setBudget = (input: { projectId: string; departmentId: string; headId: string; periodKey: string; amount: string; reason: string }) => callFinance<{ id: string; amountPaise: number }>('budgetSet', {
  projectId: input.projectId, departmentId: input.departmentId, headId: input.headId, periodKey: input.periodKey, amount: input.amount.trim(), ...(input.reason.trim() ? { reason: input.reason.trim() } : {}),
})
