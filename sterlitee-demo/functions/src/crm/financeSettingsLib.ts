// Finance settings (crm_settings.doc.finance): sanitizer + defaults. Pure, no I/O.
// Money is integer paise, rates are basis points. Bad values are dropped (default used), never thrown.
// Everything here is admin-editable; the defaults are only a starting point (confirm GST and TDS with the CA).

const UNSAFE_KEY_LIST = ['__proto__', 'constructor', 'prototype']
export type FinanceRoleKey = 'viewFinance' | 'recordBill' | 'requestPayment' | 'recordPayment' | 'setBudget' | 'requestRefund' | 'recordRefund' | 'bankImport' | 'export' | 'commission' | 'loans'
export const FINANCE_ROLE_KEYS: FinanceRoleKey[] = ['viewFinance', 'recordBill', 'requestPayment', 'recordPayment', 'setBudget', 'requestRefund', 'recordRefund', 'bankImport', 'export', 'commission', 'loans']
// Any role id of the app's format may be listed, custom roles included; the kiosk role and prototype keys never.
const ROLE_ID = /^[A-Za-z0-9_-]{1,60}$/
const NO_ROLE = new Set(['gre-desk', ...UNSAFE_KEY_LIST])

export type TaxMode = 'exempt' | 'inclusive' | 'exclusive'
export interface TaxRule { mode: TaxMode; rateBp: number }
export type TrackKey = 'ats' | 'atb'
export interface TdsSection {
  id: string
  label: string
  rateBp: { individual: number; company: number }
  singleLimitPaise: number
  annualLimitPaise: number
  active: boolean
}
export interface BankAccount { id: string; label: string; entityId: string; last4: string; tracks: TrackKey[]; archived: boolean; openingBalancePaise?: number; openingAsOf?: string }
export type DateFormat = 'DD/MM/YYYY' | 'DD-MM-YYYY' | 'YYYY-MM-DD' | 'MM/DD/YYYY' | 'DD-MMM-YYYY'
export const DATE_FORMATS: DateFormat[] = ['DD/MM/YYYY', 'DD-MM-YYYY', 'YYYY-MM-DD', 'MM/DD/YYYY', 'DD-MMM-YYYY']
// Column numbers are 0-based; null = the statement has no such column.
export interface BankFormat {
  id: string
  label: string
  skipRows: number
  dateCol: number
  dateFormat: DateFormat
  narrationCol: number
  refCol: number | null
  debitCol: number | null
  creditCol: number | null
  balanceCol: number | null
  archived: boolean
}
// Ledger names shared by the Tally Prime XML and the Zoho Books CSV exports. Patterns use {name}.
export interface LedgerMap {
  bankByMode: Record<string, string>
  customerPattern: string
  vendorPattern: string
  gstOutput: string
  gstInput: string
  tdsPayable: Record<string, string>
  tdsReceivable: string
  expenseByHead: Record<string, string>
  commission: string
  refunds: string
  forfeiture: string
}
export type OverBudget = 'flag' | 'approval' | 'block'
export type BudgetPeriod = 'year' | 'quarter' | 'month'
export type RefundKind = 'percent' | 'fixed' | 'token-forfeit' | 'by-stage'
export interface FinanceSettings {
  roles: Record<FinanceRoleKey, string[]>
  tax: {
    homeState: string
    trackDefault: Record<TrackKey, TaxRule>
    rowTax: Record<string, TaxRule>
    chargeTax: TaxRule
    tdsSections: TdsSection[]
  }
  bankAccounts: BankAccount[]
  bankFormats: BankFormat[]
  ledgerMap: LedgerMap
  // warnBp: share of a budget used (basis points) from which a line shows as near its limit.
  budget: { period: BudgetPeriod; overBudget: OverBudget; notify: string[]; warnBp: number }
  // value: percent in bp, or paise for fixed / token-forfeit. byStage[].chargeBp = share of received kept as charge at that stage.
  refund: { kind: RefundKind; value: number; byStage: { stageKey: string; chargeBp: number }[]; refundTds: boolean }
  cash: { horizonMonths: number }
  profit: { revenueBasis: 'agreement' | 'receipts'; costAlloc: 'bua' | 'equal' | 'saleValue' | 'none' }
}

export const CONSTRUCTION_GST_BP = 500
const ADMIN_ACCOUNTS = ['admin', 'accounts']

const tds = (id: string, label: string, individual: number, company: number, singleLimitPaise: number, annualLimitPaise: number): TdsSection => ({
  id, label, rateBp: { individual, company }, singleLimitPaise, annualLimitPaise, active: true,
})
export const DEFAULT_TDS_SECTIONS: TdsSection[] = [
  tds('194C', 'Contractors', 100, 200, 3_000_000, 10_000_000),
  tds('194J', 'Professional / technical fees', 1000, 1000, 0, 5_000_000),
  tds('194H', 'Commission / brokerage', 200, 200, 0, 2_000_000),
  tds('194I', 'Rent', 1000, 1000, 0, 60_000_000),
  tds('194Q', 'Purchase of goods', 10, 10, 0, 5_000_000_000),
]

export const DEFAULT_LEDGER_MAP: LedgerMap = {
  bankByMode: {},
  customerPattern: 'Customer - {name}',
  vendorPattern: 'Vendor - {name}',
  gstOutput: 'Output GST',
  gstInput: 'Input GST',
  tdsPayable: Object.fromEntries(DEFAULT_TDS_SECTIONS.map((s) => [s.id, `TDS Payable ${s.id}`])),
  tdsReceivable: 'TDS Receivable',
  expenseByHead: {},
  commission: 'Commission Expense',
  refunds: 'Customer Refunds',
  forfeiture: 'Forfeiture Income',
}

export const DEFAULT_FINANCE: FinanceSettings = {
  roles: Object.fromEntries(FINANCE_ROLE_KEYS.map((k) => [k, [...ADMIN_ACCOUNTS]])) as Record<FinanceRoleKey, string[]>,
  tax: {
    homeState: '',
    trackDefault: { ats: { mode: 'exempt', rateBp: 0 }, atb: { mode: 'exclusive', rateBp: CONSTRUCTION_GST_BP } },
    rowTax: {},
    chargeTax: { mode: 'exclusive', rateBp: 1800 },
    tdsSections: DEFAULT_TDS_SECTIONS,
  },
  bankAccounts: [],
  bankFormats: [],
  ledgerMap: DEFAULT_LEDGER_MAP,
  budget: { period: 'year', overBudget: 'flag', notify: [...ADMIN_ACCOUNTS], warnBp: 8000 },
  refund: { kind: 'by-stage', value: 0, byStage: [], refundTds: false },
  cash: { horizonMonths: 6 },
  profit: { revenueBasis: 'agreement', costAlloc: 'bua' },
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const str = (v: unknown, max = 120): string | undefined => (typeof v === 'string' && v.trim() && v.trim().length <= max ? v.trim() : undefined)
const intIn = (v: unknown, min: number, max: number): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : undefined)
const oneOf = <T extends string>(v: unknown, list: readonly T[]): T | undefined => (typeof v === 'string' && (list as readonly string[]).includes(v) ? (v as T) : undefined)
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const UNSAFE_KEYS = new Set(UNSAFE_KEY_LIST)
const BIG = 1_000_000_000_000_000 // paise ceiling (10^13 rupees)

function sanitizeRoles(v: unknown, fallback: string[], adminAlways = true): string[] {
  if (!Array.isArray(v)) return [...fallback]
  const ids = [...new Set(v.filter((x): x is string => typeof x === 'string' && ROLE_ID.test(x) && !NO_ROLE.has(x)))]
  if (adminAlways && !ids.includes('admin')) ids.unshift('admin')
  return ids
}

function sanitizeRule(v: unknown, fallback: TaxRule): TaxRule {
  if (!isObj(v)) return { ...fallback }
  const mode = oneOf(v.mode, ['exempt', 'inclusive', 'exclusive'] as const)
  const rate = intIn(v.rateBp, 0, 10_000)
  if (!mode) return { ...fallback }
  if (mode === 'exempt') return { mode, rateBp: 0 }
  return { mode, rateBp: rate ?? (fallback.mode === 'exempt' ? 0 : fallback.rateBp) }
}

function dedupe<T extends { id: string }>(rows: T[]): T[] {
  const seen = new Set<string>()
  return rows.filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)))
}

function sanitizeTds(v: unknown): TdsSection[] {
  if (!Array.isArray(v)) return clone(DEFAULT_TDS_SECTIONS)
  const out: TdsSection[] = []
  for (const x of v) {
    if (!isObj(x)) continue
    const id = str(x.id, 20), label = str(x.label)
    const rb = isObj(x.rateBp) ? x.rateBp : {}
    const individual = intIn(rb.individual, 0, 10_000), company = intIn(rb.company, 0, 10_000)
    const single = intIn(x.singleLimitPaise, 0, BIG), annual = intIn(x.annualLimitPaise, 0, BIG)
    if (!id || !label || individual === undefined || company === undefined) continue
    out.push({ id, label, rateBp: { individual, company }, singleLimitPaise: single ?? 0, annualLimitPaise: annual ?? 0, active: x.active !== false })
  }
  return dedupe(out)
}

const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v
function sanitizeBankAccounts(v: unknown): BankAccount[] {
  const out: BankAccount[] = []
  for (const x of arr(v)) {
    if (!isObj(x)) continue
    const id = str(x.id, 60), label = str(x.label), entityId = str(x.entityId, 60)
    if (!id || !label || !entityId) continue
    const last4 = typeof x.last4 === 'string' && /^\d{4}$/.test(x.last4) ? x.last4 : ''
    const tracks = [...new Set(arr(x.tracks).filter((t): t is TrackKey => t === 'ats' || t === 'atb'))]
    const account: BankAccount = { id, label, entityId, last4, tracks: tracks.length ? tracks : ['ats', 'atb'], archived: x.archived === true }
    // Opening balance: integer paise (may be negative) with an IST date. Kept only when both are valid.
    if (typeof x.openingBalancePaise === 'number' && Number.isSafeInteger(x.openingBalancePaise) && isDay(x.openingAsOf)) {
      account.openingBalancePaise = x.openingBalancePaise
      account.openingAsOf = x.openingAsOf
    }
    out.push(account)
  }
  return dedupe(out)
}

function sanitizeBankFormats(v: unknown): BankFormat[] {
  const out: BankFormat[] = []
  for (const x of arr(v)) {
    if (!isObj(x)) continue
    const id = str(x.id, 60), label = str(x.label)
    const dateCol = intIn(x.dateCol, 0, 99), narrationCol = intIn(x.narrationCol, 0, 99)
    const debitCol = intIn(x.debitCol, 0, 99) ?? null, creditCol = intIn(x.creditCol, 0, 99) ?? null
    if (!id || !label || dateCol === undefined || narrationCol === undefined) continue
    if (debitCol === null && creditCol === null) continue // a statement with no amount column is unusable
    out.push({
      id, label, dateCol, narrationCol, debitCol, creditCol,
      skipRows: intIn(x.skipRows, 0, 100) ?? 0,
      dateFormat: oneOf(x.dateFormat, DATE_FORMATS) ?? 'DD/MM/YYYY',
      refCol: intIn(x.refCol, 0, 99) ?? null,
      balanceCol: intIn(x.balanceCol, 0, 99) ?? null,
      archived: x.archived === true,
    })
  }
  return dedupe(out)
}

function nameMap(v: unknown, fallback: Record<string, string>): Record<string, string> {
  if (!isObj(v)) return { ...fallback }
  const out: Record<string, string> = {}
  for (const [k, val] of Object.entries(v)) {
    const key = str(k, 60), name = str(val)
    if (key && name && !UNSAFE_KEYS.has(key)) out[key] = name
  }
  return out
}

function sanitizeLedger(v: unknown): LedgerMap {
  const d = DEFAULT_LEDGER_MAP
  const o = isObj(v) ? v : {}
  return {
    bankByMode: nameMap(o.bankByMode, d.bankByMode),
    customerPattern: str(o.customerPattern) ?? d.customerPattern,
    vendorPattern: str(o.vendorPattern) ?? d.vendorPattern,
    gstOutput: str(o.gstOutput) ?? d.gstOutput,
    gstInput: str(o.gstInput) ?? d.gstInput,
    tdsPayable: nameMap(o.tdsPayable, d.tdsPayable),
    tdsReceivable: str(o.tdsReceivable) ?? d.tdsReceivable,
    expenseByHead: nameMap(o.expenseByHead, d.expenseByHead),
    commission: str(o.commission) ?? d.commission,
    refunds: str(o.refunds) ?? d.refunds,
    forfeiture: str(o.forfeiture) ?? d.forfeiture,
  }
}

function sanitizeRefund(v: unknown): FinanceSettings['refund'] {
  const d = DEFAULT_FINANCE.refund
  const o = isObj(v) ? v : {}
  const kind = oneOf(o.kind, ['percent', 'fixed', 'token-forfeit', 'by-stage'] as const) ?? d.kind
  const byStage: { stageKey: string; chargeBp: number }[] = []
  for (const x of arr(o.byStage)) {
    if (!isObj(x)) continue
    const stageKey = str(x.stageKey, 60), chargeBp = intIn(x.chargeBp, 0, 10_000)
    if (stageKey && chargeBp !== undefined && !byStage.some((b) => b.stageKey === stageKey)) byStage.push({ stageKey, chargeBp })
  }
  const value = intIn(o.value, 0, kind === 'percent' ? 10_000 : BIG) ?? d.value
  return { kind, value, byStage, refundTds: o.refundTds === true }
}

export function sanitizeFinance(raw: unknown): FinanceSettings {
  const o = isObj(raw) ? raw : {}
  const d = DEFAULT_FINANCE
  const rolesIn = isObj(o.roles) ? o.roles : {}
  const roles = Object.fromEntries(FINANCE_ROLE_KEYS.map((k) => [k, sanitizeRoles(rolesIn[k], d.roles[k])])) as Record<FinanceRoleKey, string[]>
  const tax = isObj(o.tax) ? o.tax : {}
  const td = isObj(tax.trackDefault) ? tax.trackDefault : {}
  const rowTax: Record<string, TaxRule> = {}
  if (isObj(tax.rowTax)) {
    for (const [k, val] of Object.entries(tax.rowTax)) {
      const key = str(k, 60)
      if (!key || UNSAFE_KEYS.has(key) || !isObj(val)) continue
      const m = oneOf(val.mode, ['exempt', 'inclusive', 'exclusive'] as const)
      // A taxed row with no valid rate is dropped, so the track default applies.
      if (m && (m === 'exempt' || intIn(val.rateBp, 0, 10_000) !== undefined)) rowTax[key] = sanitizeRule(val, { mode: 'exempt', rateBp: 0 })
    }
  }
  const budget = isObj(o.budget) ? o.budget : {}
  const cash = isObj(o.cash) ? o.cash : {}
  const profit = isObj(o.profit) ? o.profit : {}
  return {
    roles,
    tax: {
      homeState: str(tax.homeState) ?? d.tax.homeState,
      trackDefault: { ats: sanitizeRule(td.ats, d.tax.trackDefault.ats), atb: sanitizeRule(td.atb, d.tax.trackDefault.atb) },
      rowTax,
      chargeTax: sanitizeRule(tax.chargeTax, d.tax.chargeTax),
      tdsSections: sanitizeTds(tax.tdsSections),
    },
    bankAccounts: sanitizeBankAccounts(o.bankAccounts),
    bankFormats: sanitizeBankFormats(o.bankFormats),
    ledgerMap: sanitizeLedger(o.ledgerMap),
    budget: {
      period: oneOf(budget.period, ['year', 'quarter', 'month'] as const) ?? d.budget.period,
      overBudget: oneOf(budget.overBudget, ['flag', 'approval', 'block'] as const) ?? d.budget.overBudget,
      notify: sanitizeRoles(budget.notify, d.budget.notify, false),
      warnBp: typeof budget.warnBp === 'number' && Number.isFinite(budget.warnBp) ? Math.min(10_000, Math.max(1, Math.round(budget.warnBp))) : d.budget.warnBp,
    },
    refund: sanitizeRefund(o.refund),
    cash: { horizonMonths: intIn(cash.horizonMonths, 1, 36) ?? d.cash.horizonMonths },
    profit: {
      revenueBasis: oneOf(profit.revenueBasis, ['agreement', 'receipts'] as const) ?? d.profit.revenueBasis,
      costAlloc: oneOf(profit.costAlloc, ['bua', 'equal', 'saleValue', 'none'] as const) ?? d.profit.costAlloc,
    },
  }
}

/** Admin always may; others only if their role is listed for that key. Unknown key: only admin. */
export function mayFinance(role: string | undefined, key: FinanceRoleKey, settings: FinanceSettings = DEFAULT_FINANCE): boolean {
  if (role === 'admin') return true
  if (!role || !Object.prototype.hasOwnProperty.call(settings.roles, key)) return false
  const list = settings.roles[key]
  return Array.isArray(list) && list.includes(role)
}
