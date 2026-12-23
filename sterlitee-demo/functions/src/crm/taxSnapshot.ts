// The GST stored on a receipt or demand when it is made. Pure; later rate changes never touch it.
import { ledgerRowOf } from './approvalsLib'
import { sanitizeFinance, type FinanceSettings } from './financeSettingsLib'
import { outstandingPaise, type Allocation, type LedgerRow } from './receiptLib'
import { gstOnTaxable, splitInclusive, splitTotal, taxForAllocations, type TaxLine, type TaxRow, type TaxRule } from './taxLib'

export type TaxSnapshot = { taxable: number; cgst: number; sgst: number; igst: number; byRow: TaxLine[]; grossPaise?: number }
type PayRow = { id: string; data: Record<string, unknown> }

const ADVANCE_ROW = '__advance__'
const EXEMPT: TaxRule = { mode: 'exempt' }
// Money received is already the customer's total, so an "added on top" row is read as GST inside the cash. A demand adds it on top.
const forReceipt = (rule: TaxRule): TaxRule => (rule.mode === 'exclusive' ? { ...rule, mode: 'inclusive' } : rule)
const own = <TValue,>(record: Record<string, TValue>, key: string): TValue | undefined => (Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined)

// An allocation on an "added on top" row is gross (taxable + GST); taxablePaise is the part that pays the row down.
export type TaxedAllocation = Allocation & { taxablePaise?: number }

// The rule that applies to a stored payment row: a charge row follows its charge type, any other row its own rule, else its track default.
export function ruleOfRow(data: Record<string, unknown>, finance: FinanceSettings, taxableCharges: string[]): TaxRule {
  if (data.kind === 'charge') return taxableCharges.includes(String(data.chargeType)) ? finance.tax.chargeTax : EXEMPT
  const track = ledgerRowOf('', data).track
  const own_ = typeof data.rowKey === 'string' ? own(finance.tax.rowTax, data.rowKey) : undefined
  return own_ ?? (track ? finance.tax.trackDefault[track] : EXEMPT)
}

const grossOf = (taxablePaise: number, rule: TaxRule): number => (rule.mode === 'exclusive' ? taxablePaise + gstOnTaxable(taxablePaise, rule.rateBp ?? 0, false).total : taxablePaise)

// Schedule amounts are before GST on "added on top" rows. Allocation works on what the customer owes: the outstanding taxable plus its GST.
export function grossLedger(ledger: LedgerRow[], rules: Map<string, TaxRule>): LedgerRow[] {
  return ledger.map(row => {
    const rule = rules.get(row.id)
    if (!rule || rule.mode !== 'exclusive') return row
    return { ...row, amountPaise: grossOf(outstandingPaise(row), rule), paidPaise: 0 }
  })
}

// The two settings an instalment's GST comes from, as the screens hold them.
export const taxContext = (settings: { finance?: FinanceSettings; lists?: { chargeTypes?: { id: string; taxable?: boolean }[] } }) => ({
  finance: settings.finance ?? sanitizeFinance(undefined), taxableCharges: (settings.lists?.chargeTypes ?? []).filter(item => item.taxable).map(item => item.id),
})

// One instalment as the schedule shows it: before GST, the GST, and the total.
export function scheduleAmounts(row: object, finance: FinanceSettings, taxableCharges: string[]): { before: number; gst: number; total: number } {
  const data = row as Record<string, unknown>
  const amount = ledgerRowOf('', data).amountPaise
  const rule = ruleOfRow(data, finance, taxableCharges)
  if (rule.mode === 'inclusive') { const gst = splitInclusive(amount, rule.rateBp ?? 0).taxPaise; return { before: amount - gst, gst, total: amount } }
  const total = grossOf(amount, rule)
  return { before: amount, gst: total - amount, total }
}

// The statuses a row is closed with. Anything else, an unknown status included, is still open.
export const isClosed = (row: object): boolean => ['Paid', 'Cancelled'].includes(String((row as { status?: unknown }).status))

// What the buyer still has to pay on one instalment, GST included. Every screen shows it, demands and reminders ask for it, and a receipt accepts it.
export function owedPaise(row: object, finance: FinanceSettings, taxableCharges: string[]): number {
  if (isClosed(row)) return 0
  const data = row as Record<string, unknown>
  const ledger = ledgerRowOf(String(data.id ?? ''), data)
  return outstandingPaise(grossLedger([ledger], new Map([[ledger.id, ruleOfRow(data, finance, taxableCharges)]]))[0])
}

// Maps gross allocations back to taxable for exclusive rows. Paying the whole gross clears the row exactly; any rounding paisa stays in the GST.
export function withTaxable(allocations: Allocation[], ledger: LedgerRow[], rules: Map<string, TaxRule>): TaxedAllocation[] {
  return allocations.map(item => {
    const rule = rules.get(item.rowId)
    const row = ledger.find(found => found.id === item.rowId)
    if (!rule || rule.mode !== 'exclusive' || !row) return item
    const open = outstandingPaise(row)
    const taxablePaise = item.amountPaise >= grossOf(open, rule) ? open : Math.min(open, splitInclusive(item.amountPaise, rule.rateBp ?? 0).taxablePaise)
    return { ...item, taxablePaise }
  })
}

// What an allocation does to its row.
export const rowEffect = (allocations: TaxedAllocation[]): Allocation[] => allocations.map(item => ({ rowId: item.rowId, amountPaise: item.taxablePaise ?? item.amountPaise }))
export const reverseTaxed = (allocations: TaxedAllocation[]): TaxedAllocation[] => allocations.map(item => ({ ...item, amountPaise: -item.amountPaise, ...(item.taxablePaise === undefined ? {} : { taxablePaise: -item.taxablePaise }) }))

// taxableCharges: ids of the charge types the admin marked taxable. A receipt's unallocated advance is cash, taxed at its track's default with the GST inside.
export function snapshotTax(
  kind: 'receipt' | 'demand', allocations: TaxedAllocation[], rows: PayRow[], finance: FinanceSettings, taxableCharges: string[], advance?: { amountPaise: number; track?: 'ats' | 'atb' },
): TaxSnapshot {
  const adjust = kind === 'receipt' ? forReceipt : (rule: TaxRule) => rule
  const rules = new Map(rows.map(row => [row.id, ruleOfRow(row.data, finance, taxableCharges)]))
  const taxRows: TaxRow[] = rows.map(row => {
    const track = ledgerRowOf(row.id, row.data).track
    return { id: row.id, ...(track ? { track } : {}), tax: adjust(rules.get(row.id) as TaxRule) }
  })
  const lines: TaxedAllocation[] = allocations.map(item => ({ ...item }))
  if (advance && advance.amountPaise > 0) {
    lines.push({ rowId: ADVANCE_ROW, amountPaise: advance.amountPaise })
    taxRows.push({ id: ADVANCE_ROW, ...(advance.track ? { track: advance.track } : {}), tax: advance.track ? adjust(finance.tax.trackDefault[advance.track]) : EXEMPT })
  }
  const total = { taxable: 0, cgst: 0, sgst: 0, igst: 0, gross: 0 }
  const byRow: TaxLine[] = []
  for (const item of lines) {
    const rule = rules.get(item.rowId)
    let line: TaxLine
    let gross = item.amountPaise
    if (kind === 'receipt' && rule?.mode === 'exclusive' && item.taxablePaise !== undefined) {
      line = { rowId: item.rowId, mode: 'exclusive', rateBp: rule.rateBp ?? 0, taxablePaise: item.taxablePaise, gst: splitTotal(item.amountPaise - item.taxablePaise, false) }
    } else {
      const result = taxForAllocations([{ rowId: item.rowId, amountPaise: item.amountPaise }], taxRows, { interState: false })
      line = result.lines[0]
      gross = result.grossPaise
    }
    byRow.push(line)
    total.taxable += line.taxablePaise; total.cgst += line.gst.cgst; total.sgst += line.gst.sgst; total.igst += line.gst.igst; total.gross += gross
  }
  return { taxable: total.taxable, cgst: total.cgst, sgst: total.sgst, igst: total.igst, byRow, ...(kind === 'demand' ? { grossPaise: total.gross } : {}) }
}

// The reversal of a cancelled receipt carries the same tax with every sign flipped.
export function negateTax(tax: TaxSnapshot): TaxSnapshot {
  const flip = (n: number) => (n === 0 ? 0 : -n)
  return {
    taxable: flip(tax.taxable), cgst: flip(tax.cgst), sgst: flip(tax.sgst), igst: flip(tax.igst),
    byRow: tax.byRow.map(line => ({ ...line, taxablePaise: flip(line.taxablePaise), gst: { cgst: flip(line.gst.cgst), sgst: flip(line.gst.sgst), igst: flip(line.gst.igst), total: flip(line.gst.total) } })),
  }
}
