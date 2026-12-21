import { where } from 'firebase/firestore'
import { applyFormat, parseCsv, type BankLine, type RowError } from '../../functions/src/crm/bankCsvLib'
import type { BankFormat } from '../../functions/src/crm/financeSettingsLib'
import { callFn, useCollection, type Row } from '../crm/receivablesClient'

export { callFn, type Row } from '../crm/receivablesClient'

// Same limits the server enforces; the server revalidates.
export const MAX_LINES = 5000
export const MAX_CSV_CHARS = 5_000_000
export const PREVIEW_LINES = 10

export type LinePreview = { totalRows: number; lines: BankLine[]; sample: BankLine[]; errors: RowError[]; debitPaise: number; creditPaise: number; problem: string }

/** Parse and map the CSV in the browser for a preview. Never trusted: bankImport parses it again. */
export function previewStatement(csv: string, format: BankFormat | undefined): LinePreview {
  const empty: LinePreview = { totalRows: 0, lines: [], sample: [], errors: [], debitPaise: 0, creditPaise: 0, problem: '' }
  if (!csv.trim()) return { ...empty, problem: 'The file is empty' }
  if (csv.length > MAX_CSV_CHARS) return { ...empty, problem: 'The file is too large' }
  if (!format) return { ...empty, problem: 'Choose a statement format' }
  const rows = parseCsv(csv)
  const { lines, errors } = applyFormat(rows, format)
  const sum = (direction: BankLine['direction']) => lines.filter(line => line.direction === direction).reduce((total, line) => total + line.amountPaise, 0)
  const problem = lines.length > MAX_LINES ? `At most ${MAX_LINES} lines per import` : !lines.length && !errors.length ? 'No lines found in the statement' : ''
  return { totalRows: rows.length, lines, sample: lines.slice(0, PREVIEW_LINES), errors, debitPaise: sum('debit'), creditPaise: sum('credit'), problem }
}
/** Import is allowed only when every row maps and the file is within limits. */
export const canImport = (preview: LinePreview) => !preview.problem && preview.errors.length === 0 && preview.lines.length > 0

// ---- callables ----
export const importStatement = (form: { accountId: string; formatId: string; csv: string; fileName: string }) =>
  callFn<{ statementId: string; imported: number; duplicates: number; suggested: number }>('bankImport', form)
export const suggestAgain = (accountId: string) => callFn<{ lines: number; suggested: number }>('bankSuggest', { accountId })
export const confirmLine = (lineId: string, candidateId: string) => callFn('bankLineConfirm', { lineId, candidateId })
export const undoLine = (lineId: string) => callFn('bankLineUndo', { lineId })
export const ignoreLine = (lineId: string, reason: string) => callFn('bankLineIgnore', { lineId, reason })

export const importMessage = (result: { imported: number; duplicates: number; suggested: number }) =>
  `${result.imported} new line${result.imported === 1 ? '' : 's'} imported, ${result.duplicates} duplicate${result.duplicates === 1 ? '' : 's'} skipped, ${result.suggested} matched by suggestion.`

// ---- lines ----
export const useBankLines = (accountId: string) => useCollection('crm_bank_lines', accountId, () => [where('accountId', '==', accountId)], !!accountId)

export type LineView = 'suggested' | 'unmatched' | 'matched' | 'ignored'
export const LINE_VIEWS: { id: LineView; label: string }[] = [{ id: 'suggested', label: 'Suggested' }, { id: 'unmatched', label: 'Unmatched' }, { id: 'matched', label: 'Matched' }, { id: 'ignored', label: 'Ignored' }]

export const hasSuggestion = (line: Row) => line.status === 'unmatched' && !!line.suggestion && typeof line.suggestion.candidateId === 'string'
export function viewOf(line: Row): LineView {
  if (line.status === 'matched') return 'matched'
  if (line.status === 'ignored') return 'ignored'
  return hasSuggestion(line) ? 'suggested' : 'unmatched'
}
export function lineCounts(lines: Row[]): Record<LineView, number> {
  const counts: Record<LineView, number> = { suggested: 0, unmatched: 0, matched: 0, ignored: 0 }
  for (const line of lines) if (line.archived !== true) counts[viewOf(line)] += 1
  return counts
}
export const linesIn = (lines: Row[], view: LineView) => lines.filter(line => line.archived !== true && viewOf(line) === view).sort((a, b) => String(b.date).localeCompare(String(a.date)))

const SOURCE_LABEL: Record<string, string> = { crm_receipts: 'Receipt', crm_vendor_payments: 'Vendor payment', crm_refunds: 'Refund', crm_commission_payouts: 'Commission payout' }
/** 'crm_receipts/abc' reads as 'Receipt abc'. */
export function candidateLabel(candidateId: unknown): string {
  const [collection, ...rest] = String(candidateId ?? '').split('/')
  return `${SOURCE_LABEL[collection] ?? collection} ${rest.join('/')}`.trim()
}
