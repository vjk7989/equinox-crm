import { dayNumber } from '../../functions/src/crm/receiptLib'
import { istDate } from '../../functions/src/crm/moneyLib'
import { fyOf, fyPeriod, gstInput, gstOutput, tdsPayable, tdsReceivable, type Period } from '../../functions/src/crm/registersLib'
import { billDocs, buyerTdsRows, gstInputRows, gstOutputRows, receiptDocs, tdsBillRows, tdsPayoutRows, untaxedReceiptCount } from '../../functions/src/crm/registersRowsLib'
import { callFn, TDS_MODE, type Row } from '../crm/receivablesClient'

export type { Row }
export type ExportKind = 'tally' | 'zoho-payments' | 'zoho-bills' | 'zoho-vendor-payments' | 'gst-output' | 'gst-input' | 'tds-payable' | 'tds-receivable'
export type ExportFile = { filename: string; mime: string; content: string; warnings: string[] }
export const MAX_EXPORT_DAYS = 366

const docs = (rows: Row[]) => rows.map(row => ({ id: row.id, data: row }))

/** The current April-March year as a period, in IST. */
export const defaultPeriod = (today = istDate()): Required<Period> => fyPeriod(fyOf(today))

/** What is wrong with a period, or ''. Mirrors the server, which refuses these. */
export function periodProblem(from: string, to: string): string {
  if (!from || !to) return 'Choose a start and end date'
  if (from > to) return 'The start date is after the end date'
  if (dayNumber(to) - dayNumber(from) + 1 > MAX_EXPORT_DAYS) return `Choose a period of at most ${MAX_EXPORT_DAYS} days`
  return ''
}

// Row choices and mapping come from registersRowsLib, the same code the export callable uses, so the screen and the file agree.
export function buildRegisters(data: { receipts: Row[]; bills: Row[]; payouts: Row[] }, period: Period) {
  const receipts = receiptDocs(docs(data.receipts))
  const bills = billDocs(docs(data.bills))
  return {
    gstOutput: gstOutput(gstOutputRows(receipts), period),
    gstInput: gstInput(gstInputRows(bills), period),
    tdsPayable: tdsPayable(tdsBillRows(bills), tdsPayoutRows(docs(data.payouts)), period),
    tdsReceivable: tdsReceivable(buyerTdsRows(receipts, TDS_MODE), period),
    untaxedReceipts: untaxedReceiptCount(receipts, period),
  }
}

export const requestExport = (kind: ExportKind, entityId: string, from: string, to: string) => callFn<ExportFile>('financeExport', { kind, entityId, from, to })

/** Ledgers or mappings the admin has not set; the server lists them and exports nothing for them. */
export const missingLedgers = (warnings: string[]): string[] => warnings.flatMap(item => (/(ledger|mapping) missing: /.exec(item) ? [item.replace(/^.*(ledger|mapping) missing: /, '')] : []))
export const otherWarnings = (warnings: string[]): string[] => warnings.filter(item => !/(ledger|mapping) missing: /.test(item))

export function downloadFile(file: Pick<ExportFile, 'filename' | 'mime' | 'content'>) {
  const url = URL.createObjectURL(new Blob([file.content], { type: `${file.mime};charset=utf-8` }))
  const link = document.createElement('a')
  link.href = url
  link.download = file.filename
  link.click()
  URL.revokeObjectURL(url)
}
