import { DEFAULT_PERMISSIONS } from '../../auth/roles'
import {
  FINANCE_ROLE_KEYS,
  type BankAccount,
  type BankFormat,
  type BudgetPeriod,
  type DateFormat,
  type FinanceRoleKey,
  type FinanceSettings,
  type OverBudget,
  type RefundKind,
  type TaxMode,
  type TrackKey,
} from '../../../functions/src/crm/financeSettingsLib'

// Pure draft <-> settings conversion for the finance settings section. Percent is typed, basis points stored; rupees typed, paise stored.
export type RuleDraft = { mode: TaxMode; rate: string }
export type RowTaxDraft = RuleDraft & { key: string }
export type TdsDraft = { id: string; label: string; individual: string; company: string; single: string; annual: string; active: boolean }
export type AccountDraft = { id: string; label: string; entityId: string; last4: string; tracks: TrackKey[]; archived: boolean; openingBalance: string; openingAsOf: string }
export type FormatDraft = {
  id: string; label: string; skipRows: string; dateCol: string; dateFormat: DateFormat; narrationCol: string
  refCol: string; debitCol: string; creditCol: string; balanceCol: string; archived: boolean
}
export type NameRow = { key: string; name: string }
export type LedgerDraft = {
  bankByMode: NameRow[]; customerPattern: string; vendorPattern: string; gstOutput: string; gstInput: string
  tdsPayable: NameRow[]; tdsReceivable: string; expenseByHead: NameRow[]; commission: string; refunds: string; forfeiture: string
}
export type FinanceDraft = {
  // permissions.financeRoles: who may open finance at all. Any role but gre-desk; admin always.
  access: string[]
  roles: Record<FinanceRoleKey, string[]>
  homeState: string
  trackAts: RuleDraft
  trackAtb: RuleDraft
  chargeTax: RuleDraft
  rowTax: RowTaxDraft[]
  tds: TdsDraft[]
  accounts: AccountDraft[]
  formats: FormatDraft[]
  ledger: LedgerDraft
  budget: { period: BudgetPeriod; overBudget: OverBudget; notify: string[]; warn: string }
  refund: { kind: RefundKind; value: string; byStage: { stageKey: string; charge: string }[]; refundTds: boolean }
  horizon: string
  profit: FinanceSettings['profit']
}

const MAX_BP = 10_000
const BIG = 1_000_000_000_000_000
const SHORT = 120

// "18" -> 1800, "0.5" -> 50, "12.34" -> 1234. Null when not a plain non-negative number with at most two decimals.
export function percentToBp(text: string): number | null {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text.trim())
  return match ? Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0')) : null
}
export const bpToPercent = (bp: number): string => String(bp / 100)

// "1,234.56" -> 123456. Commas are allowed as thousands separators. Null when not a plain non-negative amount with at most two decimals.
export function rupeesToPaise(text: string): number | null {
  const clean = text.trim().replace(/,/g, '')
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(clean)
  if (!match) return null
  const paise = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'))
  return Number.isSafeInteger(paise) ? paise : null
}
export const paiseToRupees = (paise: number): string => (paise % 100 === 0 ? String(paise / 100) : (paise / 100).toFixed(2))

/** "-1,234.50" -> -123450. A leading minus is allowed (an overdraft). Null when it is not a plain amount with at most two decimals. */
export function rupeesToSignedPaise(text: string): number | null {
  const clean = text.trim()
  const negative = clean.startsWith('-')
  const paise = rupeesToPaise(negative ? clean.slice(1) : clean)
  return paise === null ? null : negative ? -paise : paise
}
export const signedPaiseToRupees = (paise: number): string => (paise < 0 ? `-${paiseToRupees(-paise)}` : paiseToRupees(paise))
const isDay = (text: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(text) && new Date(`${text}T00:00:00Z`).toISOString().slice(0, 10) === text

const wholeNumber = (text: string): number | null => (/^\d+$/.test(text.trim()) ? Number(text.trim()) : null)

// New rows get a readable id that no row uses yet.
export function nextId(prefix: string, taken: string[]): string {
  let n = taken.length + 1
  while (taken.includes(`${prefix}-${n}`)) n++
  return `${prefix}-${n}`
}

const ruleDraft = (rule: { mode: TaxMode; rateBp: number }): RuleDraft => ({ mode: rule.mode, rate: rule.mode === 'exempt' ? '' : bpToPercent(rule.rateBp) })
const rows = (map: Record<string, string>): NameRow[] => Object.entries(map).map(([key, name]) => ({ key, name }))

export function draftOf(settings: FinanceSettings, financeRoles: string[] = DEFAULT_PERMISSIONS.financeRoles): FinanceDraft {
  const { tax, ledgerMap: ledger, refund } = settings
  return {
    access: [...financeRoles],
    roles: Object.fromEntries(FINANCE_ROLE_KEYS.map(key => [key, [...settings.roles[key]]])) as FinanceDraft['roles'],
    homeState: tax.homeState,
    trackAts: ruleDraft(tax.trackDefault.ats),
    trackAtb: ruleDraft(tax.trackDefault.atb),
    chargeTax: ruleDraft(tax.chargeTax),
    rowTax: Object.entries(tax.rowTax).map(([key, rule]) => ({ key, ...ruleDraft(rule) })),
    tds: tax.tdsSections.map(row => ({
      id: row.id, label: row.label, individual: bpToPercent(row.rateBp.individual), company: bpToPercent(row.rateBp.company),
      single: paiseToRupees(row.singleLimitPaise), annual: paiseToRupees(row.annualLimitPaise), active: row.active,
    })),
    accounts: settings.bankAccounts.map(({ openingBalancePaise, openingAsOf, ...account }) => ({
      ...account, tracks: [...account.tracks],
      openingBalance: openingBalancePaise === undefined ? '' : signedPaiseToRupees(openingBalancePaise), openingAsOf: openingAsOf ?? '',
    })),
    formats: settings.bankFormats.map(format => ({
      id: format.id, label: format.label, skipRows: String(format.skipRows), dateCol: String(format.dateCol), dateFormat: format.dateFormat,
      narrationCol: String(format.narrationCol), refCol: format.refCol === null ? '' : String(format.refCol),
      debitCol: format.debitCol === null ? '' : String(format.debitCol), creditCol: format.creditCol === null ? '' : String(format.creditCol),
      balanceCol: format.balanceCol === null ? '' : String(format.balanceCol), archived: format.archived,
    })),
    ledger: {
      bankByMode: rows(ledger.bankByMode), customerPattern: ledger.customerPattern, vendorPattern: ledger.vendorPattern,
      gstOutput: ledger.gstOutput, gstInput: ledger.gstInput, tdsPayable: rows(ledger.tdsPayable), tdsReceivable: ledger.tdsReceivable,
      expenseByHead: rows(ledger.expenseByHead), commission: ledger.commission, refunds: ledger.refunds, forfeiture: ledger.forfeiture,
    },
    budget: { period: settings.budget.period, overBudget: settings.budget.overBudget, notify: [...settings.budget.notify], warn: bpToPercent(settings.budget.warnBp) },
    refund: {
      kind: refund.kind,
      value: refund.kind === 'percent' ? bpToPercent(refund.value) : refund.kind === 'by-stage' ? '0' : paiseToRupees(refund.value),
      byStage: refund.byStage.map(item => ({ stageKey: item.stageKey, charge: bpToPercent(item.chargeBp) })),
      refundTds: refund.refundTds,
    },
    horizon: String(settings.cash.horizonMonths),
    profit: { ...settings.profit },
  }
}

// A name that opens with = + - @ or holds a control character can run as a formula when a CSV is opened in a spreadsheet.
const FORMULA_START = /^[=+\-@]/
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/
export function ledgerNameError(text: string, what: string): string | null {
  const name = text.trim()
  if (!name) return `${what}: enter a name`
  if (name.length > SHORT) return `${what}: keep it to ${SHORT} characters`
  if (FORMULA_START.test(name) || CONTROL.test(name)) return `${what}: a name cannot start with = + - @ or hold control characters`
  return null
}

function percentError(text: string, what: string, max = MAX_BP): string | null {
  const value = text.trim()
  if (value === '') return `${what}: enter a percentage`
  if (value.startsWith('-')) return `${what}: a rate cannot be negative`
  const bp = percentToBp(value)
  if (bp === null) return `${what}: "${value}" is not a percentage (at most two decimals)`
  return bp > max ? `${what}: a rate cannot be over ${max / 100}%` : null
}

function rupeeError(text: string, what: string): string | null {
  const value = text.trim()
  if (value === '') return `${what}: enter an amount in rupees`
  if (value.startsWith('-')) return `${what}: an amount cannot be negative`
  const paise = rupeesToPaise(value)
  if (paise === null) return `${what}: "${value}" is not an amount in rupees (at most two decimals)`
  return paise > BIG ? `${what}: that amount is too large` : null
}

function columnError(text: string, what: string, required: boolean): string | null {
  if (text.trim() === '') return required ? `${what}: enter a column number` : null
  const n = wholeNumber(text)
  return n === null || n > 99 ? `${what}: use a whole column number from 0 to 99` : null
}

function ruleErrors(rule: RuleDraft, what: string): string[] {
  return rule.mode === 'exempt' ? [] : [percentError(rule.rate, what)].filter((e): e is string => e !== null)
}

function duplicates(values: string[]): string[] {
  const seen = new Set<string>()
  const dup = new Set<string>()
  for (const value of values) (seen.has(value) ? dup : seen).add(value)
  return [...dup]
}

export function draftErrors(draft: FinanceDraft, entityIds?: string[]): string[] {
  const errors: string[] = []
  const add = (error: string | null) => { if (error) errors.push(error) }

  if (!draft.access.includes('admin')) errors.push('Roles: admin must keep finance access')
  for (const key of FINANCE_ROLE_KEYS) if (!draft.roles[key].includes('admin')) errors.push(`Roles: admin must stay on "${key}"`)

  if (draft.homeState.trim().length > SHORT) errors.push(`Home state: keep it to ${SHORT} characters`)
  errors.push(...ruleErrors(draft.trackAts, 'ATS (land) GST rate'), ...ruleErrors(draft.trackAtb, 'ATB (construction) GST rate'), ...ruleErrors(draft.chargeTax, 'Charges GST rate'))
  draft.rowTax.forEach((row, index) => {
    const name = `Schedule row ${index + 1}`
    if (!row.key.trim()) errors.push(`${name}: enter the row key`)
    else if (row.key.trim().length > 60) errors.push(`${name}: keep the key to 60 characters`)
    errors.push(...ruleErrors(row, row.key.trim() ? `Schedule row "${row.key.trim()}" GST rate` : `${name} GST rate`))
  })
  for (const key of duplicates(draft.rowTax.map(row => row.key.trim()).filter(Boolean))) errors.push(`Schedule row "${key}" is listed twice`)

  draft.tds.forEach((row, index) => {
    const name = row.id.trim() ? `TDS ${row.id.trim()}` : `TDS row ${index + 1}`
    if (!row.id.trim()) errors.push(`${name}: enter the section code`)
    else if (row.id.trim().length > 20) errors.push(`${name}: keep the section code to 20 characters`)
    if (!row.label.trim()) errors.push(`${name}: enter a label`)
    add(percentError(row.individual, `${name} rate for individuals`))
    add(percentError(row.company, `${name} rate for companies`))
    add(rupeeError(row.single, `${name} single-payment threshold`))
    add(rupeeError(row.annual, `${name} yearly threshold`))
  })
  for (const id of duplicates(draft.tds.map(row => row.id.trim()).filter(Boolean))) errors.push(`TDS section "${id}" is listed twice`)

  draft.accounts.forEach((account, index) => {
    const name = account.label.trim() ? `Bank account "${account.label.trim()}"` : `Bank account ${index + 1}`
    if (!account.label.trim()) errors.push(`${name}: enter a name`)
    if (!account.entityId) errors.push(`${name}: choose the company it belongs to`)
    else if (entityIds && !entityIds.includes(account.entityId)) errors.push(`${name}: choose an existing company`)
    if (account.last4 !== '' && !/^\d{4}$/.test(account.last4)) errors.push(`${name}: the last four digits must be exactly four digits`)
    if (!account.tracks.length) errors.push(`${name}: choose at least one track`)
    const opening = account.openingBalance.trim()
    if (opening || account.openingAsOf) {
      if (!opening || rupeesToSignedPaise(opening) === null) errors.push(`${name}: enter the opening balance in rupees (a minus sign is allowed)`)
      if (!isDay(account.openingAsOf)) errors.push(`${name}: choose the date the opening balance is as of`)
    }
  })
  for (const label of duplicates(draft.accounts.map(account => account.label.trim().toLowerCase()).filter(Boolean))) errors.push(`Bank account "${label}" is listed twice`)
  for (const key of duplicates(draft.accounts.filter(account => account.last4 !== '' && account.entityId).map(account => `${account.entityId}/${account.last4}`))) errors.push(`Bank account ending ${key.split('/')[1]} is listed twice for the same company`)

  draft.formats.forEach((format, index) => {
    const name = format.label.trim() ? `Bank format "${format.label.trim()}"` : `Bank format ${index + 1}`
    if (!format.label.trim()) errors.push(`${name}: enter a name`)
    const skip = wholeNumber(format.skipRows)
    if (skip === null || skip > 100) errors.push(`${name}: rows to skip must be a whole number from 0 to 100`)
    add(columnError(format.dateCol, `${name} date column`, true))
    add(columnError(format.narrationCol, `${name} narration column`, true))
    add(columnError(format.refCol, `${name} reference column`, false))
    add(columnError(format.debitCol, `${name} debit column`, false))
    add(columnError(format.creditCol, `${name} credit column`, false))
    add(columnError(format.balanceCol, `${name} balance column`, false))
    if (format.debitCol.trim() === '' && format.creditCol.trim() === '') errors.push(`${name}: give a debit column, a credit column, or both`)
  })
  for (const label of duplicates(draft.formats.map(format => format.label.trim().toLowerCase()).filter(Boolean))) errors.push(`Bank format "${label}" is listed twice`)

  const { ledger } = draft
  const names: [string, string][] = [
    ['Customer ledger pattern', ledger.customerPattern], ['Vendor ledger pattern', ledger.vendorPattern], ['GST output ledger', ledger.gstOutput],
    ['GST input ledger', ledger.gstInput], ['TDS receivable ledger', ledger.tdsReceivable], ['Commission ledger', ledger.commission],
    ['Refunds ledger', ledger.refunds], ['Forfeiture ledger', ledger.forfeiture],
  ]
  for (const [what, value] of names) add(ledgerNameError(value, what))
  if (!ledger.customerPattern.includes('{name}')) errors.push('Customer ledger pattern: include {name} so each customer gets their own ledger')
  if (!ledger.vendorPattern.includes('{name}')) errors.push('Vendor ledger pattern: include {name} so each vendor gets their own ledger')
  const maps: [string, NameRow[]][] = [['Bank ledger by mode', ledger.bankByMode], ['TDS payable ledger', ledger.tdsPayable], ['Expense ledger by head', ledger.expenseByHead]]
  for (const [what, list] of maps) {
    list.forEach(row => {
      const key = row.key.trim()
      if (!key) errors.push(`${what}: enter the key for every line`)
      else if (key.length > 60) errors.push(`${what} "${key}": keep the key to 60 characters`)
      else if (['__proto__', 'constructor', 'prototype'].includes(key)) errors.push(`${what}: "${key}" is not a usable key`)
      add(ledgerNameError(row.name, key ? `${what} "${key}"` : what))
    })
    for (const key of duplicates(list.map(row => row.key.trim()).filter(Boolean))) errors.push(`${what}: "${key}" is listed twice`)
  }

  const { refund } = draft
  if (refund.kind === 'percent') add(percentError(refund.value, 'Refund charge'))
  else if (refund.kind !== 'by-stage') add(rupeeError(refund.value, refund.kind === 'fixed' ? 'Refund charge' : 'Token forfeited'))
  if (refund.kind === 'by-stage') {
    refund.byStage.forEach((item, index) => {
      const name = item.stageKey.trim() ? `Refund stage "${item.stageKey.trim()}"` : `Refund stage ${index + 1}`
      if (!item.stageKey.trim()) errors.push(`${name}: enter the stage`)
      else if (item.stageKey.trim().length > 60) errors.push(`${name}: keep the stage to 60 characters`)
      add(percentError(item.charge, `${name} charge`))
    })
    for (const key of duplicates(refund.byStage.map(item => item.stageKey.trim()).filter(Boolean))) errors.push(`Refund stage "${key}" is listed twice`)
  }

  const warn = percentToBp(draft.budget.warn)
  if (draft.budget.warn.trim().startsWith('-')) errors.push('Budget warning: a rate cannot be negative')
  else if (warn === null) errors.push('Budget warning: enter a percentage (at most two decimals)')
  else if (warn < 1 || warn > 10_000) errors.push('Budget warning: choose a share from 0.01% to 100%')

  const horizon = wholeNumber(draft.horizon)
  if (horizon === null || horizon < 1 || horizon > 36) errors.push('Cash forecast: months ahead must be a whole number from 1 to 36')
  return [...new Set(errors)]
}

// Call only when draftErrors is empty; an unreadable number falls to zero rather than throwing.
export function settingsOf(draft: FinanceDraft): FinanceSettings {
  const bp = (text: string) => percentToBp(text) ?? 0
  const paise = (text: string) => rupeesToPaise(text) ?? 0
  const col = (text: string) => (text.trim() === '' ? null : Number(text.trim()))
  const rule = (item: RuleDraft) => (item.mode === 'exempt' ? { mode: item.mode, rateBp: 0 } : { mode: item.mode, rateBp: bp(item.rate) })
  const map = (list: NameRow[]) => Object.fromEntries(list.map(row => [row.key.trim(), row.name.trim()]))
  const { ledger, refund } = draft
  return {
    roles: Object.fromEntries(FINANCE_ROLE_KEYS.map(key => [key, [...draft.roles[key]]])) as FinanceSettings['roles'],
    tax: {
      homeState: draft.homeState.trim(),
      trackDefault: { ats: rule(draft.trackAts), atb: rule(draft.trackAtb) },
      rowTax: Object.fromEntries(draft.rowTax.map(row => [row.key.trim(), rule(row)])),
      chargeTax: rule(draft.chargeTax),
      tdsSections: draft.tds.map(row => ({
        id: row.id.trim(), label: row.label.trim(), rateBp: { individual: bp(row.individual), company: bp(row.company) },
        singleLimitPaise: paise(row.single), annualLimitPaise: paise(row.annual), active: row.active,
      })),
    },
    bankAccounts: draft.accounts.map((account): BankAccount => ({ id: account.id, label: account.label.trim(), entityId: account.entityId, last4: account.last4, tracks: [...account.tracks], archived: account.archived, ...(account.openingBalance.trim() && account.openingAsOf ? { openingBalancePaise: rupeesToSignedPaise(account.openingBalance) ?? 0, openingAsOf: account.openingAsOf } : {}) })),
    bankFormats: draft.formats.map((format): BankFormat => ({
      id: format.id, label: format.label.trim(), skipRows: Number(format.skipRows.trim()), dateCol: Number(format.dateCol.trim()), dateFormat: format.dateFormat,
      narrationCol: Number(format.narrationCol.trim()), refCol: col(format.refCol), debitCol: col(format.debitCol), creditCol: col(format.creditCol),
      balanceCol: col(format.balanceCol), archived: format.archived,
    })),
    ledgerMap: {
      bankByMode: map(ledger.bankByMode), customerPattern: ledger.customerPattern.trim(), vendorPattern: ledger.vendorPattern.trim(),
      gstOutput: ledger.gstOutput.trim(), gstInput: ledger.gstInput.trim(), tdsPayable: map(ledger.tdsPayable), tdsReceivable: ledger.tdsReceivable.trim(),
      expenseByHead: map(ledger.expenseByHead), commission: ledger.commission.trim(), refunds: ledger.refunds.trim(), forfeiture: ledger.forfeiture.trim(),
    },
    budget: { period: draft.budget.period, overBudget: draft.budget.overBudget, notify: [...draft.budget.notify], warnBp: Math.min(10_000, Math.max(1, percentToBp(draft.budget.warn) ?? 8000)) },
    refund: {
      kind: refund.kind,
      value: refund.kind === 'by-stage' ? 0 : refund.kind === 'percent' ? bp(refund.value) : paise(refund.value),
      byStage: refund.byStage.map(item => ({ stageKey: item.stageKey.trim(), chargeBp: bp(item.charge) })),
      refundTds: refund.refundTds,
    },
    cash: { horizonMonths: Number(draft.horizon.trim()) },
    profit: { ...draft.profit },
  }
}

// The outer finance gate saved to permissions.financeRoles; admin is always in it.
export const accessOf = (draft: FinanceDraft): string[] => [...new Set(['admin', ...draft.access])]
